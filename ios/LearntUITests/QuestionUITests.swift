import XCTest

/// Phase 3 happy path against a running demo host: the GPS question card in Chat, Mark on the canvas, mark both
/// crossings of rings A and B, Check my answer, see the graded result, and reopen the submitted attempt read-only.
@MainActor
final class QuestionUITests: XCTestCase {
    func testMarkTheCrossingsAndCheck() throws {
        let env = ProcessInfo.processInfo.environment
        guard let host = env["LEARNT_UITEST_HOST"], let code = env["LEARNT_UITEST_QUESTION_CODE"] else {
            throw XCTSkip("Set LEARNT_UITEST_HOST and LEARNT_UITEST_QUESTION_CODE to run against a host.")
        }
        let app = XCUIApplication()
        app.launchArguments = ["-learntResetPairing", "-learntPairHost", host, "-learntPairCode", code]
        app.launch()

        let question = app.textFields["home-question"]
        XCTAssertTrue(question.waitForExistence(timeout: 15))
        question.tap()
        question.typeText("How does GPS use satellites?")
        app.buttons["home-start"].tap()

        let mark = app.buttons["Mark on the canvas"]
        XCTAssertTrue(mark.waitForExistence(timeout: 60), "the question card shows in Chat")
        mark.tap()

        // Both crossings of rings A and B (named by their rings for VoiceOver).
        let crossings = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Satellite A and Satellite B cross'"))
        XCTAssertTrue(crossings.firstMatch.waitForExistence(timeout: 10))
        XCTAssertEqual(crossings.count, 2)
        for i in 0..<crossings.count { crossings.element(boundBy: i).tap(); usleep(600_000) }
        XCTAssertTrue(app.staticTexts["2 marks"].waitForExistence(timeout: 5))

        app.buttons["check-answer"].tap()
        let latest = app.descendants(matching: .any)["attempt-latest"]
        XCTAssertTrue(latest.waitForExistence(timeout: 10))
        XCTAssertTrue(latest.label.contains("Correct"), latest.label)

        app.buttons["Chat"].tap()
        let view = app.buttons["attempt-view-1"]
        XCTAssertTrue(view.waitForExistence(timeout: 5))
        view.tap()
        XCTAssertTrue(app.descendants(matching: .any)["attempt-canvas"].waitForExistence(timeout: 10), "the submitted canvas reopens read-only")
    }
}
