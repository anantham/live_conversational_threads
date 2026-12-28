import Foundation
import FluidAudio
import Swifter
import AVFoundation

// fluidaudio-stt: an HTTP speech-to-text server (Parakeet ASR, optional speaker diarization).
//
// There is no authentication. Whoever can open a connection to the port can use every route, and an
// Authorization header is accepted and ignored. Unless FLUIDAUDIO_STT_BIND_ADDRESS is set it listens on every
// interface, so what keeps others out is the network it is on (the tailnet, the machine's firewall), not this
// program. What this program does guarantee are the limits below: an upload is only ever read as its own
// audio, and its size, its length and the time spent converting it are bounded. See README.md, and check_upload_safety.py for the checks that prove them.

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

let engineName = "fluidaudio-parakeet"
let modelName = "parakeet-tdt-0.6b-v3"

func log(_ msg: String) {
    let ts = ISO8601DateFormatter().string(from: Date())
    FileHandle.standardError.write("[\(ts)] \(msg)\n".data(using: .utf8)!)
}

// MARK: - Settings (read once, before anything listens)

/// Stop the server at startup. A setting that is present but cannot be used must never quietly become the
/// default: the default port is the live service's own, and the default address is every interface.
func refuseToStart(_ message: String) -> Never {
    log("FATAL: \(message)")
    exit(1)
}

let environment = ProcessInfo.processInfo.environment

/// A whole number from the environment; `fallback` only when the variable is not set at all.
func wholeNumberSetting(_ name: String, default fallback: Int, allowed: ClosedRange<Int>) -> Int {
    guard let raw = environment[name] else { return fallback }
    guard let value = Int(raw), allowed.contains(value) else {
        refuseToStart("\(name)='\(raw)' is not a whole number from \(allowed.lowerBound) to \(allowed.upperBound). "
            + "Correct it, or unset it to use \(fallback).")
    }
    return value
}

/// Port 5096 unless FLUIDAUDIO_STT_PORT names another (used to run a second
/// copy beside the live service when checking a change).
let port = UInt16(wholeNumberSetting("FLUIDAUDIO_STT_PORT", default: 5096, allowed: 1...65535))

/// The IPv4 address to listen on, from FLUIDAUDIO_STT_BIND_ADDRESS. Not set means every interface (0.0.0.0),
/// which is how other machines on the tailnet reach this service at <tailnet address>:<port>.
/// A value must be a dotted IPv4 address. A host name, an IPv6 address or a stray space used to be taken
/// as "every interface" without a word, while the log said localhost.
let bindSetting = environment["FLUIDAUDIO_STT_BIND_ADDRESS"]
let bindAddress: in_addr = {
    var parsed = in_addr(s_addr: INADDR_ANY)
    if let bindSetting, inet_pton(AF_INET, bindSetting, &parsed) != 1 {
        refuseToStart("FLUIDAUDIO_STT_BIND_ADDRESS='\(bindSetting)' is not an IPv4 address such as 127.0.0.1. "
            + "Correct it, or unset it to listen on every interface.")
    }
    return parsed
}()

/// Largest request body accepted, in bytes (FLUIDAUDIO_STT_MAX_UPLOAD_MB, default 512). The body is held in
/// memory about three times over while it is parsed and stored, so this is also what bounds that.
/// The browser clients send at most 20 MiB; other callers upload whole recordings as 16 kHz mono WAV, about
/// 110 MiB an hour, so the default has room for the four hours below.
let maxUploadBytes = wholeNumberSetting("FLUIDAUDIO_STT_MAX_UPLOAD_MB", default: 512, allowed: 1...4096) * 1024 * 1024

/// Longest audio transcribed, in seconds (FLUIDAUDIO_STT_MAX_AUDIO_SECONDS, default four hours). The decoded
/// samples are held in memory (about 230 MiB an hour, more than once), and a few megabytes of compressed
/// silence can decode to days.
let maxAudioSeconds = wholeNumberSetting("FLUIDAUDIO_STT_MAX_AUDIO_SECONDS", default: 4 * 3600, allowed: 1...86400)

/// Largest request line plus headers read before the request is refused.
let maxRequestHeadBytes = 64 * 1024

/// Where the server listens, for the log.
let listenText = "\(bindSetting ?? "0.0.0.0"):\(port)\(bindSetting == nil ? " (every interface)" : "")"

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
        refuseToStart(problem.message)
    }
}()

let voiceEmbeddingClient = VoiceEmbeddingClient(textURL: liveTextClient?.url)

// MARK: - JSON response shapes
// `text`, `segments` and `language` have the shape the mlx-whisper server (`local_stt/server.py`) returns.
// `speaker_embeddings` does not: see where the reply is built.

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
/// present, each segment gets a `speaker` field: DiarizerManager's speaker ids
/// ("1", "2", ...). Without a `session_id` they restart at "1" for every request.
/// With one they continue across the requests of that recording, for as long as
/// its tracker lives (the reply's `_session_tracking_epoch` changes when it does not).
/// A segment no diarization interval overlaps has no `speaker`.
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

// MARK: - Storing and converting an upload

/// Extensions an upload's own file name may keep on disk; any other name is stored as ".bin".
/// The name comes from the uploader and both decoders read an extension as a hint. ffmpeg treats a text file
/// as an HLS playlist, which lists other files for it to read, only when it is called .m3u8 or .m3u.
/// CoreAudio opens every format below by content alone, so the extension is a convenience, never a need.
let storedExtensions: Set<String> = ["wav", "mp3", "m4a", "mp4", "flac", "ogg", "webm"]

func storedExtension(forUploadNamed name: String?) -> String {
    let given = ((name ?? "") as NSString).pathExtension.lowercased()
    return storedExtensions.contains(given) ? given : "bin"
}

/// The only container formats ffmpeg may read an upload as: what the browsers' MediaRecorder produces
/// (WebM/Opus, Ogg/Opus, MP4/AAC) and the file types the clients import (MP3, WAV, M4A, FLAC).
/// Each of these holds its own audio. ffmpeg also understands playlists and scripts (hls, concat, dash, sdp, ...)
/// that tell it to open OTHER files or addresses; with one of those an upload of a few lines of text got a
/// private recording on this disk transcribed and returned. The list is an allowlist so that a format added
/// to ffmpeg later is refused until someone decides about it.
/// QuickTime/MP4 files can also point at another file (a data reference); ffmpeg skips those unless
/// -enable_drefs is given, which it never is here.
/// aiff, caf and aac are here because a live slice is always converted before it is passed on, and these open
/// natively today; each holds only its own audio.
let transcodeFormats = "matroska,webm,ogg,mov,mp4,m4a,3gp,3g2,mj2,mp3,wav,flac,aiff,caf,aac"

/// How long ffmpeg may take over one upload before it is killed.
let transcodeTimeoutSeconds = 120

/// Fixed places, never $PATH. Looked up for each use, so /health tells the truth after an install or removal.
func ffmpegPath() -> String? {
    ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"]
        .first { FileManager.default.isExecutableFile(atPath: $0) }
}

enum TranscodeOutcome {
    case converted
    case noFFmpeg
    case couldNotStart(Error)
    case refused(exitStatus: Int32)
    case timedOut
}

/// Convert an upload CoreAudio cannot open to 16 kHz mono WAV. Returns only once ffmpeg has exited.
func transcodeToWav(from input: URL, to output: URL) -> TranscodeOutcome {
    guard let ffmpeg = ffmpegPath() else { return .noFFmpeg }
    let process = Process()
    process.executableURL = URL(fileURLWithPath: ffmpeg)
    process.arguments = [
        "-nostdin", "-y", "-hide_banner", "-loglevel", "error",
        // Input options: read plain files only, and only as one of the container formats above.
        "-protocol_whitelist", "file", "-format_whitelist", transcodeFormats,
        "-i", input.path,
        // Output option: stop writing one second past the length limit. That is enough to see the upload is
        // too long without decoding, and putting on disk, the rest of it. The limit is on bytes written
        // (16 kHz, 16-bit, mono = 32000 a second), because -t counts timestamps, and those can start late
        // or early: -t came out 7 ms short on WebM/Opus.
        "-fs", "\((maxAudioSeconds + 1) * 32000)",
        "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", output.path,
    ]
    let exited = DispatchSemaphore(value: 0)
    process.terminationHandler = { _ in exited.signal() }
    do {
        try process.run()
    } catch {
        return .couldNotStart(error)
    }
    if exited.wait(timeout: .now() + .seconds(transcodeTimeoutSeconds)) == .timedOut {
        // SIGKILL, not SIGTERM: ffmpeg catches SIGTERM and can sit on it (seen: still running 6 s later),
        // and a stopped process does not act on it at all. There is nothing of ffmpeg's to save.
        kill(process.processIdentifier, SIGKILL)
        exited.wait()
        return .timedOut
    }
    return process.terminationStatus == 0 ? .converted : .refused(exitStatus: process.terminationStatus)
}

// MARK: - ASR service (warm, persistent)

actor TranscriptionService {
    private let manager: AsrManager

    init(manager: AsrManager) {
        self.manager = manager
    }

    private var running = 0

    /// Also returns how many other transcriptions were already running when this one started.
    /// Actors give up isolation at `await`, so calls overlap here and queue inside `AsrManager`;
    /// the time of a call that started behind others includes that wait, which this count flags.
    func transcribe(url: URL) async throws -> (result: ASRResult, othersRunning: Int) {
        let others = running
        running += 1
        defer { running -= 1 }
        var state = try TdtDecoderState()
        return (try await manager.transcribe(url, decoderState: &state), others)
    }
}

// MARK: - Diarizer service (warm, persistent)

enum LiveDiarizationProfile: String, CaseIterable {
    case standard
    case shortTurns = "short_turns"
    case sortformer

    var minimumSegmentSeconds: Float? {
        switch self {
        case .standard: 1.0
        case .shortTurns: 0.35
        case .sortformer: nil
        }
    }
}

actor DiarizerService {
    private struct TrackingKey: Hashable {
        let session: String
        let profile: LiveDiarizationProfile
    }

    struct Output {
        let result: DiarizationResult
        let embeddings: [String: [Float]]
        let voiceSamples: [String: SoloVoiceInput]
        let epoch: String?
    }

    private struct Session {
        let epoch: String
        let speakers: SpeakerManager
        let lastUsed: ContinuousClock.Instant
    }

    private let standardDiarizer: DiarizerManager
    private let shortTurnDiarizer: DiarizerManager
    private let emptySpeakers: SpeakerManager
    private let emptyLiveSpeakers: SpeakerManager
    private let sessionLimit = 16
    private let idleLimit: Duration = .seconds(300)
    private var sessions: [TrackingKey: Session] = [:]

    init(models: DiarizerModels) {
        let standard = DiarizerManager()
        standard.initialize(models: models)
        standardDiarizer = standard

        let short = DiarizerManager(config: .init(minSpeechDuration: 0.35))
        short.initialize(models: models)
        shortTurnDiarizer = short

        // Both live profiles use the same one-second gate for creating a new speaker.
        // Replacing the short-turn manager's tracker also preserves all clustering defaults.
        emptySpeakers = standard.speakerManager
        var liveSpeakers = standard.speakerManager
        // The SDK defaults allow a cosine distance of 0.84. That joined dissimilar
        // voices across live windows, where the same speaker rarely spans the whole upload.
        liveSpeakers.speakerThreshold = 0.55
        liveSpeakers.embeddingThreshold = 0.4
        self.emptyLiveSpeakers = liveSpeakers
    }

    /// Forget trackers nobody has used for `idleLimit`. Runs before every lookup and once a minute (see
    /// Startup), so a quiet server does not keep the last recordings' voice vectors until the next request.
    func forgetIdleSessions() {
        let now = ContinuousClock.now
        let before = sessions.count
        sessions = sessions.filter { $0.value.lastUsed.duration(to: now) < idleLimit }
        if sessions.count < before { log("diarize: forgot \(before - sessions.count) idle speaker tracker(s)") }
    }

    /// Reuse the loaded models while giving each recording its own speaker state.
    func diarize(
        samples: [Float], sessionId: String?, profile: LiveDiarizationProfile,
        includeEmbeddings: Bool, includeVoiceSamples: Bool, includeVoicePCM: Bool
    ) throws
        -> Output
    {
        forgetIdleSessions()
        // A new session id gets a tracker only while one is free; a tracker is given up when its recording
        // has been idle for `idleLimit`, never to make room. Session ids are free to invent (the server has
        // no authentication), and "the newest id takes the oldest tracker" let 16 throwaway ids reset the
        // speakers of every recording in progress. With every tracker taken the upload is diarized
        // untracked and the reply says so (`_session_tracked: false`); the live client then labels that
        // slice's speakers on their own, as it does for any untracked reply.
        var key = sessionId.map { TrackingKey(session: $0, profile: profile) }
        if let candidate = key, sessions[candidate] == nil, sessions.count >= sessionLimit {
            log("diarize: all \(sessionLimit) speaker trackers are taken; this upload is diarized untracked")
            key = nil
        }
        let manager = profile == .shortTurns ? shortTurnDiarizer : standardDiarizer
        let prior = key.flatMap { sessions[$0] }
        manager.speakerManager = prior?.speakers ?? (key == nil ? emptySpeakers : emptyLiveSpeakers)
        defer { manager.speakerManager = emptySpeakers }

        let result = try manager.performCompleteDiarization(samples, sampleRate: 16000)
        var epoch: String?
        if let key {
            let currentEpoch = prior?.epoch ?? UUID().uuidString
            sessions[key] = Session(
                epoch: currentEpoch, speakers: manager.speakerManager, lastUsed: .now
            )
            epoch = currentEpoch
        }

        // Export vectors from this upload only. The tracking state can contain
        // vectors from earlier uploads that did not request embedding export.
        // One vector per speaker: the WeSpeaker output for a single window of about 10 s, as the model gave
        // it (not normalised, not averaged). Of a speaker's windows the one with the highest FluidAudio
        // `qualityScore` is kept. That score is the vector's size (capped) times the frames the speaker is
        // active in the whole window, divided by the frames of this one segment. The shorter the segment, the
        // higher it comes out, so a fragment outscores long clean speech: it picks a vector, it does not
        // measure how good one is.
        let voiceSamples = includeVoiceSamples ? soloVoiceSamples(audio: samples, segments: result.segments, includePCM: includeVoicePCM) {
            try manager.extractSpeakerEmbedding(from: $0)
        } : [:]
        guard includeEmbeddings else { return Output(result: result, embeddings: [:], voiceSamples: voiceSamples, epoch: epoch) }
        var candidates: [String: TimedSpeakerSegment] = [:]
        for segment in result.segments where
            segment.embedding.count == SpeakerManager.embeddingSize && segment.embedding.allSatisfy(\.isFinite)
        {
            if let prior = candidates[segment.speakerId], prior.qualityScore >= segment.qualityScore { continue }
            candidates[segment.speakerId] = segment
        }
        return Output(result: result, embeddings: candidates.mapValues(\.embedding), voiceSamples: voiceSamples, epoch: epoch)
    }

}

// MARK: - Service holders

final class ServiceHolder<Service: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var _service: Service?
    var service: Service? {
        get { lock.lock(); defer { lock.unlock() }; return _service }
        set { lock.lock(); _service = newValue; lock.unlock() }
    }
}

let holder = ServiceHolder<TranscriptionService>()
let diarizerHolder = ServiceHolder<DiarizerService>()
let sortformerHolder = ServiceHolder<SortformerLiveDiarizer>()
let sortformerVoiceHolder = ServiceHolder<SortformerVoiceEncoder>()
/// A Sortformer voice-vector request skips speakers not started within this many seconds of the
/// diarization finishing, and says `timed_out`, rather than hold up the slice.
let sortformerVoiceDeadlineSeconds = 2.0

// MARK: - Sync/async bridge helper

final class ResultBox<T>: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Result<T, Error>?
    func set(_ v: Result<T, Error>) { lock.lock(); value = v; lock.unlock() }
    func get() -> Result<T, Error>? { lock.lock(); defer { lock.unlock() }; return value }
}

// MARK: - Request timing

/// Requests in progress, and when the last one finished. Each transcription logs both, so a slow
/// reply says whether it waited behind others, came after a long idle, or was slow on its own.
final class RequestLoad: @unchecked Sendable {
    private let lock = NSLock()
    private var inflight = 0
    private var lastFinished: Date?

    /// Requests now in progress including this one, and seconds since the previous one finished.
    func begin() -> (inflight: Int, idleSeconds: Double?) {
        lock.lock(); defer { lock.unlock() }
        inflight += 1
        return (inflight, lastFinished.map { Date().timeIntervalSince($0) })
    }

    func end() {
        lock.lock(); defer { lock.unlock() }
        inflight -= 1
        lastFinished = Date()
    }
}

let requestLoad = RequestLoad()

/// The caller's X-Request-ID, for the log only: letters, digits, '-' and '_', at most 64.
func loggableRequestID(_ header: String?) -> String {
    guard let header, !header.isEmpty, header.count <= 64,
          header.unicodeScalars.allSatisfy({ CharacterSet.alphanumerics.contains($0) && $0.isASCII || $0 == "-" || $0 == "_" })
    else { return "-" }
    return header
}

func seconds(_ value: Double) -> String { String(format: "%.2f", value) }

// MARK: - HTTP responses

func jsonResponse(_ code: Int, _ reason: String, _ obj: Any) -> HttpResponse {
    let data = (try? JSONSerialization.data(withJSONObject: obj)) ?? Data("{}".utf8)
    return jsonResponse(code, reason, data: data)
}

func jsonResponse(_ code: Int, _ reason: String, data: Data) -> HttpResponse {
    let headers = [
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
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
/// This governs which web pages may READ a reply. It is not access control: any
/// page can still send a plain multipart POST that the server will run, and a
/// caller that is not a browser is not bound by it at all.
let corsOriginsSetting = (environment["LOCAL_STT_CORS_ORIGINS"] ?? "*")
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

/// Sortformer can replay earlier activity from this stream. Keep it on the
/// native loopback route even when Standard is available to other machines.
func allowsSortformer(_ request: HttpRequest) -> Bool {
    guard request.address == "127.0.0.1", let host = request.headers["host"]?.lowercased(),
          host == "127.0.0.1:\(port)" || host == "localhost:\(port)" else { return false }
    return !request.headers.keys.contains {
        $0 == "origin" || $0 == "forwarded" || $0 == "x-real-ip"
            || $0.hasPrefix("x-forwarded-") || $0.hasPrefix("sec-fetch-")
    }
}

server["/health"] = withCORS { request in
    let ready = holder.service != nil
    let hasDiarizer = diarizerHolder.service != nil
    let hasSortformer = allowsSortformer(request) && sortformerHolder.service != nil
    var profiles: [LiveDiarizationProfile] = hasDiarizer ? [.standard, .shortTurns] : []
    if hasSortformer { profiles.append(.sortformer) }
    let body: [String: Any] = [
        "status": ready ? "healthy" : "loading",
        "engine": engineName,
        "model": modelName,
        "diarization": profiles.isEmpty ? "unavailable" : "ready",
        "diarization_profiles": profiles.map(\.rawValue),
        "diarization_only": true,
        "sortformer_enrollment": hasSortformer && bindSetting == "127.0.0.1",
        // Whether a second server is configured for live-slice text, not whether it
        // is up: each transcription reply names the engine that produced its text.
        "live_text": liveTextClient != nil ? "configured" : "off",
        // Without ffmpeg only what CoreAudio opens can be transcribed: Chrome's WebM slices cannot.
        "transcoder": ffmpegPath() != nil ? "ffmpeg" : "unavailable",
    ]
    return jsonResponse(ready ? 200 : 503, ready ? "OK" : "Service Unavailable", body)
}

server.POST["/v1/audio/transcriptions"] = withCORS { request in
    let reqStart = Date()
    let requestID = loggableRequestID(request.headers["x-request-id"])
    UsageNote.current?.model = modelName
    let load = requestLoad.begin()
    defer { requestLoad.end() }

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
    let includeTokenTimings = parts.first(where: { $0.name == "include_token_timings" })
        .flatMap { String(bytes: $0.body, encoding: .utf8) } == "true"
    let includeVoiceSamples = parts.first(where: { $0.name == "include_voice_samples" })
        .flatMap { String(bytes: $0.body, encoding: .utf8) } == "true"
    let legacyVoiceModel = "wespeaker-256"
    let voiceSampleModel: String
    if includeVoiceSamples, let specifiedModel = parts.first(where: { $0.name == "voice_sample_model" }) {
        guard let model = String(bytes: specifiedModel.body, encoding: .utf8),
              model == legacyVoiceModel || model == VoiceEmbeddingClient.model
        else { return jsonResponse(400, "Bad Request", ["error": "unsupported voice sample model"]) }
        voiceSampleModel = model
    } else {
        voiceSampleModel = legacyVoiceModel
    }
    let interoperableVoice = voiceSampleModel == VoiceEmbeddingClient.model
    // A live recording marks each ~6 s slice. Slices begin mid-sentence, which is
    // where Parakeet drops words, so their text comes from the live-text server
    // when one is configured.
    let liveSlice = parts.first(where: { $0.name == "live_slice" })
        .flatMap { String(bytes: $0.body, encoding: .utf8) }
        .map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "true" } ?? false
    let speakerOnlyFields = parts.filter { $0.name == "diarization_only" }
    let diarizationOnly: Bool
    if speakerOnlyFields.isEmpty {
        diarizationOnly = false
    } else {
        guard speakerOnlyFields.count == 1,
              let value = Bool(String(decoding: speakerOnlyFields[0].body, as: UTF8.self)) else {
            return jsonResponse(400, "Bad Request", ["error": "diarization_only must be a single boolean"])
        }
        diarizationOnly = value
    }
    // Speaker-only requests may ask for voice vectors only with exactly one `sortformer` profile field;
    // every other combination is refused here as before, with the same body.
    let profileFields = parts.filter { $0.name == "diarization_profile" }
    let asksSortformerOnly = diarizationOnly && includeEmbeddings && profileFields.count == 1
        && profileFields[0].body.elementsEqual(LiveDiarizationProfile.sortformer.rawValue.utf8)
    if diarizationOnly, !(diarizeRequested && liveSlice && sessionId != nil && !includeTokenTimings
                         && (!includeEmbeddings || asksSortformerOnly) && !includeVoiceSamples) {
        return jsonResponse(400, "Bad Request", [
            "error": "diarization_only requires tracked live diarization without text timing or voice export",
        ])
    }
    let service = diarizationOnly ? nil : holder.service
    guard diarizationOnly || service != nil else {
        return jsonResponse(503, "Service Unavailable", ["error": "models still loading"])
    }
    let requestedProfiles = profileFields
    let profile: LiveDiarizationProfile
    if requestedProfiles.isEmpty {
        profile = .standard
    } else {
        guard requestedProfiles.count == 1,
              let raw = String(bytes: requestedProfiles[0].body, encoding: .utf8),
              let requested = LiveDiarizationProfile(rawValue: raw) else {
            return jsonResponse(400, "Bad Request", ["error": "unsupported diarization profile"])
        }
        profile = requested
    }
    if profile == .shortTurns {
        guard diarizeRequested, liveSlice, sessionId != nil, !includeVoiceSamples else {
            return jsonResponse(400, "Bad Request", [
                "error": "short_turns requires tracked live diarization without voice samples",
            ])
        }
        guard diarizerHolder.service != nil else {
            return jsonResponse(503, "Service Unavailable", ["error": "short_turns diarization is unavailable"])
        }
    }
    if profile == .sortformer && !allowsSortformer(request) {
        return jsonResponse(403, "Forbidden", ["error": "Sortformer requires a direct local request"])
    }
    let requestedEnrollment = parts.filter { $0.name == "sortformer_enrollment_pcm16" }
    var enrollment: [Data] = []
    if !requestedEnrollment.isEmpty {
        guard profile == .sortformer, bindSetting == "127.0.0.1", request.headers["origin"] == nil,
              requestedEnrollment.count == 1,
              let clips = SortformerLiveDiarizer.parseEnrollment(requestedEnrollment[0].body) else {
            return jsonResponse(400, "Bad Request", ["error": "Enrollment requires a loopback Sortformer service and up to four distinct PCM16 clips"])
        }
        enrollment = clips
    }
    let sortformerRequest: SortformerLiveDiarizer.Request?
    if profile == .sortformer {
        let indices = parts.filter { $0.name == "diarization_slice_index" }
        let finals = parts.filter { $0.name == "diarization_final" }
        guard diarizeRequested, liveSlice, let sessionId, !includeVoiceSamples,
              indices.count == 1, let index = Int(String(decoding: indices[0].body, as: UTF8.self)),
              (0...14_399).contains(index), finals.count == 1,
              let final = Bool(String(decoding: finals[0].body, as: UTF8.self)) else {
            // The same body as before for requests without `include_embeddings`, which Sortformer now accepts.
            return jsonResponse(400, "Bad Request", ["error": includeEmbeddings
                ? "Sortformer requires indexed live audio, a final flag and no voice samples"
                : "Sortformer requires indexed live audio, a final flag and no embedding export"])
        }
        guard sortformerHolder.service != nil else {
            return jsonResponse(503, "Service Unavailable", ["error": "Sortformer model is unavailable"])
        }
        guard enrollment.isEmpty || index == 0 else {
            return jsonResponse(400, "Bad Request", ["error": "Sortformer enrollment belongs on the first slice"])
        }
        sortformerRequest = .init(session: sessionId, index: index, final: final, enrollment: enrollment,
                                  findSoloSpeech: includeEmbeddings)
    } else {
        sortformerRequest = nil
        if diarizationOnly, diarizerHolder.service == nil {
            return jsonResponse(503, "Service Unavailable", ["error": "speaker diarization is unavailable"])
        }
    }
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

    // Store the upload, then make sure it is audio this server can read before any model sees it.
    let uploadName = filePart.fileName ?? "?"
    let rawURL = FileManager.default.temporaryDirectory
        .appendingPathComponent("fa-stt-raw-\(UUID().uuidString).\(storedExtension(forUploadNamed: filePart.fileName))")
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
    log("transcribe: \(uploadName) req=\(requestID) bytes=\(filePart.body.count) diarize=\(diarizeRequested) live_slice=\(liveSlice) "
        + "inflight=\(load.inflight) idle=\(load.idleSeconds.map { seconds($0) + "s" } ?? "first") stored as \(rawURL.lastPathComponent)")

    // CoreAudio first; ffmpeg for what CoreAudio cannot open (WebM/Opus from Chrome's MediaRecorder) or opens
    // without finding samples (a FLAC written to a pipe, Opus in MP4). An upload neither can turn into audio is
    // refused here, with the reason, instead of being handed on.
    //
    // A live slice that goes to the second server is always converted, also when CoreAudio opened it: only the
    // WAV this server wrote is passed on, never the uploader's bytes. A file can be an MP3 to CoreAudio and a
    // script naming other files to ffmpeg, and that server runs ffmpeg without the restrictions used here.
    let passesOn = !diarizationOnly && liveSlice && liveTextClient != nil
    var tmpURL = rawURL
    var passOnURL: URL? = nil
    var audio = try? AVAudioFile(forReading: rawURL)
    let opensNatively = (audio?.length ?? 0) > 0
    if !opensNatively || passesOn {
        switch transcodeToWav(from: rawURL, to: wavURL) {
        case .converted:
            let converted = try? AVAudioFile(forReading: wavURL)
            if !opensNatively {
                tmpURL = wavURL
                audio = converted
            }
            if passesOn, (converted?.length ?? 0) > 0 { passOnURL = wavURL }
        case .refused(let exitStatus):
            // Refused below, also when CoreAudio opened it: what ffmpeg will not read as plain audio is not trusted.
            log("transcribe: ffmpeg refused \(uploadName) (exit \(exitStatus))")
            audio = nil
        case .noFFmpeg where opensNatively, .couldNotStart where opensNatively, .timedOut where opensNatively:
            log("transcribe: \(uploadName) could not be converted for the second server — using \(engineName) text for this slice")
        case .noFFmpeg:
            log("transcribe: \(uploadName) needs converting and no ffmpeg is installed (looked in /opt/homebrew/bin, /usr/local/bin, /usr/bin)")
            return jsonResponse(500, "Internal Server Error", ["error": "this upload needs converting and the server has no ffmpeg"])
        case .couldNotStart(let error):
            log("transcribe: ffmpeg failed to launch for \(uploadName): \(error)")
            return jsonResponse(500, "Internal Server Error", ["error": "the server could not start ffmpeg to convert this upload"])
        case .timedOut:
            log("transcribe: ffmpeg did not finish \(uploadName) within \(transcodeTimeoutSeconds) s and was killed")
            return jsonResponse(503, "Service Unavailable",
                                ["error": "converting the upload did not finish within \(transcodeTimeoutSeconds) s and was stopped"])
        }
    }
    // No audio: neither decoder could read the upload, or one read it and found no samples (ffmpeg exits 0
    // with a WAV header and nothing after it for an input whose audio it would not read).
    guard let audio, audio.length > 0 else {
        log("transcribe: \(uploadName) is not audio this server can decode")
        return jsonResponse(415, "Unsupported Media Type", ["error": "the upload is not audio this server can decode"])
    }
    let audioSeconds = Double(audio.length) / audio.processingFormat.sampleRate
    UsageNote.current?.audioSeconds = audioSeconds
    guard audioSeconds <= Double(maxAudioSeconds) else {
        log("transcribe: refused \(uploadName): \(Int(audioSeconds)) s of audio, over the \(maxAudioSeconds) s limit")
        return jsonResponse(413, "Content Too Large",
                            ["error": "the audio is longer than this server accepts", "max_audio_seconds": maxAudioSeconds])
    }

    // Run ASR, (optionally) diarization and (for live slices) the live-text
    // request concurrently. Text requests always run Parakeet as a fallback
    // when the live-text server is busy, down or returns nothing.
    let asrBox = ResultBox<ASRResult>()
    let prepared = Date()
    // Seconds the transcription took (including any wait behind others) and how many were running.
    let asrTiming = ResultBox<(seconds: Double, othersRunning: Int)>()
    let diarBox = ResultBox<DiarizerService.Output?>()
    let sortformerBox = ResultBox<SortformerLiveDiarizer.Response>()
    // Sortformer speaker label -> (WeSpeaker vector, seconds of solo speech it came from). Set only
    // when `include_embeddings` asked for it. Returned to the caller and never logged or kept.
    let sortformerVoices = ResultBox<[String: (vector: [Float], soloSeconds: Double)]>()
    // Why a Sortformer reply that asked for vectors has the ones it has; see `speaker_embeddings_status`.
    let sortformerVoiceStatus = ResultBox<String>()
    let sem = DispatchSemaphore(value: 0)
    let sem2 = DispatchSemaphore(value: 0)

    if let service {
        Task {
            defer { sem.signal() }
            do {
                let asked = Date()
                let (result, othersRunning) = try await service.transcribe(url: tmpURL)
                asrTiming.set(.success((Date().timeIntervalSince(asked), othersRunning)))
                asrBox.set(.success(result))
            } catch {
                asrBox.set(.failure(error))
            }
        }
    }

    if let sortformerRequest, let sortformer = sortformerHolder.service {
        Task {
            defer { sem2.signal() }
            if let samples = extractAudioSamples(from: tmpURL) {
                do {
                    let response = try await sortformer.diarize(samples: samples, request: sortformerRequest)
                    sortformerBox.set(.success(response))
                    if sortformerRequest.findSoloSpeech {
                        let started = Date()
                        let clips = sortformerVoiceClips(audio: samples, ranges: response.soloSpeech,
                                                         minimumSamples: SortformerLiveDiarizer.sampleRate,
                                                         maximumSamples: 10 * SortformerLiveDiarizer.sampleRate)
                        var voices: [String: (vector: [Float], soloSeconds: Double)] = [:]
                        let status: String
                        if clips.isEmpty {
                            status = "no_solo_speech"
                        } else if let encoder = sortformerVoiceHolder.service {
                          // The holder is read once: admission and release always pair on this branch.
                          if !SortformerVoiceEncoder.admit() {
                            status = "busy"
                          } else {
                            defer { SortformerVoiceEncoder.release() }
                            let outcome = await encoder.embed(
                                clips, deadline: ContinuousClock.now + .milliseconds(Int(sortformerVoiceDeadlineSeconds * 1000)))
                            for (speaker, vector) in outcome.vectors {
                                voices[speaker] = (vector, Double(clips[speaker]!.count) / Double(SortformerLiveDiarizer.sampleRate))
                            }
                            status = outcome.expired ? "timed_out"
                                : outcome.failures == 0 ? "ok"
                                : voices.isEmpty ? "failed" : "partial"
                          }
                        } else {
                            status = "encoder_unavailable"
                        }
                        // Counts, status and timing only: the vectors themselves are never logged.
                        log("transcribe: Sortformer voices req=\(requestID) speakers=\(response.soloSpeech.count) "
                            + "clips=\(clips.count) vectors=\(voices.count) status=\(status) "
                            + "in \(Int(Date().timeIntervalSince(started) * 1000)) ms")
                        sortformerVoices.set(.success(voices))
                        sortformerVoiceStatus.set(.success(status))
                    }
                } catch {
                    log("transcribe: Sortformer failed: \(error.localizedDescription)")
                    if sortformerRequest.findSoloSpeech { sortformerVoiceStatus.set(.success("diarization_failed")) }
                }
            } else if sortformerRequest.findSoloSpeech {
                sortformerVoiceStatus.set(.success("diarization_failed"))
            }
        }
    } else if diarizeRequested, let diarService = diarizerHolder.service {
        Task {
            if let samples = extractAudioSamples(from: tmpURL) {
                do {
                    let out = try await diarService.diarize(
                        samples: samples, sessionId: sessionId, profile: profile, includeEmbeddings: includeEmbeddings,
                        includeVoiceSamples: includeVoiceSamples, includeVoicePCM: interoperableVoice
                    )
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
    // It is given only the WAV converted above, never the uploader's bytes.
    var liveOutcome: Result<LiveText, LiveTextFailure>? = nil
    if let passOnURL, let client = liveTextClient {
        liveOutcome = client.transcribe(fileURL: passOnURL, language: languageCode)
    }

    if service != nil { sem.wait() }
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
    case _ where diarizationOnly:
        transcript = ("", [], "not_requested", "not_requested")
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
        } else if passesOn {
            textFallback = "not_converted"  // logged above, with the reason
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
        let cleanText = transcript.text.trimmingCharacters(in: .whitespacesAndNewlines)
        let segments = buildSegments(from: transcript.pieces, fullText: cleanText)

        var diarResult: DiarizationResult? = nil
        var speakerEmbMap: [String: [Float]]? = nil
        var enrollmentSamples: [String: SoloVoiceInput] = [:]
        var trackingEpoch: String? = nil
        var sortformerSlices: [[String: Any]]?
        var sortformerEnrolledSlots: [String: Int]?
        if case .success(let result)? = sortformerBox.get() {
            sortformerSlices = result.completed.map(\.json)
            trackingEpoch = result.epoch
            sortformerEnrolledSlots = result.enrolledSlots
        }
        if case .success(let d) = diarBox.get(), let pair = d {
            diarResult = pair.result
            speakerEmbMap = pair.embeddings
            enrollmentSamples = pair.voiceSamples
            trackingEpoch = pair.epoch
        }
        if diarizationOnly, diarResult == nil, sortformerSlices == nil {
            return jsonResponse(500, "Internal Server Error", ["error": "speaker diarization did not return activity"])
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

        // Not the Python server's shape, although the key is the same: that one returns a flat
        // {speaker: vector} of ECAPA means, this one {model_id, speakers: {speaker: vector}} of raw WeSpeaker
        // vectors. "wespeaker-256" is this server's own label (256 values from FluidAudio's wespeaker_v2);
        // it does not name a model version, and Package.swift accepts any FluidAudio from 0.15.4 up.
        // `include_embeddings` does nothing without `diarize=true` (the Python server turns diarization on).
        // Sortformer replies add `dimensions` and `solo_seconds`. Their vectors are WeSpeaker's raw output
        // (not normalised) for this upload's solo speech, up to 10 s of it, keyed by the Sortformer speaker labels used in
        // `_diarization_completed_slices`. A speaker with under 1 s of solo speech in the finalized part of
        // this slice has no vector; with none, the value is null as before.
        let embeddingsValue: Any
        if case .success(let voices)? = sortformerVoices.get(), !voices.isEmpty {
            embeddingsValue = [
                "model_id": "wespeaker-256",
                "dimensions": SpeakerManager.embeddingSize,
                "speakers": voices.mapValues { $0.vector.map { Double($0) } },
                "solo_seconds": voices.mapValues(\.soloSeconds),
            ] as [String: Any]
        } else if let emb = speakerEmbMap, !emb.isEmpty {
            embeddingsValue = [
                "model_id": "wespeaker-256",
                "speakers": emb.mapValues { $0.map { Double($0) } },
            ] as [String: Any]
        } else {
            embeddingsValue = NSNull()
        }

        let deadline = DispatchTime.now() + 3
        var voiceResponses: [String: [String: Any]] = [:]
        var suggestions: [String: [String: Any]] = [:]
        let wantSuggestions = interoperableVoice && parts.contains {
            $0.name == "include_voice_suggestions" && String(bytes: $0.body, encoding: .utf8) == "true"
        }
        for (speaker, input) in enrollmentSamples.sorted(by: { $0.key < $1.key }) {
            let vectors: [[Float]]?
            if interoperableVoice {
                vectors = input.pcm.flatMap { voiceEmbeddingClient?.encode($0, frames: input.frames, deadline: deadline) }
                if vectors == nil { log("transcribe: ECAPA unavailable for solo speech — keeping transcription") }
            } else {
                vectors = input.vectors
            }
            let dimensions = interoperableVoice ? 192 : SpeakerManager.embeddingSize
            if let sample = input.qualify(vectors, dimensions: dimensions) {
                voiceResponses[speaker] = sample.response
            } else if wantSuggestions, let hint = input.qualify(vectors, dimensions: dimensions, minimum: 0.50) {
                suggestions[speaker] = hint.response
            }
        }

        let elapsed = Date().timeIntervalSince(reqStart)
        var body: [String: Any] = [
            "text": cleanText,
            "segments": segmentDicts,
            "language": NSNull(),
            "speakers": speakersValue,
            "speaker_embeddings": embeddingsValue,
            "speaker_voice_suggestions": suggestions.isEmpty ? NSNull() : [
                "model_id": voiceSampleModel, "speakers": suggestions,
            ] as [String: Any],
            "speaker_voice_samples": voiceResponses.isEmpty ? NSNull() : [
                "model_id": voiceSampleModel, "speakers": voiceResponses,
            ] as [String: Any],
            "diarization": diarizationValue,
            "embeddings": NSNull(),
            "_engine": engineName,
            "_model": modelName,
            "_elapsed_seconds": elapsed,
            "_diarized": diarResult != nil || sortformerSlices != nil,
            // Report the accepted profile even if execution failed. _diarized still certifies actual activity.
            "_diarization_profile": diarizeRequested ? profile.rawValue as Any : NSNull(),
            "_diarization_min_segment_seconds": (diarizeRequested ? profile.minimumSegmentSeconds : nil)
                .map { Double($0) as Any } ?? NSNull(),
            "_diarization_model": sortformerSlices != nil ? SortformerLiveDiarizer.modelID as Any : NSNull(),
            "_sortformer_enrolled_slots": sortformerEnrolledSlots.map { $0 as Any } ?? NSNull(),
            "_diarization_completed_slices": sortformerSlices.map { $0 as Any } ?? NSNull(),
            "_diarization_slice_index": sortformerRequest.map { $0.index as Any } ?? NSNull(),
            "_diarization_final": sortformerRequest.map { $0.final as Any } ?? NSNull(),
            "_session_tracked": trackingEpoch != nil,
            "_session_tracking_epoch": trackingEpoch.map { $0 as Any } ?? NSNull(),
            // Which engine produced `text` and `segments`. `_engine` stays this
            // server's own name, which clients use to recognise it.
            "_text_engine": transcript.engine,
            "_text_model": transcript.model,
            "_text_fallback": textFallback.map { $0 as Any } ?? NSNull(),
        ]
        // Present only on successful Sortformer replies that asked for vectors: ok, partial, no_solo_speech
        // (no speaker had 1 s alone in the finalized frames), busy, encoder_unavailable, failed, timed_out or
        // diarization_failed. A speaker-only request whose diarization failed still gets the plain HTTP 500.
        if case .success(let status)? = sortformerVoiceStatus.get() {
            body["speaker_embeddings_status"] = status
        }
        if includeTokenTimings {
            let pieces = transcript.pieces
            if pieces.allSatisfy({ $0.start.isFinite && $0.end.isFinite && $0.start >= 0 && $0.end >= $0.start }) {
                body["_text_timed_pieces"] = pieces.map { piece in
                    ["text": piece.token, "start": Double(piece.start), "end": Double(piece.end)] as [String: Any]
                }
            } else {
                body["_text_timed_pieces"] = NSNull()
            }
        }
        UsageNote.current?.model = transcript.model
        let asr = (try? asrTiming.get()?.get()).map { " asr=\(seconds($0.seconds))s asr_behind=\($0.othersRunning)" } ?? " asr=- asr_behind=-"
        log("transcribe: ok req=\(requestID) prep=\(seconds(prepared.timeIntervalSince(reqStart)))s\(asr) chars=\(cleanText.count) segs=\(segments.count) elapsed=\(String(format: "%.2f", elapsed))s speakers=\(diarResult?.segments.count ?? 0) text=\(transcript.engine)")
        return jsonResponse(200, "OK", body)
    }
}

// MARK: - Connections (bounded reads)

struct RequestHeadTooLarge: Error {}

/// One accepted connection, read with limits.
///
/// Swifter's own connection loop (HttpServerIO) is not used. For every request it allocates the whole declared
/// Content-Length before it reads a byte of the body and before any route runs (HttpParser.readBody ->
/// Socket.read(length:)), and it reads header lines with no limit. One request head naming a huge length
/// stopped the process: "Fatal error: failed to allocate 9000000000000000000 bytes". Swifter's parser, router
/// and reply types are still used; the parser reads through this subclass, the one place both reads can be
/// bounded without changing Swifter.
final class BoundedSocket: Socket {
    let descriptor: Int32
    /// The Content-Length this request declared, when it is over `maxUploadBytes`. Its body is never read.
    private(set) var refusedContentLength: Int?
    private var headBytesRead = 0

    init(descriptor: Int32) {
        self.descriptor = descriptor
        super.init(socketFileDescriptor: descriptor)
    }

    /// Swifter reads the request line and the headers through here, a byte at a time.
    override func read() throws -> UInt8 {
        headBytesRead += 1
        guard headBytesRead <= maxRequestHeadBytes else { throw RequestHeadTooLarge() }
        return try super.read()
    }

    /// Swifter reads the body through here, asking for the declared Content-Length in one piece.
    override func read(length: Int) throws -> [UInt8] {
        guard length <= maxUploadBytes else {
            refusedContentLength = length
            return []
        }
        return try super.read(length: length)
    }
}

struct SocketBodyWriter: HttpResponseBodyWriter {
    let socket: Socket
    func write(_ file: String.File) throws { try socket.writeFile(file) }
    func write(_ data: [UInt8]) throws { try socket.writeUInt8(data) }
    func write(_ data: ArraySlice<UInt8>) throws { try socket.writeUInt8(data) }
    func write(_ data: NSData) throws { try socket.writeData(data) }
    func write(_ data: Data) throws { try socket.writeData(data) }
}

/// Send one reply; every connection carries one request and is then closed, as it was under Swifter (which
/// kept a connection open only for replies with a body of known length, and this server's are all `.raw`).
/// `requestUnread`: the request was refused without reading all of it. The client is then usually still
/// sending, and closing on it at once turns the refusal it should read into a connection reset. So the reply
/// is followed by a short wait that throws away what arrives: at most 10 s, or 1 s of silence.
func reply(_ response: HttpResponse, on socket: BoundedSocket, requestUnread: Bool) {
    var head = "HTTP/1.1 \(response.statusCode) \(response.reasonPhrase)\r\n"
    for (name, value) in response.headers().merging(["Connection": "close"], uniquingKeysWith: { _, close in close }) {
        head += "\(name): \(value)\r\n"
    }
    do {
        try socket.writeUTF8(head + "\r\n")
        if case .raw(_, _, _, let writeBody?) = response { try writeBody(SocketBodyWriter(socket: socket)) }
    } catch {
        log("could not send a \(response.statusCode) reply: \(error)")
        return
    }
    guard requestUnread else { return }
    shutdown(socket.descriptor, SHUT_WR)
    var patience = timeval(tv_sec: 1, tv_usec: 0)
    setsockopt(socket.descriptor, SOL_SOCKET, SO_RCVTIMEO, &patience, socklen_t(MemoryLayout<timeval>.size))
    let giveUp = Date().addingTimeInterval(10)
    var discarded = [UInt8](repeating: 0, count: 64 * 1024)
    while Date() < giveUp, Darwin.read(socket.descriptor, &discarded, discarded.count) > 0 {}
}

func serve(_ socket: BoundedSocket) {
    defer { socket.close() }
    let started = Date()
    let request: HttpRequest
    do {
        request = try HttpParser().readHttpRequest(socket)
    } catch is RequestHeadTooLarge {
        log("refused a request whose head is over \(maxRequestHeadBytes) bytes")
        reply(jsonResponse(431, "Request Header Fields Too Large",
                           ["error": "the request head is larger than this server accepts", "max_head_bytes": maxRequestHeadBytes]),
              on: socket, requestUnread: true)
        return
    } catch {
        return  // the client left, or what it sent is not HTTP: there is nobody to answer
    }
    if let declared = socket.refusedContentLength {
        log("refused an upload of \(declared) bytes, over the \(maxUploadBytes)-byte limit")
        let refusal = withCORS { _ in
            jsonResponse(413, "Content Too Large",
                         ["error": "the upload is larger than this server accepts", "max_upload_bytes": maxUploadBytes])
        }
        let response = refusal(request)
        reply(response, on: socket, requestUnread: true)
        usageLog.record(started: started, callerIP: try? socket.peername(), headers: request.headers,
                        method: request.method, path: request.path, status: response.statusCode, note: nil)
        return
    }
    let (params, handler) = server.dispatch(request)
    request.address = try? socket.peername()
    request.params = params
    // One per-caller usage line per request except the health probe (UsageLog.swift).
    let route = request.path.split(separator: "?", maxSplits: 1).first.map(String.init) ?? request.path
    guard route != "/health" else {
        reply(handler(request), on: socket, requestUnread: false)
        return
    }
    let note = UsageNote.begin()
    defer { UsageNote.end() }
    let response = handler(request)
    reply(response, on: socket, requestUnread: false)
    usageLog.record(started: started, callerIP: request.address, headers: request.headers,
                    method: request.method, path: request.path, status: response.statusCode, note: note)
}

/// Call `body` (bind or connect) with `address`:`port` as a socket address.
func withSocketAddress(_ address: in_addr, _ port: UInt16, _ body: (UnsafePointer<sockaddr>, socklen_t) -> Int32) -> Int32 {
    var ipv4 = sockaddr_in()
    ipv4.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    ipv4.sin_family = sa_family_t(AF_INET)
    ipv4.sin_port = port.bigEndian
    ipv4.sin_addr = address
    return withUnsafePointer(to: &ipv4) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { body($0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
    }
}

/// True when something accepts a TCP connection to `address`:`port` within a second.
func somethingAnswers(at address: in_addr, port: UInt16) -> Bool {
    let probe = Darwin.socket(AF_INET, SOCK_STREAM, 0)
    guard probe >= 0 else { return false }
    defer { close(probe) }
    _ = fcntl(probe, F_SETFL, fcntl(probe, F_GETFL) | O_NONBLOCK)
    if withSocketAddress(address, port, { connect(probe, $0, $1) }) == 0 { return true }
    guard errno == EINPROGRESS else { return false }
    var waiting = pollfd(fd: probe, events: Int16(POLLOUT), revents: 0)
    guard poll(&waiting, 1, 1000) == 1 else { return false }
    var failure: Int32 = 0
    var size = socklen_t(MemoryLayout<Int32>.size)
    return getsockopt(probe, SOL_SOCKET, SO_ERROR, &failure, &size) == 0 && failure == 0
}

/// Listen on the configured address and port, or stop: there is nothing useful to do without them.
func openListener() -> Int32 {
    // SO_REUSEADDR (below) has a second effect: 127.0.0.1:P can be bound while another process listens on
    // 0.0.0.0:P, and the other way round, with no "address in use". Loopback callers, which is what
    // Tailscale Serve is, then reach the copy bound to 127.0.0.1 instead of the service that was already
    // there. So ask first, before this process holds the port, whether anything answers on it.
    let loopback = in_addr(s_addr: INADDR_LOOPBACK.bigEndian)
    if somethingAnswers(at: bindSetting == nil ? loopback : bindAddress, port: port) {
        refuseToStart("FLUIDAUDIO_STT_PORT: another process already answers on port \(port) of this machine. "
            + "Stop it, or give this copy another port.")
    }
    let listener = Darwin.socket(AF_INET, SOCK_STREAM, 0)
    guard listener >= 0 else { refuseToStart("could not create the listening socket: \(String(cString: strerror(errno)))") }
    // Lets a restart take the port back while connections of the previous run are still closing.
    var reuse: Int32 = 1
    setsockopt(listener, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))
    guard withSocketAddress(bindAddress, port, { bind(listener, $0, $1) }) == 0 else {
        refuseToStart("failed to bind \(listenText): \(String(cString: strerror(errno)))")
    }
    guard listen(listener, SOMAXCONN) == 0 else { refuseToStart("failed to listen on \(listenText): \(String(cString: strerror(errno)))") }
    return listener
}

/// Accept for as long as the process lives. Each connection is served at user-initiated priority, which the
/// recognizer and diarizer tasks started for it inherit. Not `.background`, Swifter's default: macOS gives that
/// the least CPU, so on a busy machine requests stalled and /health stopped answering. Someone is waiting on
/// each of these replies, which is what `.userInitiated` means.
func acceptConnections(on listener: Int32) {
    Thread.current.qualityOfService = .userInitiated
    while true {
        let client = accept(listener, nil, nil)
        guard client >= 0 else {
            // Swifter stopped accepting for good on the first error. A connection that vanished is routine;
            // anything else (out of file descriptors) is said, and after a pause the loop goes on.
            if errno != EINTR && errno != ECONNABORTED {
                log("accept failed: \(String(cString: strerror(errno)))")
                usleep(100_000)
            }
            continue
        }
        Socket.setNoSigPipe(client)
        DispatchQueue.global(qos: .userInitiated).async { serve(BoundedSocket(descriptor: client)) }
    }
}

// MARK: - Startup

// Listen immediately so /health is reachable while models load.
let listener = openListener()
log("fluidaudio-stt listening on http://\(listenText)  (engine=\(engineName) model=\(modelName) cors_origins=\(corsOriginsSetting))")
log("limits: upload \(maxUploadBytes / (1024 * 1024)) MiB, audio \(maxAudioSeconds) s, conversion \(transcodeTimeoutSeconds) s; "
    + (ffmpegPath().map { "ffmpeg at \($0)" } ?? "NO ffmpeg found: WebM and anything else CoreAudio cannot open will be refused"))
log("live text for marked slices: \(liveTextClient?.url.absoluteString ?? "off")")
Thread.detachNewThread { acceptConnections(on: listener) }

// Step 1: Load diarizer models (downloads from HuggingFace on first run,
// uses local cache thereafter). Block main thread here so enforceOffline is
// set only AFTER the download attempt — a Task{} without this semaphore races
// with the enforceOffline assignment and always sees enforceOffline=true.
let diarSem = DispatchSemaphore(value: 0)
Task {
    let t0 = Date()
    do {
        let models = try await DiarizerModels.download()
        let diarizer = DiarizerService(models: models)
        diarizerHolder.service = diarizer
        Task {
            while true {
                try? await Task.sleep(for: .seconds(60))
                await diarizer.forgetIdleSessions()
            }
        }
        log("Diarizer ready in \(String(format: "%.2f", Date().timeIntervalSince(t0)))s (pyannote + wespeaker)")
    } catch {
        log("Diarizer not available: \(error) — transcription will work without speaker labels")
    }
    diarSem.signal()
}
diarSem.wait()

// Optional local-only model. Load independently so startup and caption requests can proceed.
if let path = environment["FLUIDAUDIO_STT_SORTFORMER_BUNDLE"], !path.isEmpty {
    Task {
        do {
            let sortformer = try SortformerLiveDiarizer(bundle: URL(fileURLWithPath: path, isDirectory: true))
            sortformerHolder.service = sortformer
            log("Sortformer 2.1 ready")
            // Its own WeSpeaker copy for `include_embeddings`; Sortformer works without it.
            Task {
                do {
                    sortformerVoiceHolder.service = SortformerVoiceEncoder(models: try await DiarizerModels.download())
                    log("Sortformer voice encoder ready (wespeaker)")
                } catch {
                    log("Sortformer voice encoder unavailable: \(error) — Sortformer replies carry no voice vectors")
                }
            }
            while true {
                try await Task.sleep(for: .seconds(60))
                await sortformer.forgetIdleSessions()
            }
        } catch {
            log("Sortformer unavailable: \(error.localizedDescription)")
        }
    }
}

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
