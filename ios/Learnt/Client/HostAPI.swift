import Foundation

/// A failed host call. `status` 0 means the request may or may not have reached the host (network error or
/// an unreadable response), so the same command ID must be reused on retry.
struct HostError: Error, Equatable, LocalizedError, Sendable {
    var status: Int
    var code: String
    var message: String
    var current: JSONValue? = nil

    var errorDescription: String? { message }
    var isNetwork: Bool { status == 0 }

    static func network(_ message: String = "Can't reach the learnt host.") -> HostError {
        HostError(status: 0, code: "network", message: message)
    }
}

/// The transport the API uses, so tests can stub it.
protocol HTTPTransport: Sendable {
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

struct URLSessionTransport: HTTPTransport {
    var session: URLSession = .shared
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw HostError.network() }
        return (data, http)
    }
}

/// The versioned host API (shared/src/client.ts createHostApi) for a paired device: bearer token, no Origin.
struct HostAPI: Sendable {
    let baseURL: URL
    let token: String?
    var transport: HTTPTransport = URLSessionTransport()

    func url(_ path: String) -> URL {
        URL(string: baseURL.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + apiPrefix + path)!
    }

    func request(_ method: String, _ path: String, body: Data? = nil, contentType: String = "application/json") -> URLRequest {
        var req = URLRequest(url: url(path))
        req.httpMethod = method
        req.timeoutInterval = 20
        req.cachePolicy = .reloadIgnoringLocalCacheData
        if let token { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body {
            req.httpBody = body
            req.setValue(contentType, forHTTPHeaderField: "Content-Type")
        }
        return req
    }

    func call<T: Decodable>(_ method: String, _ path: String, body: Data? = nil, contentType: String = "application/json", as: T.Type = T.self) async throws -> T {
        let data: Data
        let response: HTTPURLResponse
        do {
            (data, response) = try await transport.send(request(method, path, body: body, contentType: contentType))
        } catch let e as HostError {
            throw e
        } catch {
            throw HostError.network()
        }
        guard (200..<300).contains(response.statusCode) else {
            let detail = try? JSONDecoder().decode(APIErrorBody.self, from: data)
            throw HostError(
                status: response.statusCode,
                code: detail?.error.code ?? "http_error",
                message: detail?.error.message ?? HTTPURLResponse.localizedString(forStatusCode: response.statusCode),
                current: detail?.error.current
            )
        }
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            // The host may already have committed, even if the receipt body was cut off.
            throw HostError.network("Could not read the host response.")
        }
    }

    private func json<B: Encodable>(_ body: B) -> Data { try! JSONEncoder().encode(body) }
    private func q(_ s: String) -> String { s.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-._~"))) ?? s }

    // MARK: endpoints

    func pair(code: String, name: String) async throws -> PairResponse {
        try await call("POST", "/auth/pair", body: json(PairRequest(code: code, name: name)))
    }
    func session() async throws -> SessionInfo { try await call("GET", "/session") }
    func tutor() async throws -> TutorInfo { try await call("GET", "/tutor") }

    struct LessonList: Decodable { var lessons: [Lesson] }
    func lessons() async throws -> [Lesson] { try await call("GET", "/lessons", as: LessonList.self).lessons }

    func createLesson(title: String, commandId: String) async throws -> CommandReceipt<CreateLessonResult> {
        try await call("POST", "/lessons", body: json(CreateLessonRequest(commandId: commandId, title: title)))
    }
    func continuePreview(client: String) async throws -> ContinuePreview { try await call("GET", "/continue?client=\(q(client))") }
    func reading(lessonId: String, client: String) async throws -> ReadingState {
        try await call("GET", "/lessons/\(q(lessonId))/reading?client=\(q(client))")
    }
    @discardableResult
    func saveReading(lessonId: String, _ update: ReadingUpdate) async throws -> ReadingState {
        try await call("PUT", "/lessons/\(q(lessonId))/reading", body: json(update))
    }
    func snapshot(lessonId: String) async throws -> LessonSnapshot { try await call("GET", "/lessons/\(q(lessonId))/snapshot") }
    func command<R: Decodable & Sendable>(lessonId: String, _ command: LessonCommand, result: R.Type = JSONValue.self) async throws -> CommandReceipt<R> {
        try await call("POST", "/lessons/\(q(lessonId))/commands", body: json(command))
    }

    /// The event stream URL (ws:// or wss:// for the base URL's scheme).
    var eventsURL: URL {
        var c = URLComponents(url: url("/events"), resolvingAgainstBaseURL: false)!
        c.scheme = c.scheme == "https" ? "wss" : "ws"
        return c.url!
    }
}

/// A unique client command ID.
func newCommandId() -> String { "cmd_" + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased() }
