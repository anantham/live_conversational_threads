/// Sample ranges where exactly one speaker is active, from Sortformer frame predictions.
///
/// `predictions` holds `speakerCount` probabilities per stored frame, starting at frame `firstStoredFrame`.
/// Frames `frameStart..<frameEnd` are the upload's own frames; frame `frameStart` is sample 0 of the
/// upload, and each frame covers `samplesPerFrame` samples, cut at `samples`. A frame counts for a speaker
/// when that speaker's probability is at least 0.5 and every other speaker's is below it (overlap is left
/// out). Adjacent frames are merged. Frames outside the stored predictions are ignored.
func soloSpeakerRanges(
    predictions: [Float], firstStoredFrame: Int, frameStart: Int, frameEnd: Int,
    samples: Int, speakerCount: Int, samplesPerFrame: Int
) -> [String: [Range<Int>]] {
    guard speakerCount > 0, samplesPerFrame > 0 else { return [:] }
    let storedEnd = firstStoredFrame + predictions.count / speakerCount
    let lower = max(frameStart, firstStoredFrame)
    let upper = min(frameEnd, storedEnd)
    guard lower < upper else { return [:] }
    var ranges: [String: [Range<Int>]] = [:]
    for frame in lower..<upper {
        let base = (frame - firstStoredFrame) * speakerCount
        let frameScores = predictions[base..<(base + speakerCount)]
        guard frameScores.allSatisfy(\.isFinite) else { continue }  // an unknown score is not "below 0.5"
        let active = (0..<speakerCount).filter { predictions[base + $0] >= 0.5 }
        guard active.count == 1 else { continue }
        let start = (frame - frameStart) * samplesPerFrame
        guard start < samples else { break }
        let range = start..<min(samples, start + samplesPerFrame)
        let speaker = String(active[0])
        if let last = ranges[speaker]?.last, last.upperBound == range.lowerBound {
            ranges[speaker]![ranges[speaker]!.count - 1] = last.lowerBound..<range.upperBound
        } else {
            ranges[speaker, default: []].append(range)
        }
    }
    return ranges
}

/// Audio for one voice vector per Sortformer speaker, from the upload's own samples.
///
/// `ranges` are the sample ranges where that speaker alone is active (see `soloSpeakerRanges`).
/// A speaker with less than `minimumSamples` of solo speech gets no clip; longer speech is cut at
/// `maximumSamples` (WeSpeaker reads one 10 s window). Ranges are clamped to the audio, and empty or
/// out-of-bounds ranges are skipped, never trusted.
func sortformerVoiceClips(
    audio: [Float], ranges: [String: [Range<Int>]], minimumSamples: Int, maximumSamples: Int
) -> [String: [Float]] {
    var clips: [String: [Float]] = [:]
    for (speaker, spans) in ranges {
        var clip: [Float] = []
        for span in spans.sorted(by: { $0.lowerBound < $1.lowerBound }) {
            let room = maximumSamples - clip.count
            guard room > 0 else { break }
            let lower = max(0, span.lowerBound)
            let upper = min(audio.count, span.upperBound)
            guard lower < upper else { continue }
            clip.append(contentsOf: audio[lower..<min(upper, lower + min(room, upper - lower))])
        }
        if clip.count >= minimumSamples { clips[speaker] = clip }
    }
    return clips
}
