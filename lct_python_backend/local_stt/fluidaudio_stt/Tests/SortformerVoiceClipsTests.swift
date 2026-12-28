// Test intent
// - A speaker gets a clip only from their own solo ranges, in time order, never past the audio.
// - Less than the minimum of solo speech gives no clip; more is cut at the maximum.
// - Malformed ranges (out of bounds, empty) are skipped, not trusted.
@main
enum SortformerVoiceClipsTests {
    static func main() {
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
        print("Passed ordering, minimum, maximum, bounds and empty-range checks")
    }
}
