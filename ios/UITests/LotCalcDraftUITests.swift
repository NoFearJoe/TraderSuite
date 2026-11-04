import XCTest

/// Regression: the redesigned lot calculator must restore its inputs (the
/// `CalcKind.lot` draft) when the screen is left and reopened.
final class LotCalcDraftUITests: XCTestCase {

    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    @MainActor
    func testDraftRestoresOnReopen() {
        let app = XCUIApplication()
        app.launchArguments += [
            "-UITestScreenshots", "1",
            "-UITestProUnlocked", "1",
            "-UITestTab", "futures",
        ]
        app.launch()

        let calc = app.buttons["watchlistRow.calc"].firstMatch
        XCTAssertTrue(calc.waitForExistence(timeout: 20), "watchlist did not load")
        calc.tap()

        let entry = app.textFields["calc.entry"]
        XCTAssertTrue(entry.waitForExistence(timeout: 10), "calculator did not open")

        // Fresh, known inputs: drop the seeded draft, then type new prices.
        app.buttons["calc.clear"].tap()
        entry.tap()
        entry.typeText("92500")
        let stop = app.textFields["calc.stop"]
        stop.tap()
        stop.typeText("91300")

        // Leave the screen (saves the draft) and reopen it (restores).
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(calc.waitForExistence(timeout: 10))
        calc.tap()
        XCTAssertTrue(entry.waitForExistence(timeout: 10))

        XCTAssertEqual(entry.value as? String, "92500", "entry price was not restored")
        XCTAssertEqual(
            app.textFields["calc.stop"].value as? String, "91300",
            "stop price was not restored"
        )
    }
}
