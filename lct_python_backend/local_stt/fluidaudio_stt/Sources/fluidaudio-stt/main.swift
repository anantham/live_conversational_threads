import Foundation
import FluidAudio
import Swifter
import AVFoundation

// MARK: - Configuration

/// Directory holding the Parakeet v3 CoreML models. FluidAudio resolves the
/// model files via `<parentOf(directory)>/<repo.folderName>`, where the v3
/// repo folderName is `parakeet-tdt-0.6b-v3-coreml`. The real models on this
/// box live in `.../FluidAudio/Models/parakeet-tdt-0.6b-v3/`; a sibling
/// `parakeet-tdt-0.6b-v3-coreml/` of symlinks is created out-of-band so we can
/// hand FluidAudio the path it expects WITHOUT touching the originals.
let modelsParent = URL(fileURLWithPath: NSHomeDirectory())
    .appendingPathComponent("Library/Application Support/FluidAudio/Models")
let modelDir = modelsParent.appendingPathComponent("parakeet-tdt-0.6b-v3-coreml")

/// Port 5096 unless FLUIDAUDIO_STT_PORT names another (used to run a second
/// copy beside the live service when checking a change).
let port: UInt16 = ProcessInfo.processInfo.environment["FLUIDAUDIO_STT_PORT"].flatMap { UInt16($0) } ?? 5096
let engineName = "fluidaudio-parakeet"
let modelName = "parakeet-tdt-0.6b-v3"

func log(_ msg: String) {
    let ts = ISO8601DateFormatter().string(from: Date())
    FileHandle.standardError.write("[\(ts)] \(msg)\n".data(using: .utf8)!)
}

/// Optional second speech server that supplies the TEXT of live slices (uploads
/// marked `live_slice=true`); see LiveTextClient.swift for why. Off when
/// FLUIDAUDIO_STT_LIVE_TEXT_URL is unset. A value that is set but is not an
/// http(s) address stops the server at startup instead of reading as "off". A
/// well-formed address that is wrong still starts; every slice then falls back
/// and says so in its reply and in the log.
let liveTextClient: LiveTextClient? = {
    switch LiveTextClient.fromEnvironment() {
    case .success(let client):
        return client
    case .failure(let problem):
        log("FATAL: \(problem.message)")
        exit(1)
    }
}()

// MARK: - JSON response shapes (match the mlx-whisper server exactly)

struct Segment {
    let id: Int
    let start: Double?
    let end: Double?
    let text: String
}

// MARK: - Segment building from FluidAudio token timings

let wordBoundary = "\u{2581}"  // ▁ SentencePiece word-start marker
let sentenceEnders: Set<Character> = [".", "!", "?", "…"]

/// Build sentence-level segments from timed pieces (Parakeet tokens, or the words
/// of a live-text reply). Each piece carries a start/end time; `▁` prefixes a word
/// start. We accumulate pieces into a segment, decode them to text, and close the
/// segment at sentence-ending punctuation (falling back to a single trailing
/// segment for the remainder).
func buildSegments(from timings: [TimedPiece], fullText: String) -> [Segment] {
    guard !timings.isEmpty else {
        let t = fullText.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.isEmpty { return [] }
        return [Segment(id: 0, start: nil, end: nil, text: t)]
    }

    var segments: [Segment] = []
    var curTokens: [String] = []
    var curStart: Double? = nil
    var curEnd: Double = 0
    var segId = 0

    func flush() {
        guard !curTokens.isEmpty else { return }
        let text = curTokens.joined()
            .replacingOccurrences(of: wordBoundary, with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty {
            segments.append(Segment(id: segId, start: curStart, end: curEnd, text: text))
            segId += 1
        }
        curTokens.removeAll(keepingCapacity: true)
        curStart = nil
    }

    for timing in timings {
        if curStart == nil { curStart = timing.start }
        curEnd = timing.end
        curTokens.append(timing.token)
        if let last = timing.token.last, sentenceEnders.contains(last) {
            flush()
        }
    }
    flush()

    if segments.isEmpty {
        let t = fullText.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.isEmpty { return [] }
        return [Segment(id: 0, start: timings.first?.start, end: timings.last?.end, text: t)]
    }
    return segments
}

// MARK: - Speaker assignment (diarization × ASR alignment)

/// Assign a speaker to each ASR segment by finding the diarization speaker
/// segment with the maximum overlap in time.
func assignSpeaker(to segment: Segment, from diarSegments: [TimedSpeakerSegment]) -> String? {
    guard let segStart = segment.start, let segEnd = segment.end, segStart < segEnd else { return nil }
    var bestSpeaker: String? = nil
    var bestOverlap: Double = 0
    for d in diarSegments {
        let dStart = Double(d.startTimeSeconds)
        let dEnd = Double(d.endTimeSeconds)
        let overlapStart = max(segStart, dStart)
        let overlapEnd = min(segEnd, dEnd)
        let overlap = max(0, overlapEnd - overlapStart)
        if overlap > bestOverlap {
            bestOverlap = overlap
            bestSpeaker = d.speakerId
        }
    }
    return bestSpeaker
}

/// Build the segments array for the response. When diarization results are
/// present, each segment gets a `speaker` field (e.g. "S1", "S2").
func buildSegmentDicts(_ segments: [Segment], diarResult: DiarizationResult?) -> [[String: Any]] {
    let diarSegs = diarResult?.segments ?? []
    return segments.map { s in
        var dict: [String: Any] = [
            "id": s.id,
            "start": s.start.map { $0 as Any } ?? NSNull(),
            "end":   s.end.map   { $0 as Any } ?? NSNull(),
            "text":  s.text,
        ]
        if let speaker = assignSpeaker(to: s, from: diarSegs) {
            dict["speaker"] = speaker
        }
        return dict
    }
}

// MARK: - Audio sample extraction (for diarization)

/// Decode an audio file to 16 kHz mono Float32 samples using AVFoundation.
/// Returns nil if the file cannot be decoded or converted.
func extractAudioSamples(from url: URL) -> [Float]? {
    guard let srcFile = try? AVAudioFile(forReading: url) else { return nil }
    let srcFmt = srcFile.processingFormat
    let targetFmt = AVAudioFormat(commonFormat: .pcmFormatFloat32,
                                   sampleRate: 16000, channels: 1, interleaved: false)!
    guard let converter = AVAudioConverter(from: srcFmt, to: targetFmt) else { return nil }

    // Estimate output frame count, add 5% buffer for rounding.
    let outFrames = AVAudioFrameCount(Double(srcFile.length) * 16000.0 / srcFmt.sampleRate * 1.05 + 1)
    guard let outBuf = AVAudioPCMBuffer(pcmFormat: targetFmt, frameCapacity: outFrames) else { return nil }

    var reachedEnd = false
    let inputBlock: AVAudioConverterInputBlock = { _, outStatus in
        let frameCount = AVAudioFrameCount(srcFmt.sampleRate)
        guard let inBuf = AVAudioPCMBuffer(pcmFormat: srcFmt, frameCapacity: frameCount) else {
            outStatus.pointee = .endOfStream; return nil
        }
        do {
            try srcFile.read(into: inBuf)
            if inBuf.frameLength == 0 { outStatus.pointee = .endOfStream; return nil }
            outStatus.pointee = .haveData
            return inBuf
        } catch {
            outStatus.pointee = .endOfStream; reachedEnd = true; return nil
        }
    }

    var convErr: NSError?
    converter.convert(to: outBuf, error: &convErr, withInputFrom: inputBlock)
    guard convErr == nil, let ch = outBuf.floatChannelData?[0] else { return nil }
    return Array(UnsafeBufferPointer(start: ch, count: Int(outBuf.frameLength)))
}

// MARK: - ASR service (warm, persistent)

actor TranscriptionService {
    private let manager: AsrManager

    init(manager: AsrManager) {
        self.manager = manager
    }

    func transcribe(url: URL) async throws -> ASRResult {
        var state = try TdtDecoderState()
        return try await manager.transcribe(url, decoderState: &state)
    }
}

// MARK: - Diarizer service (warm, persistent)

actor DiarizerService {
    private struct Session {
        let epoch: String
        let speakers: SpeakerManager
        let lastUsed: ContinuousClock.Instant
    }

    private let manager: DiarizerManager
    private let emptySpeakers: SpeakerManager
    private let sessionLimit = 16
    private let idleLimit: Duration = .seconds(300)
    private var sessions: [String: Session] = [:]

    init(manager: DiarizerManager) {
        self.manager = manager
        self.emptySpeakers = manager.speakerManager
    }

    /// Reuse the loaded models while giving each recording its own speaker state.
    func diarize(samples: [Float], sessionId: String?, includeEmbeddings: Bool) throws
        -> (result: DiarizationResult, embeddings: [String: [Float]]?, epoch: String?)
    {
        let now = ContinuousClock.now
        sessions = sessions.filter { $0.value.lastUsed.duration(to: now) < idleLimit }
        let prior = sessionId.flatMap { sessions[$0] }
        manager.speakerManager = prior?.speakers ?? emptySpeakers
        defer { manager.speakerManager = emptySpeakers }

        let result = try manager.performCompleteDiarization(samples, sampleRate: 16000)
        var epoch: String?
        if let sessionId {
            let currentEpoch = prior?.epoch ?? UUID().uuidString
            if prior == nil && sessions.count >= sessionLimit,
               let oldest = sessions.min(by: { $0.value.lastUsed < $1.value.lastUsed }) {
                sessions.removeValue(forKey: oldest.key)
            }
            sessions[sessionId] = Session(
                epoch: currentEpoch, speakers: manager.speakerManager, lastUsed: .now
            )
            epoch = currentEpoch
        }

        // Export vectors from this upload only. The tracking state can contain
        // vectors from earlier uploads that did not request embedding export.
        guard includeEmbeddings else { return (result, nil, epoch) }
        var candidates: [String: TimedSpeakerSegment] = [:]
        for segment in result.segments where
            segment.embedding.count == SpeakerManager.embeddingSize && segment.embedding.allSatisfy(\.isFinite)
        {
            if let prior = candidates[segment.speakerId], prior.qualityScore >= segment.qualityScore { continue }
            candidates[segment.speakerId] = segment
        }
        return (result, candidates.mapValues(\.embedding), epoch)
    }
}

// MARK: - Service holders

final class ServiceHolder: @unchecked Sendable {
    private let lock = NSLock()
    private var _service: TranscriptionService?
    var service: TranscriptionService? {
        get { lock.lock(); defer { lock.unlock() }; return _service }
        set { lock.lock(); _service = newValue; lock.unlock() }
    }
}

final class DiarizerHolder: @unchecked Sendable {
    private let lock = NSLock()
    private var _service: DiarizerService?
    var service: DiarizerService? {
        get { lock.lock(); defer { lock.unlock() }; return _service }
        set { lock.lock(); _service = newValue; lock.unlock() }
    }
}

let holder = ServiceHolder()
let diarizerHolder = DiarizerHolder()

// MARK: - Sync/async bridge helper

final class ResultBox<T>: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Result<T, Error>?
    func set(_ v: Result<T, Error>) { lock.lock(); value = v; lock.unlock() }
    func get() -> Result<T, Error>? { lock.lock(); defer { lock.unlock() }; return value }
}

// MARK: - HTTP responses

func jsonResponse(_ code: Int, _ reason: String, _ obj: Any) -> HttpResponse {
    let data = (try? JSONSerialization.data(withJSONObject: obj)) ?? Data("{}".utf8)
    return jsonResponse(code, reason, data: data)
}

func jsonResponse(_ code: Int, _ reason: String, data: Data) -> HttpResponse {
    let headers = [
        "Content-Type": "application/json",
        "Content-Length": "\(data.count)",
        "Connection": "close",
    ]
    return .raw(code, reason, headers) { try $0.write(data) }
}

// MARK: - CORS

/// A browser page on another origin (https://threads.adityaarpitha.com, or a
/// local preview) calls this server directly over Tailscale Serve HTTPS. The
/// browser discards the reply unless it carries CORS headers, and it sends an
/// OPTIONS preflight first whenever the request has an Authorization header.
///
/// LOCAL_STT_CORS_ORIGINS matches the Python server (`local_stt/server.py`):
/// "*" (the default) allows any origin; otherwise a comma-separated allowlist of
/// exact origins (scheme://host[:port]). A list that includes "*" allows any
/// origin, as it does there. A trailing slash on an entry is ignored, since
/// browsers never send one. An empty value allows no origin.
/// This governs who may READ a reply. It is not access control: a page can
/// still send a plain multipart POST that the server will run.
let corsOriginsSetting = (ProcessInfo.processInfo.environment["LOCAL_STT_CORS_ORIGINS"] ?? "*")
    .trimmingCharacters(in: .whitespaces)
let corsAllowlist = Set(
    corsOriginsSetting.split(separator: ",")
        .map { $0.trimmingCharacters(in: .whitespaces) }
        .map { $0.hasSuffix("/") ? String($0.dropLast()) : $0 }
        .filter { !$0.isEmpty }
)
let corsAllowAnyOrigin = corsAllowlist.contains("*")

/// CORS headers for a reply to `request`; empty when the request has no
/// Origin (curl, the backend) or its origin is not allowed.
func corsHeaders(for request: HttpRequest) -> [String: String] {
    guard let origin = request.headers["origin"], !origin.isEmpty else { return [:] }
    if corsAllowAnyOrigin {
        return ["Access-Control-Allow-Origin": "*"]
    }
    guard corsAllowlist.contains(origin) else { return [:] }
    return ["Access-Control-Allow-Origin": origin, "Vary": "Origin"]
}

/// Wrap a route so every reply it builds carries the CORS headers.
func withCORS(_ handler: @escaping (HttpRequest) -> HttpResponse) -> (HttpRequest) -> HttpResponse {
    return { request in
        let response = handler(request)
        let cors = corsHeaders(for: request)
        guard !cors.isEmpty, case .raw(let code, let reason, let headers, let writer) = response else {
            return response
        }
        return .raw(code, reason, (headers ?? [:]).merging(cors) { _, new in new }, writer)
    }
}

// MARK: - HTTP server

let server = HttpServer()

// Answer every preflight before routing. A disallowed origin gets a 204 with
// no Access-Control-Allow-Origin, which the browser treats as a refusal.
server.middleware.append { request in
    guard request.method == "OPTIONS" else { return nil }
    var headers = corsHeaders(for: request)
    if !headers.isEmpty {
        headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
        headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type"
        headers["Access-Control-Max-Age"] = "600"
        // Chrome asks this when a public page calls a private (tailnet) address.
        if request.headers["access-control-request-private-network"] == "true" {
            headers["Access-Control-Allow-Private-Network"] = "true"
        }
    }
    headers["Connection"] = "close"
    return .raw(204, "No Content", headers, nil)
}

server["/health"] = withCORS { _ in
    let ready = holder.service != nil
    let hasDiarizer = diarizerHolder.service != nil
    let body: [String: Any] = [
        "status": ready ? "healthy" : "loading",
        "engine": engineName,
        "model": modelName,
        "diarization": hasDiarizer ? "ready" : "unavailable",
        // Whether a second server is configured for live-slice text, not whether it
        // is up: each transcription reply names the engine that produced its text.
        "live_text": liveTextClient != nil ? "configured" : "off",
    ]
    return jsonResponse(ready ? 200 : 503, ready ? "OK" : "Service Unavailable", body)
}

server.POST["/v1/audio/transcriptions"] = withCORS { request in
    let reqStart = Date()

    guard let service = holder.service else {
        return jsonResponse(503, "Service Unavailable", ["error": "models still loading"])
    }

    let parts = request.parseMultiPartFormData()
    guard let filePart = parts.first(where: { $0.name == "file" }), !filePart.body.isEmpty else {
        log("transcribe: no 'file' multipart field (parts=\(parts.compactMap { $0.name }))")
        return jsonResponse(400, "Bad Request", ["error": "missing 'file' multipart field"])
    }

    // Check if diarization, live session tracking, or speaker embeddings were requested.
    let diarizeRequested = parts.first(where: { $0.name == "diarize" })
        .flatMap { String(bytes: $0.body, encoding: .utf8) }
        .map { $0.lowercased() == "true" } ?? false
    let rawSessionId = parts.first(where: { $0.name == "session_id" })
        .flatMap { String(bytes: $0.body, encoding: .utf8) }?
        .trimmingCharacters(in: .whitespacesAndNewlines)
    let sessionId = rawSessionId.flatMap { $0.isEmpty || $0.utf8.count > 128 ? nil : $0 }
    let includeEmbeddings = parts.first(where: { $0.name == "include_embeddings" })
        .flatMap { String(bytes: $0.body, encoding: .utf8) }
        .map { $0.lowercased() == "true" } ?? false
    // A live recording marks each ~6 s slice. Slices begin mid-sentence, which is
    // where Parakeet drops words, so their text comes from the live-text server
    // when one is configured.
    let liveSlice = parts.first(where: { $0.name == "live_slice" })
        .flatMap { String(bytes: $0.body, encoding: .utf8) }
        .map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "true" } ?? false
    // Only the primary language code ("en" from "en-US") is forwarded to the
    // live-text server: whisper servers take bare codes, and anything else in the
    // field never reaches the request built for that server.
    let language = parts.first(where: { $0.name == "language" })
        .flatMap { String(bytes: $0.body, encoding: .utf8) }?
        .trimmingCharacters(in: .whitespacesAndNewlines)
        .lowercased()
    let languageCode = language.flatMap { tag -> String? in
        let primary = tag.split(whereSeparator: { $0 == "-" || $0 == "_" }).first.map(String.init) ?? ""
        let letters = primary.unicodeScalars.allSatisfy { $0.value >= 97 && $0.value <= 122 }  // a-z only
        return letters && (2...3).contains(primary.unicodeScalars.count) ? primary : nil
    }

    // Persist uploaded bytes preserving extension; transcode WebM/Ogg/Opus (e.g. Chrome MediaRecorder
    // live slices) to 16 kHz mono WAV via ffmpeg when CoreAudio cannot open the upload natively.
    let rawExt = (filePart.fileName as NSString?)?.pathExtension.lowercased() ?? ""
    let safeExt = rawExt.isEmpty || rawExt.count > 8 ? "bin" : rawExt
    let rawURL = FileManager.default.temporaryDirectory
        .appendingPathComponent("fa-stt-raw-\(UUID().uuidString).\(safeExt)")
    let wavURL = FileManager.default.temporaryDirectory
        .appendingPathComponent("fa-stt-\(UUID().uuidString).wav")
    defer {
        try? FileManager.default.removeItem(at: rawURL)
        try? FileManager.default.removeItem(at: wavURL)
    }

    do {
        try Data(filePart.body).write(to: rawURL)
    } catch {
        log("transcribe: failed to write temp file: \(error)")
        return jsonResponse(500, "Internal Server Error", ["error": "failed to buffer upload"])
    }

    var tmpURL = rawURL
    var readable = true
    if (try? AVAudioFile(forReading: rawURL)) == nil {
        readable = false
        let ffmpegPaths = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"]
        if let ffmpeg = ffmpegPaths.first(where: { FileManager.default.isExecutableFile(atPath: $0) }) {
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: ffmpeg)
            proc.arguments = ["-y", "-hide_banner", "-loglevel", "error", "-i", rawURL.path, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", wavURL.path]
            do {
                try proc.run()
                proc.waitUntilExit()
                if proc.terminationStatus == 0 {
                    tmpURL = wavURL
                    readable = true
                } else {
                    log("transcribe: ffmpeg exited with \(proc.terminationStatus) for \(filePart.fileName ?? "?")")
                }
            } catch {
                log("transcribe: ffmpeg failed to launch: \(error)")
            }
        }
    }

    log("transcribe: \(filePart.fileName ?? "?") bytes=\(filePart.body.count) diarize=\(diarizeRequested) live_slice=\(liveSlice)")

    // Run ASR, (optionally) diarization and (for live slices) the live-text
    // request concurrently. Parakeet always runs: it costs ~0.15 s for a slice and
    // is the fallback when the live-text server is busy, down or returns nothing.
    let asrBox = ResultBox<ASRResult>()
    let diarBox = ResultBox<(result: DiarizationResult, embeddings: [String: [Float]]?, epoch: String?)?>()
    let sem = DispatchSemaphore(value: 0)
    let sem2 = DispatchSemaphore(value: 0)

    Task {
        do {
            let result = try await service.transcribe(url: tmpURL)
            asrBox.set(.success(result))
        } catch {
            asrBox.set(.failure(error))
        }
        sem.signal()
    }

    if diarizeRequested, let diarService = diarizerHolder.service {
        Task {
            if let samples = extractAudioSamples(from: tmpURL) {
                do {
                    let out = try await diarService.diarize(samples: samples, sessionId: sessionId, includeEmbeddings: includeEmbeddings)
                    diarBox.set(.success(out))
                } catch {
                    log("transcribe: diarization failed: \(error) — continuing without speakers")
                    diarBox.set(.success(nil))
                }
            } else {
                log("transcribe: could not decode audio for diarization — continuing without speakers")
                diarBox.set(.success(nil))
            }
            sem2.signal()
        }
    } else {
        if diarizeRequested {
            log("transcribe: diarization requested but diarizer not loaded")
        }
        diarBox.set(.success(nil))
        sem2.signal()
    }

    // The live-text request runs on this thread, which would only be waiting
    // otherwise. It is bounded by LiveTextClient.timeoutSeconds and has read the
    // clip into memory before it returns, so the temp files can go when we do.
    // An upload this server could neither open nor convert is never passed on: the
    // other server would only guess at it, and an empty guess would turn what must
    // be an error into a 200 with no words.
    var liveOutcome: Result<LiveText, LiveTextFailure>? = nil
    if liveSlice, readable, let client = liveTextClient {
        liveOutcome = client.transcribe(fileURL: tmpURL, language: languageCode)
    }

    sem.wait()
    sem2.wait()

    let parakeetOutcome = asrBox.get()
    var parakeet: (text: String, pieces: [TimedPiece])? = nil
    if case .success(let asr)? = parakeetOutcome {
        parakeet = (
            asr.text.trimmingCharacters(in: .whitespacesAndNewlines),
            (asr.tokenTimings ?? []).map { TimedPiece(token: $0.token, start: $0.startTime, end: $0.endTime) }
        )
    }

    // Choose the text. A live-text reply with words wins. Without one the text is
    // Parakeet's and the reply says why: the live-text server failed, or it
    // answered with nothing while Parakeet heard words (words are never dropped in
    // favour of an empty reply). When both are empty the slice is simply empty.
    let transcript: (text: String, pieces: [TimedPiece], engine: String, model: String)
    var textFallback: String? = nil
    switch liveOutcome {
    case .success(let live)? where !live.text.isEmpty || (parakeet?.text.isEmpty ?? true):
        transcript = (live.text, live.pieces, live.engine, live.model)
        // The reply is still good, but the fallback engine is not: say so now, not
        // on the day the live-text server is also unavailable.
        if case .failure(let error)? = parakeetOutcome {
            log("transcribe: \(engineName) failed (\(error)) — this slice has live text, but there is no fallback")
        }
    default:
        if case .failure(let failure)? = liveOutcome {
            textFallback = failure.reason
            log("transcribe: live text unavailable (\(failure.detail)) — using \(engineName) text for this slice")
        } else if liveOutcome != nil {
            textFallback = "empty_reply"
            log("transcribe: live text was empty where \(engineName) heard words — using \(engineName) text for this slice")
        }
        guard let parakeet else {
            if case .failure(let error)? = parakeetOutcome {
                log("transcribe: ASR failed: \(error)")
                return jsonResponse(500, "Internal Server Error", ["error": "transcription failed: \(error.localizedDescription)"])
            }
            return jsonResponse(500, "Internal Server Error", ["error": "internal: no result"])
        }
        transcript = (parakeet.text, parakeet.pieces, engineName, modelName)
    }

    do {
        let elapsed = Date().timeIntervalSince(reqStart)
        let cleanText = transcript.text.trimmingCharacters(in: .whitespacesAndNewlines)
        let segments = buildSegments(from: transcript.pieces, fullText: cleanText)

        var diarResult: DiarizationResult? = nil
        var speakerEmbMap: [String: [Float]]? = nil
        var trackingEpoch: String? = nil
        if case .success(let d) = diarBox.get(), let pair = d {
            diarResult = pair.result
            speakerEmbMap = pair.embeddings
            trackingEpoch = pair.epoch
        }

        let segmentDicts = buildSegmentDicts(segments, diarResult: diarResult)

        // Build the speaker list and raw overlap-preserving diarization intervals.
        let speakersValue: Any
        let diarizationValue: Any
        if let diar = diarResult, !diar.segments.isEmpty {
            let uniqueIds = Array(Set(diar.segments.map { $0.speakerId })).sorted()
            speakersValue = uniqueIds as Any
            diarizationValue = diar.segments.map { d -> [String: Any] in
                [
                    "speaker": d.speakerId,
                    "start": Double(d.startTimeSeconds),
                    "end": Double(d.endTimeSeconds),
                ]
            } as Any
        } else {
            speakersValue = NSNull()
            diarizationValue = NSNull()
        }

        let embeddingsValue: Any
        if let emb = speakerEmbMap, !emb.isEmpty {
            embeddingsValue = [
                "model_id": "wespeaker-256",
                "speakers": emb.mapValues { $0.map { Double($0) } },
            ] as [String: Any]
        } else {
            embeddingsValue = NSNull()
        }

        let body: [String: Any] = [
            "text": cleanText,
            "segments": segmentDicts,
            "language": NSNull(),
            "speakers": speakersValue,
            "speaker_embeddings": embeddingsValue,
            "diarization": diarizationValue,
            "embeddings": NSNull(),
            "_engine": engineName,
            "_model": modelName,
            "_elapsed_seconds": elapsed,
            "_diarized": diarResult != nil,
            "_session_tracked": trackingEpoch != nil,
            "_session_tracking_epoch": trackingEpoch.map { $0 as Any } ?? NSNull(),
            // Which engine produced `text` and `segments`. `_engine` stays this
            // server's own name, which clients use to recognise it.
            "_text_engine": transcript.engine,
            "_text_model": transcript.model,
            "_text_fallback": textFallback.map { $0 as Any } ?? NSNull(),
        ]
        log("transcribe: ok chars=\(cleanText.count) segs=\(segments.count) elapsed=\(String(format: "%.2f", elapsed))s speakers=\(diarResult?.segments.count ?? 0) text=\(transcript.engine)")
        return jsonResponse(200, "OK", body)
    }
}

// MARK: - Startup

// Start the HTTP server immediately so /health is reachable while models load.
do {
    server.listenAddressIPv4 = ProcessInfo.processInfo.environment["FLUIDAUDIO_STT_BIND_ADDRESS"]
    try server.start(port, forceIPv4: true)
    log("fluidaudio-stt listening on http://localhost:\(port)  (engine=\(engineName) model=\(modelName) cors_origins=\(corsOriginsSetting))")
} catch {
    log("FATAL: failed to bind port \(port): \(error)")
    exit(1)
}
log("live text for marked slices: \(liveTextClient?.url.absoluteString ?? "off")")

// Step 1: Load diarizer models (downloads from HuggingFace on first run,
// uses local cache thereafter). Block main thread here so enforceOffline is
// set only AFTER the download attempt — a Task{} without this semaphore races
// with the enforceOffline assignment and always sees enforceOffline=true.
let diarSem = DispatchSemaphore(value: 0)
Task {
    let t0 = Date()
    do {
        let models = try await DiarizerModels.download()
        let manager = DiarizerManager()
        manager.initialize(models: models)
        diarizerHolder.service = DiarizerService(manager: manager)
        log("Diarizer ready in \(String(format: "%.2f", Date().timeIntervalSince(t0)))s (pyannote + wespeaker)")
    } catch {
        log("Diarizer not available: \(error) — transcription will work without speaker labels")
    }
    diarSem.signal()
}
diarSem.wait()

// Step 2: Prevent ASR from auto-downloading missing model files.
// Set AFTER diarizer so pyannote/wespeaker models can reach HuggingFace.
DownloadUtils.enforceOffline = true

// Step 3: Load ASR models on the concurrency pool, then publish the warm service.
log("Loading Parakeet v3 models from \(modelDir.path) ...")
Task {
    let t0 = Date()
    do {
        let models = try await AsrModels.load(from: modelDir, version: .v3)
        let manager = AsrManager(config: .default, models: models)
        guard await manager.isAvailable else {
            log("FATAL: AsrManager reports not available after load")
            exit(1)
        }
        holder.service = TranscriptionService(manager: manager)
        log("ASR models loaded and warm in \(String(format: "%.2f", Date().timeIntervalSince(t0)))s — ready")
    } catch {
        log("FATAL: ASR model load failed: \(error)")
        exit(1)
    }
}

// Park the main thread to run GCD work forever. Never returns.
dispatchMain()
