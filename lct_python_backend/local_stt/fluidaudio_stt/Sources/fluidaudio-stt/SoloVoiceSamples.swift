import Foundation
import FluidAudio

/// One batch contains disjoint pieces of one local speaker in one upload.
/// The ECAPA route carries raw PCM only to the loopback encoder.
struct SoloVoiceInput {
    let ranges: [[Range<Int>]]
    let frames: Int
    let pcm: Data?
    let vectors: [[Float]]?

    func qualify(_ encoded: [[Float]]?, dimensions: Int, minimum: Float = 0.70) -> SoloVoiceSample? {
        guard let encoded, encoded.count == ranges.count, (2...4).contains(encoded.count),
              encoded.allSatisfy({ $0.count == dimensions }) else { return nil }
        let units = encoded.compactMap(normalVoiceVector)
        guard units.count == encoded.count else { return nil }
        var pairs = [[Float]](repeating: [Float](repeating: 1, count: units.count), count: units.count)
        for i in units.indices {
            for j in 0..<i {
                pairs[i][j] = min(1, zip(units[i], units[j]).reduce(Float(0)) { $0 + $1.0 * $1.1 })
            }
        }
        // With at most four independent windows there are only 15 subsets.
        // Never let two voices tied 2:2 produce an identity.
        var best: [Int] = []
        var cohesion: Float = -1
        for mask in 1..<(1 << units.count) {
            let selected = units.indices.filter { mask & (1 << $0) != 0 }
            guard selected.count * 2 > units.count, selected.count >= best.count else { continue }
            var weakest: Float = 1
            for i in selected {
                for j in selected where j < i { weakest = min(weakest, pairs[i][j]) }
            }
            guard weakest >= minimum, selected.count > best.count || weakest > cohesion else { continue }
            best = selected
            cohesion = weakest
        }
        guard best.count >= 2 else { return nil }
        let sum = (0..<dimensions).map { column in best.reduce(Float(0)) { $0 + units[$1][column] } }
        guard let vector = normalVoiceVector(sum) else { return nil }
        return SoloVoiceSample(embedding: vector, cohesion: cohesion,
                               spans: best.flatMap { ranges[$0] })
    }
}

struct SoloVoiceSample {
    let embedding: [Float]
    let cohesion: Float
    let spans: [Range<Int>]
    var soloSeconds: Double { Double(spans.reduce(0) { $0 + $1.count }) / 16_000 }
    var response: [String: Any] {
        ["embedding": embedding.map(Double.init), "solo_seconds": soloSeconds, "cohesion": Double(cohesion),
         "source_frames": spans.map { [$0.lowerBound, $0.upperBound] }]
    }
}

/// Preserve whole 2.5 s windows for short turns. Longer evidence supports
/// independent 5 s encodings. Both paths count only actual solo frames.
func soloVoiceSamples(
    audio: [Float], segments: [TimedSpeakerSegment], includePCM: Bool,
    extract: (ArraySlice<Float>) throws -> [Float]
) -> [String: SoloVoiceInput] {
    let sampleRate = 16_000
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

    var result: [String: SoloVoiceInput] = [:]
    let speakers = intervals.keys.sorted { intervals[$0]![0].lowerBound < intervals[$1]![0].lowerBound }
    for speaker in speakers.prefix(12) {
        let solo = intervals[speaker] ?? []
        let total = solo.reduce(0) { $0 + $1.count }
        guard total >= 80_000 else { continue }
        let frames = total >= 160_000 ? 80_000 : 40_000
        let count = min(4, total / frames)
        // Spread the selected windows over the speaker's solo timeline. Translate
        // back to original frames without manufacturing silence or repetition.
        let starts = (0..<count).map { $0 * (total - frames) / (count - 1) }
        let ranges = starts.map { start -> [Range<Int>] in
            var offset = 0
            var pieces: [Range<Int>] = []
            for span in solo {
                let low = max(0, start - offset)
                let high = min(span.count, start + frames - offset)
                if low < high { pieces.append((span.lowerBound + low)..<(span.lowerBound + high)) }
                offset += span.count
                if offset >= start + frames { break }
            }
            return pieces
        }
        if includePCM {
            guard let data = pcm16(audio: audio, spans: ranges.flatMap({ $0 })) else { continue }
            result[speaker] = SoloVoiceInput(ranges: ranges, frames: frames, pcm: data, vectors: nil)
        } else {
            let vectors = ranges.compactMap { pieces -> [Float]? in
                let block = pieces.flatMap { audio[$0] }
                guard block.count == frames, block.allSatisfy(\.isFinite) else { return nil }
                return try? extract(block[...])
            }
            guard vectors.count == count else { continue }
            result[speaker] = SoloVoiceInput(ranges: ranges, frames: frames, pcm: nil, vectors: vectors)
        }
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
