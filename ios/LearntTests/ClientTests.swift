import XCTest
@testable import learnt

struct StubTransport: HTTPTransport {
    var handler: @Sendable (URLRequest) throws -> (Int, String)
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (status, body) = try handler(request)
        return (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }
}

final class Captured: @unchecked Sendable { var requests: [URLRequest] = [] }

final class HostAPITests: XCTestCase {
    func testRequestsCarryTheBearerAndNoOrigin() async throws {
        let captured = Captured()
        let api = HostAPI(baseURL: URL(string: "http://127.0.0.1:8765")!, token: "tok_abcdefghijklmnop",
                          transport: StubTransport { req in captured.requests.append(req); return (200, #"{"lessons":[]}"#) })
        _ = try await api.lessons()
        let req = captured.requests[0]
        XCTAssertEqual(req.url?.absoluteString, "http://127.0.0.1:8765/api/v1/lessons")
        XCTAssertEqual(req.value(forHTTPHeaderField: "Authorization"), "Bearer tok_abcdefghijklmnop")
        XCTAssertNil(req.value(forHTTPHeaderField: "Origin"))
        XCTAssertEqual(api.eventsURL.absoluteString, "ws://127.0.0.1:8765/api/v1/events")
    }

    func testHostErrorsAndNetworkFailures() async {
        let conflict = HostAPI(baseURL: URL(string: "http://h:1")!, token: nil, transport: StubTransport { _ in
            (409, #"{"error":{"code":"turn_in_progress","message":"A reply is still streaming"}}"#)
        })
        do { _ = try await conflict.lessons(); XCTFail() } catch let e as HostError {
            XCTAssertEqual(e.status, 409); XCTAssertEqual(e.code, "turn_in_progress")
        } catch { XCTFail() }

        let cutOff = HostAPI(baseURL: URL(string: "http://h:1")!, token: nil, transport: StubTransport { _ in (200, "{") })
        do { _ = try await cutOff.lessons(); XCTFail() } catch let e as HostError {
            XCTAssertTrue(e.isNetwork, "an unreadable receipt may have committed: retry with the same ID")
        } catch { XCTFail() }

        let down = HostAPI(baseURL: URL(string: "http://h:1")!, token: nil, transport: StubTransport { _ in throw URLError(.cannotConnectToHost) })
        do { _ = try await down.lessons(); XCTFail() } catch let e as HostError { XCTAssertTrue(e.isNetwork) } catch { XCTFail() }
    }
}

final class PairingTests: XCTestCase {
    func testPairingLink() {
        let link = PairingLink(url: URL(string: "learnt://pair?host=http%3A%2F%2F192.168.1.5%3A8765&code=K7QM-2D9X&fp=3FA2-91C0")!)
        XCTAssertEqual(link?.host?.absoluteString, "http://192.168.1.5:8765")
        XCTAssertEqual(link?.code, "K7QM-2D9X")
        XCTAssertEqual(link?.fingerprint, "3FA2-91C0")
        XCTAssertNil(PairingLink(url: URL(string: "learnt://pair?host=x")!))
        XCTAssertNil(PairingLink(url: URL(string: "https://pair?code=x")!))
    }

    func testNormalizing() {
        XCTAssertEqual(normalizedHostURL("192.168.1.5:8765/")?.absoluteString, "http://192.168.1.5:8765")
        XCTAssertEqual(normalizedHostURL(" http://mac.local:8765 ")?.absoluteString, "http://mac.local:8765")
        XCTAssertNil(normalizedHostURL("ftp://x"))
        XCTAssertNil(normalizedHostURL("http://x:1/some/path"))
        XCTAssertEqual(normalizedPairingCode(" k7qm-2d9x "), "K7QM2D9X")
        XCTAssertTrue(sameFingerprint("3fa2-91c0", "3FA291C0"))
        XCTAssertFalse(sameFingerprint("", ""))
        XCTAssertFalse(sameFingerprint("3FA2", "3FA3"))
    }

    func testClientIdIsStable() {
        let d = UserDefaults(suiteName: "learnt.tests.\(UUID())")!
        let a = phoneClientId(d)
        XCTAssertTrue(a.hasPrefix("ios_"))
        XCTAssertEqual(phoneClientId(d), a)
    }

    @MainActor
    func testFingerprintMismatchRefusesTheLink() async {
        let model = AppModel(store: MemoryStore(), clientId: "ios_t")
        model.transport = StubTransport { _ in (200, #"{"token":"tok_aaaaaaaaaaaaaaaaaaaa","deviceId":"dev_1","fingerprint":"AAAA-BBBB","hostName":"Mac"}"#) }
        do {
            _ = try await model.exchange(host: URL(string: "http://127.0.0.1:8765")!, code: "abcd-efgh", linkFingerprint: "CCCC-DDDD")
            XCTFail()
        } catch let e as HostError { XCTAssertEqual(e.code, "fingerprint_mismatch") } catch { XCTFail() }
        let ok = try? await model.exchange(host: URL(string: "http://127.0.0.1:8765")!, code: "abcd-efgh", linkFingerprint: "aaaa-bbbb")
        XCTAssertEqual(ok?.verifiedByLink, true)
        XCTAssertNil(model.paired, "nothing is kept before confirm")
    }

    @MainActor
    func testRevokedCredentialReturnsToPairingAndChangedFingerprintIsRefused() async throws {
        let store = MemoryStore()
        try store.save(PairedHost(baseURL: URL(string: "http://127.0.0.1:8765")!, token: "tok", deviceId: "dev_1", fingerprint: "AAAA-BBBB", hostName: nil))
        let model = AppModel(store: store, clientId: "ios_t")
        model.transport = StubTransport { _ in (401, #"{"error":{"code":"unauthorized","message":"no"}}"#) }
        await model.start()
        guard case .unpaired(let message?) = model.phase else { return XCTFail("\(model.phase)") }
        XCTAssertTrue(message.contains("revoked"))
        XCTAssertNil(store.load())

        try store.save(PairedHost(baseURL: URL(string: "http://127.0.0.1:8765")!, token: "tok", deviceId: "dev_1", fingerprint: "AAAA-BBBB", hostName: nil))
        let other = AppModel(store: store, clientId: "ios_t")
        other.transport = StubTransport { _ in (200, #"{"authenticated":true,"schemaVersion":1,"adapter":"demo","demo":true,"fingerprint":"CCCC-DDDD"}"#) }
        await other.start()
        guard case .unpaired(let m2?) = other.phase else { return XCTFail() }
        XCTAssertTrue(m2.contains("fingerprint"))

        try store.save(PairedHost(baseURL: URL(string: "http://127.0.0.1:8765")!, token: "tok", deviceId: "dev_1", fingerprint: "AAAA-BBBB", hostName: nil))
        let down = AppModel(store: store, clientId: "ios_t")
        down.transport = StubTransport { _ in throw URLError(.cannotConnectToHost) }
        await down.start()
        guard case .unreachable = down.phase else { return XCTFail() }
        XCTAssertNotNil(store.load(), "an unreachable Mac keeps the pairing")
    }
}

final class MemoryStore: CredentialStore, @unchecked Sendable {
    private var host: PairedHost?
    func load() -> PairedHost? { host }
    func save(_ host: PairedHost) throws { self.host = host }
    func clear() { host = nil }
}

@MainActor
final class DraftKeeperTests: XCTestCase {
    func testNewerLocalDraftWinsAndIsSentToTheHost() async {
        let d = UserDefaults(suiteName: "learnt.tests.\(UUID())")!
        var saved: [ReadingUpdate] = []
        var clock = 1000
        let keeper = DraftKeeper(lessonId: "l", clientId: "ios_1", defaults: d, delay: .milliseconds(1), now: { clock }) { saved.append($0) }
        keeper.change("typed offline")
        await keeper.flush()
        XCTAssertEqual(saved.last?.draft, "typed offline")

        clock = 2000
        let reopened = DraftKeeper(lessonId: "l", clientId: "ios_1", defaults: d, now: { clock }) { saved.append($0) }
        let host = ReadingState(lessonId: "l", clientId: "ios_1", draft: "older", draftAt: 10, anchor: nil, anchorAt: 0, openedAt: nil, anchorFromOtherClient: false)
        XCTAssertEqual(reopened.restore(host: host), "typed offline")
        let newerHost = ReadingState(lessonId: "l", clientId: "ios_1", draft: "from host", draftAt: 5000, anchor: nil, anchorAt: 0, openedAt: nil, anchorFromOtherClient: false)
        let third = DraftKeeper(lessonId: "l", clientId: "ios_1", defaults: d, now: { clock }) { _ in }
        XCTAssertEqual(third.restore(host: newerHost), "from host")
    }

    func testSentClearsOnlyTheSubmittedRevision() {
        let d = UserDefaults(suiteName: "learnt.tests.\(UUID())")!
        var clock = 1
        let keeper = DraftKeeper(lessonId: "l", clientId: "ios_1", defaults: d, now: { clock }) { _ in }
        keeper.change("question")
        let submitted = keeper.revision
        clock = 2
        keeper.change("question and more")
        XCTAssertEqual(keeper.sent(at: submitted), "question and more", "text typed after submit survives")
        XCTAssertEqual(keeper.sent(at: keeper.revision), "")
    }
}

final class ChatTextTests: XCTestCase {
    func testTitlesAndSnippets() {
        XCTAssertEqual(titleFromQuestion("  Why is the sky blue?\nmore"), "Why is the sky blue?")
        XCTAssertEqual(titleFromQuestion("   "), "Untitled lesson")
        let long = String(repeating: "word ", count: 40)
        let t = titleFromQuestion(long)
        XCTAssertTrue(t.hasSuffix("…"))
        XCTAssertLessThanOrEqual(t.count, 80)
    }

    func testRelativeTime() {
        let now = parseISODate("2026-12-04T12:00:00Z")!
        XCTAssertEqual(relativeTime("2026-12-04T11:59:50Z", now: now), "just now")
        XCTAssertEqual(relativeTime("2026-12-04T11:50:00Z", now: now), "10 min ago")
        XCTAssertEqual(relativeTime("2026-12-03T12:00:00Z", now: now), "yesterday")
        XCTAssertEqual(relativeTime("2026-12-04T11:50:00.123Z", now: now), "10 min ago")
    }

    func testContinueCard() {
        let p = ContinuePreview(lesson: Lesson(id: "l", title: "T", createdAt: "", updatedAt: "", latestSequence: 3),
                                lastLearner: message("m1", turn: "t", .learner, "Q?"), lastTutor: nil,
                                lastTurnStatus: .interrupted, lastActivityAt: nil, draft: "  ")
        let card = continueCard(p)
        XCTAssertEqual(card?.note, "The last reply was cut off — Retry is waiting.")
        XCTAssertNil(card?.draft)
        XCTAssertEqual(card?.asked, "Q?")
        XCTAssertNil(continueCard(ContinuePreview(lesson: nil, lastLearner: nil, lastTutor: nil, lastTurnStatus: nil, lastActivityAt: nil, draft: "")))
    }

    func testTurnNotices() {
        XCTAssertEqual(turnNotice(turn("t", .interrupted, learner: "m", reason: "host_restart")).title, "Interrupted: learnt restarted before the tutor finished.")
        var failed = turn("t", .failed, learner: "m")
        failed.error = BridgeError(code: "x", message: "Usage limit", recoverable: true, recovery: .choose_model)
        XCTAssertEqual(turnNotice(failed).title, "The tutor couldn't reply: Usage limit")
        XCTAssertEqual(turnNotice(failed).recovery, .choose_model)
        failed.error = BridgeError(code: "x", message: "", recoverable: false, recovery: nil)
        XCTAssertEqual(turnNotice(failed).recovery, RecoveryAction.none)
    }
}
