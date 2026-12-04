import Foundation
import Observation

/// The event stream connection, abstracted so the feed's reconnect rules can be tested without a host.
protocol EventSocket: AnyObject, Sendable {
    func send(_ text: String) async throws
    /// The next text frame; throws `SocketClosed` when the socket closes.
    func receive() async throws -> String
    func close()
}

struct SocketClosed: Error { var code: Int }

final class URLSessionEventSocket: EventSocket, @unchecked Sendable {
    private let task: URLSessionWebSocketTask

    init(url: URL, token: String?, session: URLSession = .shared) {
        var req = URLRequest(url: url)
        if let token { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        task = session.webSocketTask(with: req)
        task.maximumMessageSize = 4 * 1024 * 1024
        task.resume()
    }

    func send(_ text: String) async throws { try await task.send(.string(text)) }

    func receive() async throws -> String {
        do {
            switch try await task.receive() {
            case .string(let s): return s
            case .data(let d): return String(decoding: d, as: UTF8.self)
            @unknown default: return ""
            }
        } catch {
            throw SocketClosed(code: task.closeCode.rawValue)
        }
    }

    func close() { task.cancel(with: .normalClosure, reason: nil) }
}

/// Snapshot + event stream for one lesson (shared/src/client.ts openLessonFeed): load the snapshot, subscribe from
/// its sequence and apply replayed and live frames in order. A dropped socket reconnects with backoff and resubscribes
/// from the last applied sequence; a gap or reset reloads the snapshot first. "Not found" and "signed out" stop it.
@MainActor
@Observable
final class LessonFeed {
    enum Connection: Equatable { case connecting, live, reconnecting }

    static let signedOutClose = 4401

    let lessonId: String
    private(set) var state: LessonState?
    private(set) var error: String?
    private(set) var signedOut = false
    private(set) var connection: Connection = .connecting
    /// The latest snapshot's canvas objects (the canvas layer reduces `state.otherEvents` on top).
    private(set) var snapshotObjects: [JSONValue] = []
    /// Bumped on every snapshot load, so layers keyed on it can rebuild from `snapshotObjects`.
    private(set) var snapshotGeneration = 0

    @ObservationIgnored private var sync: LessonSync
    @ObservationIgnored private let loadSnapshot: @Sendable (String) async throws -> LessonSnapshot
    @ObservationIgnored private let openSocket: @Sendable () -> EventSocket
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var socket: EventSocket?
    @ObservationIgnored private var attempt = 0
    @ObservationIgnored private let sleep: @Sendable (Double) async -> Void

    init(
        lessonId: String,
        loadSnapshot: @escaping @Sendable (String) async throws -> LessonSnapshot,
        openSocket: @escaping @Sendable () -> EventSocket,
        sleep: @escaping @Sendable (Double) async -> Void = { try? await Task.sleep(for: .seconds($0)) }
    ) {
        self.lessonId = lessonId
        self.sync = LessonSync(lessonId: lessonId)
        self.loadSnapshot = loadSnapshot
        self.openSocket = openSocket
        self.sleep = sleep
    }

    convenience init(lessonId: String, api: HostAPI) {
        self.init(
            lessonId: lessonId,
            loadSnapshot: { try await api.snapshot(lessonId: $0) },
            openSocket: { URLSessionEventSocket(url: api.eventsURL, token: api.token) }
        )
    }

    func start() {
        guard task == nil else { return }
        task = Task { [weak self] in await self?.run() }
    }

    func stop() {
        task?.cancel()
        task = nil
        socket?.close()
        socket = nil
    }

    /// Reconnect now (after the learner taps Retry, or the app returns to the foreground).
    func reconnectNow() {
        guard error == nil || !signedOut else { return }
        stop()
        attempt = 0
        error = nil
        start()
    }

    private var backoff: Double { min(5, 0.25 * pow(2, Double(attempt))) }

    private func run() async {
        var needSnapshot = true
        while !Task.isCancelled {
            if needSnapshot {
                do {
                    let snap = try await loadSnapshot(lessonId)
                    if Task.isCancelled { return }
                    state = sync.load(snap)
                    snapshotObjects = snap.objects
                    snapshotGeneration += 1
                    error = nil
                } catch let e as HostError where e.status == 404 || e.status == 401 {
                    error = e.status == 401 ? "This phone is no longer paired with the Mac." : e.message
                    signedOut = e.status == 401
                    return
                } catch {
                    connection = .reconnecting
                    await sleep(backoff); attempt += 1
                    continue
                }
            }
            // Subscribe and pump frames until the socket drops or a reload is needed.
            let outcome = await pump()
            if Task.isCancelled { return }
            switch outcome {
            case .reload:
                needSnapshot = true
            case .signedOut:
                signedOut = true
                error = "This phone is no longer paired with the Mac. Pair it again from Devices on the Mac."
                return
            case .dropped:
                needSnapshot = false
                connection = .reconnecting
                await sleep(backoff); attempt += 1
            }
        }
    }

    private enum PumpOutcome { case reload, dropped, signedOut }

    private func pump() async -> PumpOutcome {
        let ws = openSocket()
        socket = ws
        defer { ws.close(); if socket === ws { socket = nil } }
        do {
            let frame = try JSONEncoder().encode(sync.subscribeFrame)
            try await ws.send(String(decoding: frame, as: UTF8.self))
            while !Task.isCancelled {
                let text = try await ws.receive()
                guard let frame = try? JSONDecoder().decode(ServerFrame.self, from: Data(text.utf8)) else { continue }
                if case .subscribed = frame {
                    attempt = 0
                    connection = .live
                }
                let out = sync.receive(frame)
                if out.changed { state = sync.state }
                if out.reload { return .reload }
            }
            return .dropped
        } catch let closed as SocketClosed where closed.code == Self.signedOutClose {
            return .signedOut
        } catch {
            return .dropped
        }
    }

    /// Fold a committed receipt's events in sooner than the stream would (no-op: the stream is authoritative).
    func ensureLive() { if task == nil { start() } }
}
