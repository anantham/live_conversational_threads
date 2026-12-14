import Foundation

/// Independently encode solo windows on the same Mac as FluidAudio.
struct VoiceEmbeddingClient {
    static let model = "ecapa-tdnn-192"
    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.connectionProxyDictionary = [:]
        config.timeoutIntervalForResource = 3
        return URLSession(configuration: config, delegate: LocalOnly(), delegateQueue: nil)
    }()

    private let url: URL

    init?(textURL: URL?) {
        guard let textURL, var parts = URLComponents(url: textURL, resolvingAgainstBaseURL: false),
              parts.scheme == "http", let host = parts.host, ["127.0.0.1", "::1", "[::1]"].contains(host),
              parts.user == nil, parts.password == nil
        else { return nil }
        parts.path = "/internal/voice/ecapa"
        parts.query = nil
        parts.fragment = nil
        guard let url = parts.url else { return nil }
        self.url = url
    }

    func encode(_ pcm: Data, frames: Int, deadline: DispatchTime) -> [[Float]]? {
        guard deadline > .now() else { return nil }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 3)
        request.httpMethod = "POST"
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        request.setValue(String(frames), forHTTPHeaderField: "X-Voice-Window-Frames")
        request.httpBody = pcm
        let result = ResultBox<[[Float]]>()
        let done = DispatchSemaphore(value: 0)
        let task = Self.session.dataTask(with: request) { data, response, _ in
            defer { done.signal() }
            guard let http = response as? HTTPURLResponse, http.statusCode == 200,
                  let data, data.count <= 32_768,
                  let reply = try? JSONDecoder().decode(Reply.self, from: data),
                  reply.model_id == Self.model, reply.windows.count == pcm.count / (2 * frames),
                  reply.windows.allSatisfy({ $0.count == 192 })
            else { return }
            result.set(.success(reply.windows))
        }
        task.resume()
        guard done.wait(timeout: deadline) == .success else {
            task.cancel()
            return nil
        }
        return try? result.get()?.get()
    }

    private struct Reply: Decodable {
        let model_id: String
        let windows: [[Float]]
    }

    private final class LocalOnly: NSObject, URLSessionTaskDelegate {
        func urlSession(
            _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
            newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
        ) {
            completionHandler(nil)
        }
    }
}
