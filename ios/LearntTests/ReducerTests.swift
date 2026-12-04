import XCTest
@testable import learnt

/// The event reducer: the same cases as shared/test/reconcile.test.ts.
final class ReducerTests: XCTestCase {
    private func empty() -> LessonState { LessonState(lessonId: "lsn_01", title: "", sequence: 0) }

    func testReplayingTheFixtureEventsEqualsTheSnapshot() {
        var state = empty()
        for e in fixtureEvents() { XCTAssertTrue(state.apply(e)) }
        let snap = LessonState(snapshot: .fixture)
        XCTAssertEqual(state.sequence, snap.sequence)
        XCTAssertEqual(state.messages, snap.messages)
        XCTAssertEqual(state.orderedTurns.map(\.id), snap.orderedTurns.map(\.id))
        XCTAssertEqual(state.orderedTurns.map(\.status), snap.orderedTurns.map(\.status))
        XCTAssertEqual(state.turns["turn_02"]?.reason, "cancelled")
        XCTAssertEqual(state.title, snap.title)
    }

    func testAlreadyAppliedSequencesAreIgnored() {
        var state = LessonState(snapshot: .fixture)
        let before = state
        for e in fixtureEvents() { XCTAssertFalse(state.apply(e)) }
        XCTAssertEqual(state, before)
    }

    func testAGapAsksForASnapshot() {
        var state = empty()
        let events = fixtureEvents()
        state.apply(events[0])
        state.apply(events[2])
        XCTAssertTrue(state.needsSnapshot)
        XCTAssertEqual(state.sequence, 1)
    }

    func testEventsForAnotherLessonAreIgnored() {
        var state = LessonState(lessonId: "other", title: "", sequence: 0)
        XCTAssertFalse(state.apply(fixtureEvents()[0]))
    }

    func testCommittedReplyReplacesItsStreamingPreview() {
        var state = empty()
        let events = fixtureEvents()
        for e in events[0..<3] { state.apply(e) }
        XCTAssertTrue(state.apply(Delta(lessonId: "lsn_01", turnId: "turn_01", index: 0, text: "Angular")))
        XCTAssertTrue(state.apply(Delta(lessonId: "lsn_01", turnId: "turn_01", index: 2, text: "Angular momentum")))
        XCTAssertFalse(state.apply(Delta(lessonId: "lsn_01", turnId: "turn_01", index: 1, text: "Angular mo")), "older delta")
        XCTAssertEqual(state.timeline.last, .provisional(turnId: "turn_01", text: "Angular momentum"))
        XCTAssertEqual(state.activeTurn?.id, "turn_01")
        state.apply(events[3])
        XCTAssertNil(state.provisional["turn_01"])
        XCTAssertEqual(state.timeline.count, 2)
        guard case .message(let m) = state.timeline.last else { return XCTFail() }
        XCTAssertEqual(m.text, "Angular momentum is conserved.")
        XCTAssertFalse(state.apply(Delta(lessonId: "lsn_01", turnId: "turn_01", index: 9, text: "late")), "settled turn")
        XCTAssertNil(state.activeTurn)
    }

    func testInterruptedAndFailedTurnsShowANoticeAndAreRetryable() throws {
        var state = LessonState(snapshot: .fixture)
        guard case .status(let t) = state.timeline.last else { return XCTFail() }
        XCTAssertEqual(t.id, "turn_02")
        XCTAssertEqual(state.retryableTurn?.id, "turn_02")
        XCTAssertEqual(turnNotice(t).tone, .stopped)

        // A retry adds a turn for the same learner message and supersedes the notice.
        state.apply(event(8, "turn.started", ["turn": ["id": "turn_03", "lessonId": "lsn_01", "status": "streaming", "learnerMessageId": "msg_03", "adapter": "demo", "model": NSNull(), "createdAt": "x", "completedAt": NSNull()]]))
        XCTAssertEqual(state.timeline.last, .provisional(turnId: "turn_03", text: ""))
        XCTAssertNil(state.retryableTurn)
        XCTAssertEqual(state.messages.filter { $0.author == .learner }.count, 2, "Retry adds no learner message")

        let failed = try Fixture.decode(LessonEvent.self, Fixture.items("extraEvents")[0])
        var s2 = LessonState(snapshot: .fixture)
        s2.apply(failed)
        XCTAssertEqual(s2.turns["turn_03"]?.error?.recovery, .sign_in)
        guard case .status(let ft) = s2.timeline.last else { return XCTFail() }
        XCTAssertEqual(turnNotice(ft).tone, .failed)
        XCTAssertEqual(turnNotice(ft).recovery, .sign_in)
    }

    func testResetAsksForASnapshotAndUnknownEventsAdvance() throws {
        var state = LessonState(snapshot: .fixture)
        XCTAssertTrue(state.apply(ServerFrame.reset(lessonId: "lsn_01", reason: "x")))
        XCTAssertTrue(state.needsSnapshot)

        var s = LessonState(snapshot: .fixture)
        XCTAssertTrue(s.apply(event(8, "object.created", ["object": ["id": "o"]])))
        XCTAssertEqual(s.sequence, 8)
        XCTAssertEqual(s.otherEvents.map(\.type), ["object.created"])
    }

    func testLessonSyncKeepsAStreamingPreviewAcrossReload() {
        var sync = LessonSync(lessonId: "lsn_01")
        var snap = LessonSnapshot.fixture
        snap.turns[1].status = .streaming
        snap.turns[1].reason = nil
        sync.load(snap)
        XCTAssertEqual(sync.subscribeFrame, .subscribe(lessonId: "lsn_01", afterSequence: 7))
        _ = sync.receive(.delta(Delta(lessonId: "lsn_01", turnId: "turn_02", index: 3, text: "Partial")))
        sync.load(snap)
        XCTAssertEqual(sync.state?.provisional["turn_02"]?.text, "Partial")
        // A settled turn's preview is dropped on reload.
        sync.load(LessonSnapshot.fixture)
        XCTAssertNil(sync.state?.provisional["turn_02"])
        let out = sync.receive(.reset(lessonId: "lsn_01", reason: "ahead_of_host"))
        XCTAssertTrue(out.reload)
    }
}
