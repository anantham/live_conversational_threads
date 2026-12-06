import Foundation
import FluidAudio

struct SoloVoiceSample {
    let embedding: [Float]
    let soloSeconds: Double
    let cohesion: Float
    let pcm: Data?

    func response(using vector: [Float]) -> [String: Any] {
        ["embedding": vector.map(Double.init), "solo_seconds": soloSeconds, "cohesion": Double(cohesion)]
    }
}

/// Independent 2.5 s extracts from recognized, non-overlapping speech.
/// Use only a small representative set per speaker, even on long imports.
func soloVoiceSamples(
    audio: [Float],
    segments: [TimedSpeakerSegment],
    includePCM: Bool,
    extract: (ArraySlice<Float>) throws -> [Float]
) -> [String: SoloVoiceSample] {
    let sampleRate = 16_000
    let window = 40_000
    let cohortFloor: Float = 0.7
    var events: [(offset: Int, speaker: String, delta: Int)] = []
    func sampleOffset(_ seconds: Float) -> Int {
        Int(min(Double(audio.count), max(0, Double(seconds) * Double(sampleRate))))
    }
    for segment in segments where segment.startTimeSeconds.isFinite && segment.endTimeSeconds.isFinite {
        let start = sampleOffset(segment.startTimeSeconds)
        let end = sampleOffset(segment.endTimeSeconds)
        if start >= end { continue }
        events.append((start, segment.speakerId, 1))
        events.append((end, segment.speakerId, -1))
    }
    events.sort { $0.offset < $1.offset }
    var active: [String: Int] = [:]
    var intervals: [String: [Range<Int>]] = [:]
    var previous = 0
    for event in events {
        if previous < event.offset, active.count == 1, let speaker = active.keys.first {
            if let last = intervals[speaker]?.last, last.upperBound == previous {
                intervals[speaker]?.removeLast()
                intervals[speaker]?.append(last.lowerBound..<event.offset)
            } else {
                intervals[speaker, default: []].append(previous..<event.offset)
            }
        }
        active[event.speaker, default: 0] += event.delta
        if active[event.speaker] == 0 { active.removeValue(forKey: event.speaker) }
        previous = event.offset
    }

    var result: [String: SoloVoiceSample] = [:]
    let orderedSpeakers = intervals.keys.sorted {
        intervals[$0]![0].lowerBound < intervals[$1]![0].lowerBound
    }
    for speaker in orderedSpeakers.prefix(12) {
        let windows = (intervals[speaker] ?? []).flatMap { interval in
            stride(from: interval.lowerBound, through: interval.upperBound - window, by: window)
                .map { $0..<($0 + window) }
        }
        guard windows.count >= 2 else { continue }
        let count = min(4, windows.count)
        let selected = (0..<count).map { windows[$0 * (windows.count - 1) / (count - 1)] }
        let vectors = selected.compactMap { span -> [Float]? in
            guard let embedding = try? extract(audio[span]), embedding.count == SpeakerManager.embeddingSize else { return nil }
            return normalVoiceVector(embedding)
        }
        guard vectors.count == count else { continue }
        var cohesion: Float = 1
        for i in vectors.indices {
            for j in 0..<i {
                cohesion = min(cohesion, zip(vectors[i], vectors[j]).reduce(0) { $0 + $1.0 * $1.1 })
            }
        }
        guard cohesion >= cohortFloor else { continue }
        let sum = (0..<SpeakerManager.embeddingSize).map { column in
            vectors.reduce(Float(0)) { $0 + $1[column] }
        }
        guard let embedding = normalVoiceVector(sum) else { continue }
        let pcm = includePCM ? pcm16(audio: audio, spans: selected) : nil
        if includePCM && pcm == nil { continue }
        result[speaker] = SoloVoiceSample(
            embedding: embedding, soloSeconds: Double(count * window) / Double(sampleRate), cohesion: cohesion, pcm: pcm
        )
    }
    return result
}

private func normalVoiceVector(_ values: [Float]) -> [Float]? {
    let norm = sqrt(values.reduce(0) { $0 + $1 * $1 })
    guard norm.isFinite, norm > 1e-12 else { return nil }
    return values.map { $0 / norm }
}

private func pcm16(audio: [Float], spans: [Range<Int>]) -> Data? {
    var frames: [Int16] = []
    frames.reserveCapacity(spans.reduce(0) { $0 + $1.count })
    for span in spans {
        for sample in audio[span] {
            guard sample.isFinite else { return nil }
            let bounded = min(Float(Int16.max), max(Float(Int16.min), sample * 32768))
            frames.append(Int16(bounded.rounded()).littleEndian)
        }
    }
    return frames.withUnsafeBytes { Data($0) }
}
