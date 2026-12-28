// Test intent
// - Solo ranges come only from frames where exactly one speaker is at or above 0.5, in this upload's own
//   frames, mapped to exact sample indices, merged when adjacent, cut at the upload's length.
// - Overlap, silence, frames before the upload or outside the stored predictions give no range.
// - A speaker gets a clip only from their own ranges, in time order, never past the audio.
// - Less than the minimum of solo speech gives no clip; more is cut at the maximum.
// - Malformed ranges (out of bounds, empty, near Int.max) are skipped, not trusted, and never trap.
@main
enum SortformerVoiceClipsTests {
    static func main() {
        // Two speakers, 4 samples per frame. Stored predictions start at frame 10; the upload starts at frame 12.
        let p: [[Float]] = [
            [0.9, 0.0],  // frame 10: before the upload
            [0.9, 0.0],  // 11: before the upload
            [0.9, 0.1],  // 12: speaker 0 alone -> samples 0..<4
            [0.5, 0.4],  // 13: speaker 0 alone (0.5 counts) -> 4..<8, merged
            [0.8, 0.7],  // 14: overlap -> none
            [0.1, 0.2],  // 15: silence -> none
            [0.0, 0.6],  // 16: speaker 1 -> 16..<20
            [0.6, 0.0],  // 17: speaker 0 -> 20..<24, a second range
            [0.0, 0.9],  // 18: speaker 1 -> 24..<26 (upload is 26 samples)
        ]
        let ranges = soloSpeakerRanges(predictions: p.flatMap { $0 }, firstStoredFrame: 10, frameStart: 12,
                                       frameEnd: 20, samples: 26, speakerCount: 2, samplesPerFrame: 4)
        precondition(ranges == ["0": [0..<8, 20..<24], "1": [16..<20, 24..<26]], "\(ranges)")
        // The upload's first frames are no longer stored: only the stored ones count.
        // frameEnd limits: only frames 12 and 13 belong to this upload.
        precondition(soloSpeakerRanges(predictions: p.flatMap { $0 }, firstStoredFrame: 10, frameStart: 12,
                                       frameEnd: 14, samples: 26, speakerCount: 2, samplesPerFrame: 4) == ["0": [0..<8]])
        // A frame with a non-finite score is skipped, even when one speaker is clearly active.
        var bad = p; bad[2] = [0.9, .nan]
        precondition(soloSpeakerRanges(predictions: bad.flatMap { $0 }, firstStoredFrame: 10, frameStart: 12,
                                       frameEnd: 14, samples: 26, speakerCount: 2, samplesPerFrame: 4) == ["0": [4..<8]])
        precondition(soloSpeakerRanges(predictions: [1], firstStoredFrame: 0, frameStart: 0, frameEnd: 1,
                                       samples: 4, speakerCount: 0, samplesPerFrame: 4).isEmpty)
        let late = soloSpeakerRanges(predictions: Array(p.flatMap { $0 }.dropFirst(6)), firstStoredFrame: 13,
                                     frameStart: 12, frameEnd: 20, samples: 26, speakerCount: 2, samplesPerFrame: 4)
        precondition(late == ["0": [4..<8, 20..<24], "1": [16..<20, 24..<26]], "\(late)")
        precondition(soloSpeakerRanges(predictions: p.flatMap { $0 }, firstStoredFrame: 10, frameStart: 30,
                                       frameEnd: 40, samples: 26, speakerCount: 2, samplesPerFrame: 4).isEmpty)

        let audio = (0..<1000).map(Float.init)
        let clips = sortformerVoiceClips(
            audio: audio,
            ranges: ["0": [300..<400, 0..<100], "1": [500..<520], "2": [900..<1200, 2000..<2100, 50..<50]],
            minimumSamples: 50, maximumSamples: 150)
        precondition(Set(clips.keys) == ["0", "2"], "short speech must give no clip")
        precondition(clips["0"]! == Array(audio[0..<100]) + Array(audio[300..<350]), "ordered, capped at the maximum")
        precondition(clips["2"]! == Array(audio[900..<1000]), "clipped to the audio")
        precondition(sortformerVoiceClips(audio: audio, ranges: [:], minimumSamples: 1, maximumSamples: 10).isEmpty)
        precondition(sortformerVoiceClips(audio: audio, ranges: ["0": [-50..<10]], minimumSamples: 10,
                                          maximumSamples: 100)["0"]! == Array(audio[0..<10]))
        precondition(sortformerVoiceClips(audio: audio, ranges: ["0": [(Int.max - 1)..<Int.max, 0..<20]],
                                          minimumSamples: 1, maximumSamples: Int.max)["0"]! == Array(audio[0..<20]))
        print("Passed solo-range mapping, overlap, storage window, ordering, minimum, maximum and bounds checks")
    }
}
