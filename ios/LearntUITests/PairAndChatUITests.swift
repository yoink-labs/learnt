import XCTest

/// Phase 1 happy path against a running host (demo tutor): pair with a code, start a lesson from Home, see the
/// streamed reply commit, leave a draft and find it on Home's Continue card.
///
/// Needs a host and a fresh pairing code, passed through the test runner's environment:
///   node host/dist/learnt.mjs --no-open --print-pairing   # prints "Phone pairing code …: XXXX-XXXX"
///   TEST_RUNNER_LEARNT_UITEST_HOST=http://127.0.0.1:8765 TEST_RUNNER_LEARNT_UITEST_CODE=XXXX-XXXX xcodebuild test …
/// Skipped without them (CI runs the unit tests only).
final class PairAndChatUITests: XCTestCase {
    func testPairAskAndResume() throws {
        let env = ProcessInfo.processInfo.environment
        guard let host = env["LEARNT_UITEST_HOST"], let code = env["LEARNT_UITEST_CODE"] else {
            throw XCTSkip("Set LEARNT_UITEST_HOST and LEARNT_UITEST_CODE to run against a host.")
        }
        let app = XCUIApplication()
        app.launchArguments = ["-learntResetPairing", "-learntPairHost", host, "-learntPairCode", code]
        app.launch()

        let question = app.textFields["home-question"]
        XCTAssertTrue(question.waitForExistence(timeout: 15), "paired and on Home")
        question.tap()
        question.typeText("Why is the sky blue?")
        app.buttons["home-start"].tap()

        XCTAssertTrue(app.staticTexts["learner-message"].firstMatch.waitForExistence(timeout: 10) ||
                      app.otherElements["learner-message"].firstMatch.waitForExistence(timeout: 1))
        let reply = app.descendants(matching: .any)["tutor-message"].firstMatch
        XCTAssertTrue(reply.waitForExistence(timeout: 60), "the committed reply replaced the preview")
        XCTAssertFalse(app.descendants(matching: .any)["tutor-provisional"].exists)

        let composer = app.textFields["composer"]
        composer.tap()
        composer.typeText("Is it the same at sunset")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        let draft = app.descendants(matching: .any)["continue-draft"].firstMatch
        XCTAssertTrue(draft.waitForExistence(timeout: 10), "Continue shows the unsent draft")
        app.buttons["continue-button"].tap()
        XCTAssertTrue(composer.waitForExistence(timeout: 10))
        XCTAssertEqual(composer.value as? String, "Is it the same at sunset")
    }
}
