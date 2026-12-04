import XCTest
@testable import learnt

/// The Codable models against shared/fixtures/protocol.json: the same file the host's runtime validators and the
/// shared TypeScript tests check, so a protocol change that breaks the phone fails here.
final class ProtocolFixtureTests: XCTestCase {
    func testCommandsEncodeExactlyAsTheFixture() throws {
        let commands = Fixture.items("commands")
        let ours: [LessonCommand] = [
            .sendMessage(.init(commandId: "cmd_send_1", text: "Why does flipping a spinning wheel turn the chair?")),
            .cancelTurn(commandId: "cmd_cancel_2", turnId: "turn_02"),
            .retryTurn(commandId: "cmd_retry_3", turnId: "turn_02"),
        ]
        XCTAssertEqual(commands.count, ours.count)
        for (fixture, command) in zip(commands, ours) {
            XCTAssertEqual(try Fixture.canonical(command), fixture)
        }
        XCTAssertEqual(try Fixture.canonical(CreateLessonRequest(commandId: "cmd_create", title: "Why does a spinning wheel turn the chair?")),
                       Fixture.value("createLesson"))
    }

    func testCanvasCommandsPassThroughRaw() throws {
        for fixture in Fixture.items("canvas", "commands") + Fixture.items("canvas", "annotations", "commands") {
            guard case .object(var body) = fixture, case .string(let id)? = body["commandId"] else { return XCTFail() }
            body["commandId"] = nil
            XCTAssertEqual(try Fixture.canonical(LessonCommand.raw(commandId: id, body: body)), fixture)
        }
    }

    func testSendMessageOmitsUnsetOptionals() throws {
        let dict = encodeDict(LessonCommand.sendMessage(.init(commandId: "c", text: "hi")))
        XCTAssertEqual(Set(dict.keys), ["commandId", "kind", "text"])
        let full = encodeDict(LessonCommand.sendMessage(.init(commandId: "c", text: "hi", clientId: "ios_1", draftAt: 5)))
        XCTAssertEqual(full["clientId"] as? String, "ios_1")
        XCTAssertEqual(full["draftAt"] as? Int, 5)
    }

    func testReceipts() throws {
        let receipt = try Fixture.decode(CommandReceipt<SendMessageResult>.self, Fixture.items("receipts")[0])
        XCTAssertEqual(receipt.sequence, 3)
        XCTAssertEqual(receipt.result.turnId, "turn_01")
        XCTAssertEqual(receipt.result.messageId, "msg_01")
        for r in Fixture.items("canvas", "receipts") {
            XCTAssertNoThrow(try Fixture.decode(CommandReceipt<JSONValue>.self, r))
        }
    }

    func testEventsDecodeWithTypedPayloads() throws {
        let events = fixtureEvents()
        XCTAssertEqual(events.map(\.sequence), Array(1...7))
        guard case .lessonCreated(let lesson) = events[0].payload else { return XCTFail() }
        XCTAssertEqual(lesson.id, "lsn_01")
        guard case .turnCompleted(let turn, let message) = events[3].payload else { return XCTFail() }
        XCTAssertEqual(turn.status, .completed)
        XCTAssertEqual(message.author, .tutor)
        guard case .turnInterrupted(_, let reason) = events[6].payload else { return XCTFail() }
        XCTAssertEqual(reason, "cancelled")
        let failed = try Fixture.decode(LessonEvent.self, Fixture.items("extraEvents")[0])
        guard case .turnFailed(_, let error) = failed.payload else { return XCTFail() }
        XCTAssertEqual(error.recovery, .sign_in)
    }

    func testOtherEventTypesStillDecode() throws {
        for e in Fixture.items("canvas", "events") {
            let event = try Fixture.decode(LessonEvent.self, e)
            guard case .other = event.payload else { return XCTFail("\(event.type) should be .other in the chat layer") }
            XCTAssertGreaterThan(event.sequence, 0)
        }
    }

    func testSnapshot() throws {
        let snap = LessonSnapshot.fixture
        XCTAssertEqual(snap.latestSequence, 7)
        XCTAssertEqual(snap.turns.map(\.status), [.completed, .interrupted])
        XCTAssertEqual(snap.turns[1].reason, "cancelled")
        XCTAssertEqual(snap.messages.count, 3)
    }

    func testFrames() throws {
        let client = Fixture.items("clientFrames")
        XCTAssertEqual(try Fixture.canonical(ClientFrame.subscribe(lessonId: "lsn_01", afterSequence: 0)), client[0])
        XCTAssertEqual(try Fixture.canonical(ClientFrame.unsubscribe(lessonId: "lsn_01")), client[1])
        for f in client { XCTAssertEqual(try Fixture.canonical(Fixture.decode(ClientFrame.self, f)), f) }

        let server = try Fixture.items("serverFrames").map { try Fixture.decode(ServerFrame.self, $0) }
        guard case .event(let e) = server[0], e.sequence == 1 else { return XCTFail() }
        guard case .delta(let d) = server[1] else { return XCTFail() }
        XCTAssertEqual(d, Delta(lessonId: "lsn_01", turnId: "turn_01", index: 0, text: "Angular"))
        guard case .subscribed(_, 7) = server[2] else { return XCTFail() }
        guard case .reset(_, "replay_unavailable") = server[3] else { return XCTFail() }
        guard case .error("bad_frame", _) = server[4] else { return XCTFail() }
    }

    func testReadingUpdateEncodesNullAnchorExplicitly() throws {
        let cleared = encodeDict(ReadingUpdate(clientId: "ios_1", anchor: .some(nil), anchorAt: 3))
        XCTAssertTrue(cleared["anchor"] is NSNull)
        let draftOnly = encodeDict(ReadingUpdate(clientId: "ios_1", draft: "x", draftAt: 1))
        XCTAssertEqual(Set(draftOnly.keys), ["clientId", "draft", "draftAt"])
        let anchored = encodeDict(ReadingUpdate(clientId: "ios_1", anchor: .some(TranscriptAnchor(messageId: nil, offset: 0, atEnd: true)), anchorAt: 3))
        let anchor = anchored["anchor"] as! [String: Any]
        XCTAssertTrue(anchor["messageId"] is NSNull)
    }

    func testJSONValueKeepsNumbersAndBools() throws {
        let v = try JSONDecoder().decode(JSONValue.self, from: Data(#"[1, true, 0, false, 2.5, null, "s"]"#.utf8))
        XCTAssertEqual(v, .array([.number(1), .bool(true), .number(0), .bool(false), .number(2.5), .null, .string("s")]))
    }
}
