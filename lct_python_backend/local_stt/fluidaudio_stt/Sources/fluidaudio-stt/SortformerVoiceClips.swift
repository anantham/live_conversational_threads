/// Audio for one voice vector per Sortformer speaker, from the upload's own samples.
///
/// `ranges` are the sample ranges where that speaker alone is active (see
/// `SortformerLiveDiarizer.Response.soloSpeech`). A speaker with less than `minimumSamples`
/// of solo speech gets no clip; longer speech is cut at `maximumSamples` (WeSpeaker reads one
/// 10 s window). Out-of-bounds or empty ranges are skipped, never trusted.
func sortformerVoiceClips(
    audio: [Float], ranges: [String: [Range<Int>]], minimumSamples: Int, maximumSamples: Int
) -> [String: [Float]] {
    var clips: [String: [Float]] = [:]
    for (speaker, spans) in ranges {
        var clip: [Float] = []
        for span in spans.sorted(by: { $0.lowerBound < $1.lowerBound }) where clip.count < maximumSamples {
            let lower = max(0, span.lowerBound)
            let upper = min(audio.count, span.upperBound, lower + maximumSamples - clip.count)
            guard lower < upper else { continue }
            clip.append(contentsOf: audio[lower..<upper])
        }
        if clip.count >= minimumSamples { clips[speaker] = clip }
    }
    return clips
}
