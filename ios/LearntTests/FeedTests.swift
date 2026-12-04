import XCTest
@testable import learnt

/// A scripted event socket: the test pushes host frames and sees what the client sent.
final class FakeSocket: EventSocket, @unchecked Sendable {
    private var queue: [Result<String, Error>] = []
    private var waiter: CheckedContinuation<String, Error>?
    private let lock = NSLock()
    private(set) var sent: [String] = []
    private(set) var closed = false

    func send(_ text: String) async throws { lock.withLock { sent.append(text) } }

    func receive() async throws -> String {
        try await withCheckedThrowingContinuation { c in
            lock.lock()
            if !queue.isEmpty {
                let next = queue.removeFirst()
                lock.unlock()
                c.resume(with: next)
            } else {
                waiter = c
                lock.unlock()
            }
        }
    }

    func push(_ r: Result<String, Error>) {
        lock.lock()
        if let w = waiter {
            waiter = nil
            lock.unlock()
            w.resume(with: r)
        } else {
            queue.append(r)
            lock.unlock()
        }
    }

    func frame(_ obj: [String: Any]) { push(.success(String(decoding: try! JSONSerialization.data(withJSONObject: obj), as: UTF8.self))) }
    func drop(code: Int = 1006) { push(.failure(SocketClosed(code: code))) }
    func close() { closed = true }
}

final class SocketFactory: @unchecked Sendable {
    private let lock = NSLock()
    private(set) var sockets: [FakeSocket] = []
    func make() -> EventSocket { let s = FakeSocket(); lock.withLock { sockets.append(s) }; return s }
    var last: FakeSocket? { lock.withLock { sockets.last } }
    var count: Int { lock.withLock { sockets.count } }
}

final class SnapshotSource: @unchecked Sendable {
    var snapshot = LessonSnapshot.fixture
    var loads = 0
    var fail: HostError?
}

@MainActor
final class FeedTests: XCTestCase {
    private func until(_ what: String, timeout: Double = 2, _ cond: () -> Bool) async {
        let end = Date().addingTimeInterval(timeout)
        while !cond() {
            if Date() > end { return XCTFail("timed out waiting for \(what)") }
            try? await Task.sleep(for: .milliseconds(5))
        }
    }

    private func subscribed(_ s: FakeSocket) -> Int? {
        guard let text = s.sent.last, let f = try? JSONDecoder().decode(ClientFrame.self, from: Data(text.utf8)),
              case .subscribe(_, let after) = f else { return nil }
        return after
    }

    private func eventFrame(_ seq: Int, _ type: String, _ result: [String: Any]) -> [String: Any] {
        ["kind": "event", "event": ["schemaVersion": 1, "sequence": seq, "type": type, "lessonId": "lsn_01", "commandId": NSNull(), "result": result]]
    }

    private let streamingTurn: [String: Any] = ["turn": ["id": "turn_09", "lessonId": "lsn_01", "status": "streaming", "learnerMessageId": "msg_03", "adapter": "demo", "model": NSNull(), "createdAt": "x", "completedAt": NSNull()]]

    func testSubscribesFromTheSnapshotAndResubscribesFromTheLastAppliedSequence() async {
        let source = SnapshotSource()
        let sockets = SocketFactory()
        let feed = LessonFeed(lessonId: "lsn_01", loadSnapshot: { _ in source.loads += 1; return source.snapshot },
                              openSocket: sockets.make, sleep: { _ in })
        feed.start()
        await until("subscribe") { sockets.last.flatMap(subscribed) == 7 }
        let first = sockets.last!
        first.frame(["kind": "subscribed", "lessonId": "lsn_01", "latestSequence": 7])
        await until("live") { feed.connection == .live }
        first.frame(eventFrame(8, "turn.started", streamingTurn))
        first.frame(["kind": "delta", "lessonId": "lsn_01", "turnId": "turn_09", "index": 0, "text": "Partial"])
        await until("delta") { feed.state?.provisional["turn_09"]?.text == "Partial" }
        // A replayed duplicate is ignored.
        first.frame(eventFrame(8, "turn.started", streamingTurn))
        first.drop()
        await until("reconnect") { sockets.count == 2 && sockets.last.flatMap(subscribed) == 8 }
        XCTAssertEqual(source.loads, 1, "a dropped socket resubscribes without reloading the snapshot")
        XCTAssertEqual(feed.state?.sequence, 8)
        XCTAssertEqual(feed.state?.provisional["turn_09"]?.text, "Partial")
        feed.stop()
    }

    func testAGapReloadsTheSnapshotFirst() async {
        let source = SnapshotSource()
        let sockets = SocketFactory()
        let feed = LessonFeed(lessonId: "lsn_01", loadSnapshot: { _ in source.loads += 1; return source.snapshot },
                              openSocket: sockets.make, sleep: { _ in })
        feed.start()
        await until("subscribe") { sockets.count == 1 && sockets.last.flatMap(subscribed) != nil }
        sockets.last!.frame(eventFrame(10, "turn.started", streamingTurn))
        await until("reload") { source.loads == 2 && sockets.count == 2 }
        feed.stop()
    }

    func testSignedOutCloseStopsTheFeed() async {
        let sockets = SocketFactory()
        let feed = LessonFeed(lessonId: "lsn_01", loadSnapshot: { _ in .fixture }, openSocket: sockets.make, sleep: { _ in })
        feed.start()
        await until("subscribe") { sockets.count == 1 && sockets.last.flatMap(subscribed) != nil }
        sockets.last!.drop(code: 4401)
        await until("signed out") { feed.signedOut }
        XCTAssertNotNil(feed.error)
        try? await Task.sleep(for: .milliseconds(30))
        XCTAssertEqual(sockets.count, 1, "no reconnect after a revoked credential")
    }

    func testA401SnapshotIsSignedOutAndA404IsReported() async {
        let feed = LessonFeed(lessonId: "lsn_01", loadSnapshot: { _ in throw HostError(status: 401, code: "unauthorized", message: "no") },
                              openSocket: { FakeSocket() }, sleep: { _ in })
        feed.start()
        await until("signed out") { feed.signedOut }
        let missing = LessonFeed(lessonId: "x", loadSnapshot: { _ in throw HostError(status: 404, code: "not_found", message: "Lesson not found") },
                                 openSocket: { FakeSocket() }, sleep: { _ in })
        missing.start()
        await until("404") { missing.error == "Lesson not found" }
        XCTAssertFalse(missing.signedOut)
    }
}
