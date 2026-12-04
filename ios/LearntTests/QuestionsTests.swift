import XCTest
@testable import learnt

/// Questions against the shared fixture (captured from a demo GPS lesson), and ring geometry (shared/test/rings.test.ts).
final class QuestionsTests: XCTestCase {
    func testCommandsEncodeAsTheFixture() throws {
        let c = Fixture.items("questions", "commands")
        let qid = "gps-question-bc-lsn_01"
        XCTAssertEqual(try Fixture.canonical(LessonCommand.recordEvidence(commandId: "cmd_fx_hint", questionId: qid, version: 1, kind: "hint")), c[0])
        XCTAssertEqual(try Fixture.canonical(LessonCommand.submitAnswer(commandId: "cmd_fx_submit", questionId: qid, version: 1, markIds: ["mark_a", "mark_b"],
                                                                         expectedRevisions: ["mark_a": 1, "mark_b": 1])), c[1])
        XCTAssertEqual(try Fixture.canonical(LessonCommand.submitAnswer(commandId: "cmd_fx_numeric", questionId: "q_fractions", version: 2, answer: "\\frac{11}{12}")), c[2])
    }

    func testEventsAndListDecode() throws {
        let events = try Fixture.items("questions", "events").map { try Fixture.decode(LessonEvent.self, $0) }
        XCTAssertEqual(events.map(\.type), ["question.opened", "evidence.recorded", "attempt.submitted"])
        for e in events { guard case .other = e.payload else { return XCTFail("question events go to the question layer") } }
        let opened = try events[0].result["question"]!.decode(Question.self)
        XCTAssertTrue(opened.isDiagram)
        XCTAssertEqual(opened.criteria.kind, "ring_intersection")
        let attempt = try events[2].result["attempt"]!.decode(Attempt.self)
        XCTAssertEqual(attempt.number, 1)
        XCTAssertFalse(attempt.result.correct)
        XCTAssertFalse(attempt.assistance.isEmpty, "the hint seen before submitting is recorded with the attempt")

        let list = try Fixture.decode(LessonQuestions.self, Fixture.value("questions", "list"))
        let state = try XCTUnwrap(list.questions.first)
        XCTAssertEqual(state.attempts.count, 1)
        XCTAssertEqual(state.hintsSeen.count, 1)
        XCTAssertNotNil(state.hintsSeen.first?.text)
        XCTAssertTrue(state.isOpen, "an incorrect attempt leaves the question open")
        XCTAssertEqual(state.status.status, .difficulty)
    }

    func testRingIntersections() {
        let a = Rings.Circle(cx: 0, cy: 0, r: 5)
        let b = Rings.Circle(cx: 8, cy: 0, r: 5)
        let (rel, pts) = Rings.intersect(a, b)
        XCTAssertEqual(rel, .two)
        XCTAssertEqual(pts.count, 2)
        for p in pts {
            XCTAssertEqual(p.x, 4, accuracy: 1e-9)
            XCTAssertEqual(abs(p.y), 3, accuracy: 1e-9)
        }
        XCTAssertEqual(Rings.intersect(a, Rings.Circle(cx: 10, cy: 0, r: 5)).0, .tangent)
        XCTAssertEqual(Rings.intersect(a, Rings.Circle(cx: 20, cy: 0, r: 5)).0, .separate)
        XCTAssertEqual(Rings.intersect(a, Rings.Circle(cx: 1, cy: 0, r: 1)).0, .contained)
        XCTAssertEqual(Rings.intersect(a, a).0, .coincident)
        XCTAssertEqual(Rings.pairwise([a, b, Rings.Circle(cx: 4, cy: 3, r: 1)]).count, 6)
        // Three rings through (4, 3): the one common point.
        let c = Rings.Circle(cx: 4, cy: 8, r: 5)
        let common = Rings.common([a, b, c], tolerance: 1e-6)
        XCTAssertEqual(common.count, 1)
        XCTAssertEqual(common.first?.y ?? 0, 3, accuracy: 1e-9)
    }

    func testMarksAndCreateCommand() throws {
        let box = Rings.markBox(PathPoint(x: 100, y: 50))
        XCTAssertEqual(box, Rect(x: 88, y: 38, width: 24, height: 24))
        let cmd = encodeDict(LessonCommand.createObject(commandId: "c", objectId: "mark_1", kind: .mark, box: box))
        let object = cmd["object"] as! [String: Any]
        XCTAssertEqual(object["kind"] as? String, "mark")
        XCTAssertEqual(object["width"] as? Double, 24)

        var s = CanvasState()
        s.submit(.init(commandId: "c", objectId: "mark_1", op: .create, baseRevision: 0, patch: ObjectPatch(x: 88, y: 38, width: 24, height: 24, text: ""), kind: .mark))
        XCTAssertEqual(s.visible.map(\.id), ["mark_1"], "a new mark shows before the host answers")
        XCTAssertEqual(s.visible.first?.revision, 0)
        s.drop(commandId: "c")
        XCTAssertTrue(s.visible.isEmpty)
    }
}
