import Foundation

// Per-caller usage records for the M5's shared speech services (TemporalCoordination ADR-105
// follow-up; same line format as ../usage_log.py for mlx-stt). Every request except GET /health
// gets ONE JSON line in ~/Library/Logs/m5-usage/fluidaudio-stt.jsonl: UTC time, caller IP, the
// caller's X-Client header (or "unknown"), route, model, status, duration and audio length.
//
// Never recorded: request or response bodies, upload names, transcripts, query strings, or any
// header other than X-Client / X-Request-ID (both sanitized) and, for loopback peers only,
// X-Forwarded-For (Tailscale Serve's HTTPS :5443 front reaches this server on loopback).
//
// M5_USAGE_LOG=off turns it off, M5_USAGE_LOG_DIR moves it, M5_USAGE_LOG_MAX_BYTES caps it
// (default 20 MiB, then 3 rotated copies). A write failure is logged and never fails a request.

/// This process's physical footprint (TASK_VM_INFO phys_footprint: what Activity Monitor calls
/// "Memory", swapped/compressed pages and GPU buffers included), or nil if it cannot be read.
func currentFootprintBytes() -> UInt64? {
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
    let result = withUnsafeMutablePointer(to: &info) {
        $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
            task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
        }
    }
    return result == KERN_SUCCESS ? info.phys_footprint : nil
}

/// What a route handler knows that the connection loop does not. One per request, on the serving
/// thread: route handlers here run synchronously on the thread that `serve` calls them from.
final class UsageNote {
    var model: String?
    var audioSeconds: Double?
    /// This process's phys_footprint when the request was dispatched (bytes).
    var footprintBefore: UInt64? = currentFootprintBytes()

    private static let key = "m5usage.note"
    static func begin() -> UsageNote {
        let note = UsageNote()
        Thread.current.threadDictionary[key] = note
        return note
    }
    static func end() { Thread.current.threadDictionary.removeObject(forKey: key) }
    /// This request's note, or nil outside a request.
    static var current: UsageNote? { Thread.current.threadDictionary[key] as? UsageNote }
}

/// One line of the log. Absent values are written as null, as mlx-stt's usage_log.py does.
struct UsageRecord: Encodable {
    let ts: String
    let service: String
    let caller_ip: String?
    let forwarded_for: String?
    let client: String
    let method: String
    let route: String
    let model: String?
    let status: Int
    let duration_ms: Int
    let audio_seconds: Double?
    let request_id: String?
    let footprint_mb_before: Int?
    let footprint_mb_after: Int?

    enum CodingKeys: String, CodingKey {
        case ts, service, caller_ip, forwarded_for, client, method, route, model, status, duration_ms,
             audio_seconds, request_id, footprint_mb_before, footprint_mb_after
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(ts, forKey: .ts)
        try c.encode(service, forKey: .service)
        try c.encode(caller_ip, forKey: .caller_ip)
        try c.encode(forwarded_for, forKey: .forwarded_for)
        try c.encode(client, forKey: .client)
        try c.encode(method, forKey: .method)
        try c.encode(route, forKey: .route)
        try c.encode(model, forKey: .model)
        try c.encode(status, forKey: .status)
        try c.encode(duration_ms, forKey: .duration_ms)
        try c.encode(audio_seconds, forKey: .audio_seconds)
        try c.encode(request_id, forKey: .request_id)
        try c.encode(footprint_mb_before, forKey: .footprint_mb_before)
        try c.encode(footprint_mb_after, forKey: .footprint_mb_after)
    }
}

final class UsageLog: @unchecked Sendable {
    static let backupCount = 3
    let service: String
    let path: URL?
    private let maxBytes: UInt64
    private let lock = NSLock()

    init(service: String, environment: [String: String] = ProcessInfo.processInfo.environment) {
        self.service = service
        let switchSetting = (environment["M5_USAGE_LOG"] ?? "on").lowercased()
        let enabled = !["0", "off", "false", "no"].contains(switchSetting)
        let directory = environment["M5_USAGE_LOG_DIR"].flatMap { $0.isEmpty ? nil : $0 }
            .map { URL(fileURLWithPath: ($0 as NSString).expandingTildeInPath, isDirectory: true) }
            ?? URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("Library/Logs/m5-usage", isDirectory: true)
        path = enabled ? directory.appendingPathComponent("\(service).jsonl") : nil
        maxBytes = environment["M5_USAGE_LOG_MAX_BYTES"].flatMap { UInt64($0) } ?? 20 * 1024 * 1024
    }

    /// The X-Client header as a short token: letters, digits and `._:/@-`, at most 64; else "unknown".
    static func clientName(_ header: String?) -> String {
        let allowed = Set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._:/@-")
        let cleaned = String((header ?? "").filter { allowed.contains($0) }.prefix(64))
        return cleaned.isEmpty ? "unknown" : cleaned
    }

    static func isLoopback(_ address: String?) -> Bool {
        address == "127.0.0.1" || address == "::1" || address == "localhost"
    }

    func record(started: Date, callerIP: String?, headers: [String: String], method: String, path route: String,
                status: Int, note: UsageNote?) {
        guard path != nil else { return }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let forwarded = UsageLog.isLoopback(callerIP)
            ? headers["x-forwarded-for"].flatMap { $0.split(separator: ",").first }
                .map { String($0.trimmingCharacters(in: .whitespaces).prefix(64)) }
            : nil
        let requestID = loggableRequestID(headers["x-request-id"])
        let routeOnly = String((route.split(separator: "?", maxSplits: 1).first.map(String.init) ?? "").prefix(128))
        let line = UsageRecord(
            ts: formatter.string(from: started), service: service, caller_ip: callerIP, forwarded_for: forwarded,
            client: UsageLog.clientName(headers["x-client"]), method: method, route: routeOnly, model: note?.model,
            status: status, duration_ms: Int((Date().timeIntervalSince(started) * 1000).rounded()),
            audio_seconds: note?.audioSeconds.map { ($0 * 100).rounded() / 100 },
            request_id: requestID == "-" ? nil : requestID,
            footprint_mb_before: note?.footprintBefore.map { Int($0 / 1_048_576) },
            footprint_mb_after: currentFootprintBytes().map { Int($0 / 1_048_576) })
        write(line)
    }

    func write(_ line: UsageRecord) {
        guard let path else { return }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        guard var data = try? encoder.encode(line) else {
            log("usage: could not encode a usage record")
            return
        }
        data.append(0x0A)
        lock.lock(); defer { lock.unlock() }
        do {
            let fm = FileManager.default
            try fm.createDirectory(at: path.deletingLastPathComponent(), withIntermediateDirectories: true)
            if let size = (try? fm.attributesOfItem(atPath: path.path)[.size] as? NSNumber)?.uint64Value,
               size + UInt64(data.count) > maxBytes {
                rotate()
            }
            if !fm.fileExists(atPath: path.path) {
                fm.createFile(atPath: path.path, contents: nil, attributes: [.posixPermissions: 0o644])
            }
            let handle = try FileHandle(forWritingTo: path)
            defer { try? handle.close() }
            try handle.seekToEnd()
            try handle.write(contentsOf: data)
        } catch {
            log("usage: could not write a usage record to \(path.path): \(error)")
        }
    }

    /// `<file>` -> `<file>.1` -> ... -> `<file>.3`; the oldest is dropped.
    private func rotate() {
        guard let path else { return }
        let fm = FileManager.default
        let numbered = { (n: Int) in URL(fileURLWithPath: path.path + ".\(n)") }
        try? fm.removeItem(at: numbered(UsageLog.backupCount))
        for n in stride(from: UsageLog.backupCount - 1, through: 1, by: -1) where fm.fileExists(atPath: numbered(n).path) {
            try? fm.moveItem(at: numbered(n), to: numbered(n + 1))
        }
        try? fm.moveItem(at: path, to: numbered(1))
    }
}

let usageLog = UsageLog(service: "fluidaudio-stt")
