// Test intent
// - Each encoder qualifies its own vectors. Missing values or an unavailable model fail closed.
// - A coherent majority may drop an outlier. Two incompatible pairs never produce a profile.
// - Fragment assembly excludes overlap and never duplicates speech to meet the duration floor.
import Foundation
import FluidAudio

@main
enum QualificationTests {
    static func main() {
        let audio = [Float](repeating: 0.2, count: 24 * 16000)
        func span(_ start: Float, _ end: Float, _ speaker: String = "a") -> TimedSpeakerSegment {
            TimedSpeakerSegment(speakerId: speaker, embedding: [], startTimeSeconds: start,
                                endTimeSeconds: end, qualityScore: 1)
        }
        let split = [span(0, 2), span(3, 5), span(6, 8), span(7, 8, "b")]
        let ecapa = soloVoiceSamples(audio: audio, segments: split, includePCM: true) { _ in
            fatalError("ECAPA must not call WeSpeaker")
        }
        let candidate = ecapa["a"]!
        precondition(ecapa.count == 1 && candidate.pcm?.count == 160_000)
        let x = [Float(1)] + [Float](repeating: 0, count: 191)
        let y = Array(x.reversed())
        let accepted = candidate.qualify([x,x], dimensions: 192)!
        precondition(accepted.soloSeconds == 5 && accepted.cohesion == 1)
        precondition(accepted.spans.flatMap { Array($0) } ==
            Array(0..<32000) + Array(48000..<80000) + Array(96000..<112000))
        precondition(candidate.qualify(nil, dimensions: 192) == nil)
        precondition(candidate.qualify([x,x], dimensions: 256) == nil)
        precondition(candidate.qualify([x,y], dimensions: 192) == nil)
        precondition(candidate.qualify([x,x.map { _ in Float.nan }], dimensions: 192) == nil)
        let weak: [Float] = [0.6,0.8] + Array(repeating: 0, count: 190)
        precondition(candidate.qualify([x,weak], dimensions: 192) == nil)
        precondition(candidate.qualify([x,weak], dimensions: 192, minimum: 0.50) != nil)
        let short = soloVoiceSamples(audio: audio, segments: [span(0,4.99)], includePCM: true) { _ in [] }
        precondition(short.isEmpty)
        let group = soloVoiceSamples(audio: audio, segments: [span(0,20)], includePCM: true) { _ in [] }["a"]!
        let result = group.qualify([x,y,x,x], dimensions: 192)!
        precondition(result.embedding == x && result.soloSeconds == 15)
        precondition(result.spans == [0..<80000,160000..<240000,240000..<320000])
        precondition(group.qualify([x,x,y,y], dimensions: 192) == nil)
        let we = soloVoiceSamples(audio: audio, segments: split, includePCM: false) { frames in
            precondition(frames.count == 40_000)
            return Array(repeating: Float(1), count: 256)
        }["a"]!
        precondition(we.pcm == nil && we.qualify(we.vectors, dimensions: 256)?.spans == accepted.spans)
        print("Passed independent encoding, strict majority, tie, malformed, overlap, fragment and duration checks")
    }
}
