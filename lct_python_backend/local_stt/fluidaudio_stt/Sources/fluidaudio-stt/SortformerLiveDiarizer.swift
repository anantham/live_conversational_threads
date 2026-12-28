import CoreML
import CryptoKit
import FluidAudio
import Foundation

/// One model, separate ordered streams, and only timestamped, finalized speaker activity.
actor SortformerLiveDiarizer {
    static let modelID = "sortformer-v2.1-fast-coreml"
    static let sampleRate = 16_000
    static let sliceSamples = 6 * sampleRate
    private static let samplesPerFrame = 1_280
    private static let speakerCount = 4
    private static let historySlices = 3

    struct Request {
        let session: String
        let index: Int
        let final: Bool
        let enrollment: [Data]
        /// Return `soloSpeech` for this upload's own audio (asked by `include_embeddings`).
        var findSoloSpeech = false
    }

    struct Span {
        let speaker: String
        let start: Double
        let end: Double

        var json: [String: Any] { ["speaker": speaker, "start": start, "end": end] }
    }

    struct CompletedSlice {
        let index: Int
        let samples: Int
        let intervals: [Span]

        var json: [String: Any] {
            ["index": index, "duration": Double(samples) / Double(sampleRate), "intervals": intervals.map(\.json)]
        }
    }

    struct Response {
        let epoch: String
        let completed: [CompletedSlice]
        let enrolledSlots: [String: Int]
        /// Per speaker label, the sample ranges of this upload where that speaker alone is active.
        /// Only finalized frames count, so the last second or so of a non-final slice is left out.
        /// Empty unless the request set `findSoloSpeech`.
        let soloSpeech: [String: [Range<Int>]]
    }

    private struct Stream {
        let firstIndex: Int
        let epoch = UUID().uuidString
        let diarizer: SortformerDiarizer
        var lastIndex: Int
        var latestDigest: SHA256.Digest?
        var lastUsed = ContinuousClock.now
        var finalized = false
        var enrolledSlots: [String: Int] = [:]
        var enrollmentDigest: SHA256.Digest?
    }

    private let models: SortformerModels
    private var streams: [String: Stream] = [:]
    private let sessionLimit = 16
    private let idleLimit: Duration = .seconds(300)

    init(bundle: URL) throws {
        let config = MLModelConfiguration()
        config.computeUnits = .all
        let model = try MLModel(contentsOf: bundle, configuration: config)
        let variant = SortformerConfig.fastV2_1
        let inputs = model.modelDescription.inputDescriptionsByName
        let outputs = model.modelDescription.outputDescriptionsByName
        guard inputs["chunk"]?.multiArrayConstraint?.shape.map(\.intValue)
                    == [1, variant.chunkMelFrames, variant.melFeatures],
              inputs["fifo"]?.multiArrayConstraint?.shape.map(\.intValue)
                    == [1, variant.fifoLen, variant.preEncoderDims],
              inputs["spkcache"]?.multiArrayConstraint?.shape.map(\.intValue)
                    == [1, variant.spkcacheLen, variant.preEncoderDims],
              outputs["speaker_preds_out"]?.multiArrayConstraint?.shape.last?.intValue == Self.speakerCount else {
            throw Failure.incompatibleModel
        }
        models = try SortformerModels(config: variant, main: model)
    }

    /// The optional roster contains bounded 16 kHz mono PCM16 from the local TalkMap app.
    static func parseEnrollment(_ body: [UInt8]) -> [Data]? {
        let minBytes = 5 * sampleRate * 2
        let maxBytes = 15 * sampleRate * 2
        guard body.count <= 4 * ((maxBytes + 2) / 3 * 4 + 3) + 2,
              let clips = try? JSONDecoder().decode([Data].self, from: Data(body)),
              (1...speakerCount).contains(clips.count), Set(clips).count == clips.count,
              clips.allSatisfy({ (minBytes...maxBytes).contains($0.count) && $0.count.isMultiple(of: 2) })
        else { return nil }
        return clips
    }

    func forgetIdleSessions() {
        let now = ContinuousClock.now
        streams = streams.filter { $0.value.lastUsed.duration(to: now) < idleLimit }
    }

    func diarize(samples: [Float], request: Request) throws -> Response {
        guard (1...Self.sliceSamples).contains(samples.count),
              samples.count == Self.sliceSamples || request.final else { throw Failure.invalidSize }
        forgetIdleSessions()
        let prior = streams[request.session]
        guard prior != nil || streams.count < sessionLimit else { throw Failure.noTracker }

        var hash = SHA256()
        samples.withUnsafeBytes { hash.update(bufferPointer: $0) }
        let digest = hash.finalize()
        if let prior {
            guard request.index >= prior.lastIndex,
                  request.index != prior.lastIndex || digest == prior.latestDigest,
                  !prior.finalized || (request.index == prior.lastIndex && request.final) else {
                throw Failure.outOfOrder
            }
        }
        let enrollmentDigest = request.enrollment.isEmpty ? nil : SHA256.hash(
            data: try JSONEncoder().encode(request.enrollment)
        )
        if let prior, let enrollmentDigest, enrollmentDigest != prior.enrollmentDigest {
            throw Failure.outOfOrder
        }
        let continuing = prior.flatMap { request.index <= $0.lastIndex + 1 ? $0 : nil }
        var stream = continuing ?? makeStream(startingAt: request.index, enrolling: enrollmentDigest != nil)
        do {
            if continuing == nil, let enrollmentDigest {
                for (index, clip) in request.enrollment.enumerated() {
                    let samples = clip.withUnsafeBytes { bytes in
                        stride(from: 0, to: bytes.count, by: 2).map {
                            let word = bytes.loadUnaligned(fromByteOffset: $0, as: Int16.self)
                            return Float(Int16(littleEndian: word)) / 32768
                        }
                    }
                    if let slot = try? stream.diarizer.enrollSpeaker(
                        withAudio: samples, named: String(index), overwritingAssignedSpeakerName: false
                    ) {
                        stream.enrolledSlots[String(slot.index)] = index
                    }
                }
                guard stream.diarizer.numFramesProcessed == 0 else { throw Failure.enrollmentTimeline }
                if stream.enrolledSlots.isEmpty {
                    stream = makeStream(startingAt: request.index, enrolling: false)
                }
                stream.enrollmentDigest = enrollmentDigest
            }
            if request.index > stream.lastIndex {
                stream.diarizer.addAudio(samples)
                while try stream.diarizer.process() != nil {}
                stream.lastIndex = request.index
                stream.latestDigest = digest
            }
            if request.final && !stream.finalized {
                try stream.diarizer.finalizeSession()
                stream.finalized = true
            }
            stream.lastUsed = .now
            streams[request.session] = stream
            return Response(epoch: stream.epoch, completed: completedSlices(in: stream, lastSamples: samples.count),
                            enrolledSlots: stream.enrolledSlots,
                            soloSpeech: request.findSoloSpeech ? soloSpeech(in: stream, samples: samples.count) : [:])
        } catch {
            streams.removeValue(forKey: request.session)
            throw error
        }
    }

    private func makeStream(startingAt index: Int, enrolling: Bool) -> Stream {
        var timeline = DiarizerTimelineConfig.sortformerDefault
        timeline.maxStoredFrames = 320
        // FluidAudio's enrollment finds the slot by inspecting its stored segments.
        timeline.storeSegments = enrolling
        let diarizer = SortformerDiarizer(config: .fastV2_1, timelineConfig: timeline)
        diarizer.initialize(models: models)
        return Stream(firstIndex: index, diarizer: diarizer, lastIndex: index - 1)
    }

    private func completedSlices(in stream: Stream, lastSamples: Int) -> [CompletedSlice] {
        let timeline = stream.diarizer.timeline
        let frames = timeline.numFinalizedFrames
        let predictions = timeline.finalizedPredictions
        let firstStoredFrame = frames - predictions.count / Self.speakerCount
        let framesPerSlice = Self.sliceSamples / Self.samplesPerFrame
        let firstSlice = max(stream.firstIndex, stream.lastIndex - Self.historySlices + 1)
        return (firstSlice...stream.lastIndex).compactMap { index in
            let samples = index == stream.lastIndex ? lastSamples : Self.sliceSamples
            let frameStart = (index - stream.firstIndex) * framesPerSlice
            let frameEnd = frameStart + (samples + Self.samplesPerFrame - 1) / Self.samplesPerFrame
            guard frameStart >= firstStoredFrame, frameEnd <= frames || stream.finalized else { return nil }
            let range = frameStart..<max(frameStart, min(frameEnd, frames))
            return CompletedSlice(index: index, samples: samples, intervals: intervals(
                predictions: predictions, range: range, firstStoredFrame: firstStoredFrame, samples: samples
            ))
        }
    }

    /// The frames of the latest slice (the audio of this request) where exactly one speaker is active,
    /// as sample ranges into that audio, merged where adjacent. Overlap is left out so a vector built
    /// from these ranges holds one voice.
    private func soloSpeech(in stream: Stream, samples: Int) -> [String: [Range<Int>]] {
        let timeline = stream.diarizer.timeline
        let frames = timeline.numFinalizedFrames
        let predictions = timeline.finalizedPredictions
        let firstStoredFrame = frames - predictions.count / Self.speakerCount
        let framesPerSlice = Self.sliceSamples / Self.samplesPerFrame
        let frameStart = (stream.lastIndex - stream.firstIndex) * framesPerSlice
        let frameEnd = min(frames, frameStart + (samples + Self.samplesPerFrame - 1) / Self.samplesPerFrame)
        guard frameStart >= firstStoredFrame, frameStart < frameEnd else { return [:] }
        var ranges: [String: [Range<Int>]] = [:]
        for frame in frameStart..<frameEnd {
            let base = (frame - firstStoredFrame) * Self.speakerCount
            let active = (0..<Self.speakerCount).filter { predictions[base + $0] >= 0.5 }
            guard active.count == 1 else { continue }
            let lower = (frame - frameStart) * Self.samplesPerFrame
            let range = lower..<min(samples, lower + Self.samplesPerFrame)
            guard !range.isEmpty else { continue }
            let speaker = String(active[0])
            if let last = ranges[speaker]?.last, last.upperBound == range.lowerBound {
                ranges[speaker]![ranges[speaker]!.count - 1] = last.lowerBound..<range.upperBound
            } else {
                ranges[speaker, default: []].append(range)
            }
        }
        return ranges
    }

    private func intervals(predictions: [Float], range: Range<Int>, firstStoredFrame: Int, samples: Int) -> [Span] {
        let frameSeconds = Double(Self.samplesPerFrame) / Double(Self.sampleRate)
        let duration = Double(samples) / Double(Self.sampleRate)
        return (0..<Self.speakerCount).flatMap { speaker -> [Span] in
            var intervals: [Span] = []
            var onset: Int?
            for frame in range.lowerBound...range.upperBound {
                let active = frame < range.upperBound
                    && predictions[(frame - firstStoredFrame) * Self.speakerCount + speaker] >= 0.5
                if active {
                    onset = onset ?? frame
                } else if let start = onset {
                    intervals.append(Span(speaker: String(speaker),
                                          start: Double(start - range.lowerBound) * frameSeconds,
                                          end: min(duration, Double(frame - range.lowerBound) * frameSeconds)))
                    onset = nil
                }
            }
            return intervals
        }
    }

    private enum Failure: LocalizedError {
        case invalidSize, outOfOrder, noTracker, incompatibleModel, enrollmentTimeline

        var errorDescription: String? {
            switch self {
            case .invalidSize: "Sortformer needs six seconds per slice except at the end."
            case .outOfOrder: "Sortformer received a stale or incompatible slice."
            case .enrollmentTimeline: "Enrollment could not reset the Sortformer audio clock."
            case .noTracker: "All Sortformer trackers are in use."
            case .incompatibleModel: "The configured bundle lacks the fast Sortformer 2.1 input and output shapes."
            }
        }
    }
}
