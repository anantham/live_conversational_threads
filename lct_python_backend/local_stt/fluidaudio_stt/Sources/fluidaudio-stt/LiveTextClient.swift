import Foundation

// Text for live slices from a second speech server.
//
// Why this exists: Parakeet TDT returns no text, or drops the opening words, for a
// short clip that begins mid-sentence, and a live recording is uploaded as exactly
// such clips. Measured 2026-11-29 on six synthetic recordings (467 s, 1,201 scripted
// words) cut into 6 s slices: Parakeet recovered 75% of the words and returned
// nothing for 6 of the 79 slices that held speech; the Whisper server recovered 92%
// and left none empty. Whole files are unaffected, so only live slices come here.
//
// This file depends on nothing in main.swift, so it can be read and changed alone.

/// A word or token with its position in the clip, in seconds. `token` follows the
/// SentencePiece convention the segment builder expects: a leading "▁" starts a word.
struct TimedPiece {
    let token: String
    let start: Double
    let end: Double
}

/// The text of one clip as the second server heard it.
struct LiveText {
    let text: String
    let pieces: [TimedPiece]
    let engine: String
    let model: String
}

/// Why the second server gave no usable reply. The caller falls back to its own text.
enum LiveTextFailure: Error {
    /// The server is at its concurrency limit (HTTP 503).
    case busy
    case http(Int)
    case transport(String)
    case malformed
    /// No complete reply within `LiveTextClient.timeoutSeconds`.
    case timedOut
    /// Not asked: an earlier request timed out and the pause after it is still running.
    case paused

    /// Short, stable word for the reply's `_text_fallback` field.
    var reason: String {
        switch self {
        case .busy: return "busy"
        case .http(let code): return "http_\(code)"
        case .transport: return "unreachable"
        case .malformed: return "malformed_reply"
        case .timedOut: return "timeout"
        case .paused: return "paused_after_timeout"
        }
    }

    /// Detail for the log.
    var detail: String {
        switch self {
        case .transport(let message): return "\(reason): \(message)"
        default: return reason
        }
    }
}

/// A mis-set address is reported at startup instead of being treated as "off".
struct LiveTextConfigError: Error {
    let message: String
}

struct LiveTextClient {
    static let urlVariable = "FLUIDAUDIO_STT_LIVE_TEXT_URL"

    /// Limit on one whole exchange. Slices arrive every ~6 s and upload one at a time,
    /// so every slice that waits this long puts the transcript further behind.
    static let timeoutSeconds: TimeInterval = 15

    /// After a timeout the server is assumed to be wedged (up, accepting, not
    /// answering) and is not asked again for this long. Without the pause every slice
    /// would wait out the limit and a recording would fall ~9 s further behind per
    /// slice. With it, at most one slice per pause pays that wait.
    static let pauseAfterTimeoutSeconds: TimeInterval = 60

    private static let pause = Pause()

    private static let session = URLSession(configuration: .ephemeral)
    private static let wordStart = "\u{2581}"

    let url: URL

    /// Unset or empty means the feature is off (`nil`). Anything else must be an
    /// http(s) transcription address.
    static func fromEnvironment(
        _ environment: [String: String] = ProcessInfo.processInfo.environment
    ) -> Result<LiveTextClient?, LiveTextConfigError> {
        let raw = (environment[urlVariable] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if raw.isEmpty { return .success(nil) }
        guard let url = URL(string: raw), let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https", url.host?.isEmpty == false
        else {
            return .failure(LiveTextConfigError(
                message: "\(urlVariable) is set to \"\(raw)\", which is not an http(s) address"))
        }
        return .success(LiveTextClient(url: url))
    }

    /// Sends the clip and waits for the reply. Blocks the calling thread.
    /// `language` must already be a plain language code; it is written into the form as is.
    func transcribe(fileURL: URL, language: String?) -> Result<LiveText, LiveTextFailure> {
        if LiveTextClient.pause.isActive() { return .failure(.paused) }

        let audio: Data
        do {
            audio = try Data(contentsOf: fileURL)
        } catch {
            return .failure(.transport("could not read the clip: \(error.localizedDescription)"))
        }

        let boundary = "fa-stt-\(UUID().uuidString)"
        var body = Data()
        func field(_ name: String, _ value: String) {
            body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(value)\r\n".utf8))
        }
        field("response_format", "verbose_json")
        field("word_timestamps", "true")
        if let language, !language.isEmpty { field("language", language) }
        // The extension can come from the uploader's file name, so only plain
        // letters and digits are written into the header.
        let rawExt = fileURL.pathExtension
        let plain = !rawExt.isEmpty && rawExt.count <= 8
            && rawExt.unicodeScalars.allSatisfy { $0.isASCII && CharacterSet.alphanumerics.contains($0) }
        let ext = plain ? rawExt : "bin"
        body.append(Data(
            ("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"clip.\(ext)\"\r\n"
                + "Content-Type: application/octet-stream\r\n\r\n").utf8))
        body.append(audio)
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))

        var request = URLRequest(url: url, timeoutInterval: LiveTextClient.timeoutSeconds)
        request.httpMethod = "POST"
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        request.httpBody = body

        let outcome = Outcome()
        let done = DispatchSemaphore(value: 0)
        let task = LiveTextClient.session.dataTask(with: request) { data, response, error in
            defer { done.signal() }
            if let error {
                let idleTimeout = (error as NSError).domain == NSURLErrorDomain && (error as NSError).code == NSURLErrorTimedOut
                outcome.value = .failure(idleTimeout ? .timedOut : .transport(error.localizedDescription))
                return
            }
            guard let http = response as? HTTPURLResponse else {
                outcome.value = .failure(.transport("no HTTP reply"))
                return
            }
            if http.statusCode == 503 { outcome.value = .failure(.busy); return }
            guard http.statusCode == 200 else { outcome.value = .failure(.http(http.statusCode)); return }
            outcome.value = LiveTextClient.parse(data ?? Data())
        }
        task.resume()
        // The request's own timeout only counts idle time, so a reply that trickles in
        // could run on. This is the limit on the whole exchange.
        if done.wait(timeout: .now() + LiveTextClient.timeoutSeconds) == .timedOut {
            task.cancel()
            done.wait()  // the cancelled task still calls back, once
            outcome.value = .failure(.timedOut)
        }
        if case .failure(.timedOut) = outcome.value {
            LiveTextClient.pause.start(for: LiveTextClient.pauseAfterTimeoutSeconds)
        }
        return outcome.value
    }

    /// Reads the whisper-server reply: `text`, and `segments[]` whose `words[]` carry
    /// `word`, `start`, `end`.
    ///
    /// The caller builds its segments from `pieces`, so `pieces` must say exactly what
    /// `text` says. Each segment is taken as its words only when every word is timed
    /// and the words, joined by spaces, are the segment's text (not so for languages
    /// written without spaces, or when a word is missing); otherwise as one piece for
    /// its text if the segment is timed. If a segment can be placed neither way, or the
    /// segments together do not say what `text` says, `pieces` is returned empty and
    /// the caller keeps the full text as one untimed passage.
    static func parse(_ data: Data) -> Result<LiveText, LiveTextFailure> {
        guard let reply = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let text = reply["text"] as? String
        else { return .failure(.malformed) }

        func seconds(_ value: Any?) -> Double? {
            guard let number = value as? NSNumber else { return nil }
            let seconds = number.doubleValue
            return seconds.isFinite ? seconds : nil
        }
        /// Single spaces between words, none at the ends.
        func spaced(_ value: String) -> String {
            value.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
        }
        func unspaced(_ value: String) -> String {
            String(value.filter { !$0.isWhitespace })
        }

        var pieces: [TimedPiece] = []
        var segmentTexts: [String] = []
        var everySegmentPlaced = true
        for segment in (reply["segments"] as? [[String: Any]]) ?? [] {
            let timedWords = ((segment["words"] as? [[String: Any]]) ?? []).compactMap { word -> TimedPiece? in
                guard let spoken = (word["word"] as? String).map(spaced), !spoken.isEmpty,
                      let start = seconds(word["start"]), let end = seconds(word["end"])
                else { return nil }
                return TimedPiece(token: wordStart + spoken, start: start, end: end)
            }
            let wordsText = timedWords.map { String($0.token.dropFirst(wordStart.count)) }.joined(separator: " ")
            let segmentText = spaced((segment["text"] as? String) ?? "")
            let said = segmentText.isEmpty ? wordsText : segmentText
            if said.isEmpty { continue }  // nothing was said in it
            segmentTexts.append(said)
            if !timedWords.isEmpty && wordsText == said {
                pieces.append(contentsOf: timedWords)
            } else if let start = seconds(segment["start"]), let end = seconds(segment["end"]) {
                pieces.append(TimedPiece(token: wordStart + said, start: start, end: end))
            } else {
                everySegmentPlaced = false
            }
        }

        let fromSegments = segmentTexts.joined(separator: " ")
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        // A reply with segments but an empty `text` still said something.
        let fullText = trimmed.isEmpty ? fromSegments : trimmed
        if !everySegmentPlaced || unspaced(fromSegments) != unspaced(fullText) { pieces = [] }

        return .success(LiveText(
            text: fullText,
            pieces: pieces,
            engine: (reply["_engine"] as? String) ?? "unknown",
            model: (reply["_model"] as? String) ?? "unknown"))
    }

    /// When live text may next be asked for. Shared by every request in the process.
    private final class Pause: @unchecked Sendable {
        private let lock = NSLock()
        private var until = Date.distantPast

        func isActive() -> Bool {
            lock.lock(); defer { lock.unlock() }
            return Date() < until
        }

        func start(for seconds: TimeInterval) {
            lock.lock(); defer { lock.unlock() }
            until = Date().addingTimeInterval(seconds)
        }
    }

    /// Carries the reply out of the URLSession callback; `done` orders the accesses.
    private final class Outcome: @unchecked Sendable {
        var value: Result<LiveText, LiveTextFailure> = .failure(.transport("no reply"))
    }
}
