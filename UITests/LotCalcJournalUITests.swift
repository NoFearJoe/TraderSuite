import XCTest

/// The lot calculator's journal row: once the sizing is saved, the save
/// button gives way to "open journal" + "remove from journal"; removing
/// brings the save button back, and opening lands on the futures tab's
/// journal segment (popping the whole stack).
final class LotCalcJournalUITests: XCTestCase {

    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    @MainActor
    func testSavedTradeActions() {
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

        // The seeded draft yields a result, so the save button is on screen.
        let save = app.buttons["calc.saveTrade"]
        XCTAssertTrue(save.waitForExistence(timeout: 10), "save button missing")
        save.tap()

        let delete = app.buttons["calc.deleteTrade"]
        XCTAssertTrue(delete.waitForExistence(timeout: 5), "delete button missing after save")
        XCTAssertFalse(save.exists, "save button should be replaced once saved")
        capture("saved_actions")

        // Removing restores the save button; saving again restores the delete.
        delete.tap()
        XCTAssertTrue(save.waitForExistence(timeout: 5), "save button did not return after delete")
        XCTAssertFalse(delete.exists)
        save.tap()
        XCTAssertTrue(delete.waitForExistence(timeout: 5))
    }

    @MainActor
    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
