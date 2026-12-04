import XCTest

/// Phase 2 happy path against a running demo host: a GPS question makes the tutor draw rings; on the phone's canvas,
/// select a ring, relabel it, and see the committed label. Same environment as PairAndChatUITests; skipped without it.
@MainActor
final class CanvasUITests: XCTestCase {
    func testSelectAndRelabelATutorRing() throws {
        let env = ProcessInfo.processInfo.environment
        guard let host = env["LEARNT_UITEST_HOST"], let code = env["LEARNT_UITEST_CANVAS_CODE"] else {
            throw XCTSkip("Set LEARNT_UITEST_HOST and LEARNT_UITEST_CANVAS_CODE to run against a host.")
        }
        let app = XCUIApplication()
        app.launchArguments = ["-learntResetPairing", "-learntPairHost", host, "-learntPairCode", code]
        app.launch()

        let question = app.textFields["home-question"]
        XCTAssertTrue(question.waitForExistence(timeout: 15))
        question.tap()
        question.typeText("How does GPS use distance rings?")
        app.buttons["home-start"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["tutor-message"].firstMatch.waitForExistence(timeout: 60))

        app.buttons["Canvas"].tap()
        let ring = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'canvas-object-gps-ring-a'")).firstMatch
        XCTAssertTrue(ring.waitForExistence(timeout: 10), "the tutor's ring is on the canvas")
        XCTAssertTrue(ring.label.contains("made by the tutor"))
        ring.tap()

        let edit = app.buttons["canvas-edit-label"]
        XCTAssertTrue(edit.waitForExistence(timeout: 5), "selecting shows the selection bar")
        edit.tap()
        let clear = app.descendants(matching: .any)["label-clear"].firstMatch
        XCTAssertTrue(clear.waitForExistence(timeout: 5), "the label editor opens")
        clear.tap()
        let field = app.textFields["label-field"]
        field.tap()
        field.typeText("Distance to A")
        app.buttons["label-save"].tap()

        let deadline = Date().addingTimeInterval(10)
        while !ring.label.contains("Distance to A"), Date() < deadline { usleep(200_000) }
        XCTAssertTrue(ring.label.contains("Distance to A"), "the committed label shows: \(ring.label)")
    }
}
