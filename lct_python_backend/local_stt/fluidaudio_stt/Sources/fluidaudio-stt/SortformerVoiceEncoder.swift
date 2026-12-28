import FluidAudio
import Foundation

/// WeSpeaker vectors for Sortformer speakers, from its own copy of the WeSpeaker models.
///
/// Its own actor and models, so a voice vector never waits behind Standard or Short-turn diarization of
/// a long recording (those hold `DiarizerService` for as long as they run). Vectors are returned to the
/// caller only: nothing here logs or keeps them.
actor SortformerVoiceEncoder {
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

    /// One vector per clip. Clips not started by `deadline` are skipped and reported as `expired` (a model
    /// call already running is not interrupted; each takes tens of milliseconds). A clip whose extraction
    /// fails, or whose vector has the wrong size or a non-finite value, counts as a failure.
    func embed(_ clips: [String: [Float]], deadline: Date) -> Outcome {
        var outcome = Outcome()
        for (speaker, clip) in clips.sorted(by: { $0.key < $1.key }) {
            guard Date() < deadline else {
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
