import FluidAudio
import Foundation

/// WeSpeaker vectors for Sortformer speakers, from its own copy of the WeSpeaker models.
///
/// Its own actor and models, so a voice vector never waits behind Standard or Short-turn diarization of
/// a long recording (those hold `DiarizerService` for as long as they run). Vectors are returned to the
/// caller only: nothing here logs or keeps them.
actor SortformerVoiceEncoder {
    /// Requests admitted at once (running or queued). A request past this gets `busy` at once and keeps
    /// no audio, so a stalled extraction cannot build an unbounded queue of clips behind it.
    static let admissionLimit = 2
    private static let admission = NSLock()
    nonisolated(unsafe) private static var admitted = 0

    /// Take an admission slot before awaiting `embed`; give it back with `release()` when done.
    nonisolated static func admit() -> Bool {
        admission.lock(); defer { admission.unlock() }
        guard admitted < admissionLimit else { return false }
        admitted += 1
        return true
    }

    nonisolated static func release() {
        admission.lock(); defer { admission.unlock() }
        precondition(admitted > 0, "Sortformer voice admission released without being taken")
        admitted -= 1
    }

    struct Outcome {
        var vectors: [String: [Float]] = [:]
        var failures = 0
        var expired = false
    }

    private let manager: DiarizerManager

    init(models: DiarizerModels) {
        let manager = DiarizerManager()
        manager.initialize(models: models)
        self.manager = manager
    }

    /// One vector per clip. Clips not started by `deadline` are skipped and reported as `expired`. A model
    /// call already running is not interrupted (each took tens of milliseconds on the M5); with two
    /// requests admitted at most, queued work is bounded, but a call that stalls is not: it holds its
    /// request (and that request's audio) until it returns. A clip whose extraction
    /// fails, or whose vector has the wrong size or a non-finite value, counts as a failure.
    func embed(_ clips: [String: [Float]], deadline: ContinuousClock.Instant) -> Outcome {
        var outcome = Outcome()
        for (speaker, clip) in clips.sorted(by: { $0.key < $1.key }) {
            guard ContinuousClock.now < deadline else {
                outcome.expired = true
                break
            }
            guard let vector = try? manager.extractSpeakerEmbedding(from: clip),
                  vector.count == SpeakerManager.embeddingSize, vector.allSatisfy(\.isFinite) else {
                outcome.failures += 1
                continue
            }
            outcome.vectors[speaker] = vector
        }
        return outcome
    }
}
