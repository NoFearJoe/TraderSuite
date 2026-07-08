import XCTest

/// Captures the App Store screenshot set for one language. The language/region
/// is chosen by the test runner via `xcodebuild -testLanguage/-testRegion`
/// (see `scripts/screenshots.sh`); the app seeds matching demo data on launch —
/// every language showcases its region's exchanges (RU = MOEX, DE/FR/IT =
/// EUREX + US options, EN = CME).
///
/// The app is relaunched once per tab (`-UITestTab`) instead of tapping the
/// tab bar — tab bars render differently on iPad and the relaunch keeps every
/// capture's navigation state deterministic.
///
/// Each shot is attached to the test result with a stable name (`01_…`, `02_…`)
/// and `.keepAlways` lifetime; the script exports and renames them afterwards.
final class ScreenshotUITests: XCTestCase {

    /// The seeded gold call's uniform symbol (`DemoCatalog.heroOptionSymbol`).
    private static let heroOption = "DEMO-GOLD-HERO"

    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    @MainActor
    func testCaptureScreenshots() {
        captureFuturesTab()
        captureBondsTab()
        captureOptionsTab()
    }

    // MARK: - Futures (01–04)

    @MainActor
    private func captureFuturesTab() {
        let app = launch(tab: "futures")

        // 1 — Watchlist
        let firstCalc = app.buttons["watchlistRow.calc"].firstMatch
        XCTAssertTrue(firstCalc.waitForExistence(timeout: 20), "watchlist did not load")
        capture(app, "01_watchlist")

        // 2 — Position sizing calculator (pre-filled result)
        firstCalc.tap()
        XCTAssertTrue(app.navigationBars.buttons.firstMatch.waitForExistence(timeout: 10))
        sleep(2)
        capture(app, "02_position_sizing")
        goBack(app)

        // 3 — Averaging calculator
        let firstAveraging = app.buttons["watchlistRow.averaging"].firstMatch
        XCTAssertTrue(firstAveraging.waitForExistence(timeout: 10))
        firstAveraging.tap()
        XCTAssertTrue(app.navigationBars.buttons.firstMatch.waitForExistence(timeout: 10))
        sleep(2)
        capture(app, "03_averaging")
        goBack(app)

        // 4 — Trade journal (the futures tab's second segment)
        selectSegment(app, id: "futures.segment", index: 1)
        sleep(2)
        capture(app, "04_journal")

        app.terminate()
    }

    // MARK: - Bonds (05–06)

    @MainActor
    private func captureBondsTab() {
        let app = launch(tab: "bonds")

        // 5 — Bond portfolio with the pinned strategy cell
        let portfolioRow = button(app, prefix: "portfolios.row.")
        XCTAssertTrue(portfolioRow.waitForExistence(timeout: 20), "portfolio list did not load")
        portfolioRow.tap()
        let strategyCell = app.buttons["portfolio.strategyCell.bullet"]
        XCTAssertTrue(strategyCell.waitForExistence(timeout: 10), "portfolio did not open")
        sleep(1)
        capture(app, "05_bond_portfolio")

        // 6 — Payment calendar (month grid)
        let calendarButton = app.buttons["portfolio.calendar"]
        XCTAssertTrue(calendarButton.waitForExistence(timeout: 10))
        calendarButton.tap()
        XCTAssertTrue(app.otherElements["portfolio.viewMode"].waitForExistence(timeout: 10)
                      || app.buttons["portfolio.viewMode"].waitForExistence(timeout: 2)
                      || app.segmentedControls["portfolio.viewMode"].waitForExistence(timeout: 2))
        sleep(1)
        capture(app, "06_payment_calendar")

        app.terminate()
    }

    // MARK: - Options (07–09)

    @MainActor
    private func captureOptionsTab() {
        let app = launch(tab: "options")

        // 7 — The gold option chain (ATM strike highlighted by the autofilled price)
        let goldRow = button(app, prefix: "optionFamily.")
        XCTAssertTrue(goldRow.waitForExistence(timeout: 20), "options board did not load")
        goldRow.tap()
        let heroCell = app.buttons["optionCell.\(Self.heroOption)"]
        XCTAssertTrue(heroCell.waitForExistence(timeout: 15), "option chain did not load")
        sleep(2)   // let the underlying price autofill land
        capture(app, "07_option_chain")

        // 8 — The gold call's card, scrolled to the valuation ("Оценка") section.
        // Form rows are lazy: the anchor enters the accessibility tree only
        // once scrolled on screen, so swipe first and wait after each swipe.
        heroCell.tap()
        XCTAssertTrue(
            app.textFields["optionCard.premium"].waitForExistence(timeout: 10),
            "option card did not open"
        )
        sleep(1)
        let anchor = app.descendants(matching: .any)
            .matching(identifier: "optionCard.model").firstMatch
        var swipes = 0
        while !anchor.exists && swipes < 5 {
            app.swipeUp()
            swipes += 1
            sleep(1)
        }
        XCTAssertTrue(anchor.exists, "option card did not compute the model section")
        sleep(1)
        capture(app, "08_option_card")
        goBack(app)   // chain
        goBack(app)   // board

        // 9 — The saved bull-spread strategy with its payoff chart
        selectSegment(app, id: "options.segment", index: 1)
        let strategyRow = button(app, prefix: "strategyRow.")
        XCTAssertTrue(strategyRow.waitForExistence(timeout: 10), "strategy list did not load")
        strategyRow.tap()
        sleep(3)   // chain load + chart render
        capture(app, "09_option_strategy")

        app.terminate()
    }

    // MARK: - Helpers

    @MainActor
    private func launch(tab: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += [
            "-UITestScreenshots", "1",
            "-UITestProUnlocked", "1",
            "-UITestTab", tab,
        ]
        app.launch()
        return app
    }

    /// First button whose identifier starts with `prefix` (rows carry UUIDs).
    @MainActor
    private func button(_ app: XCUIApplication, prefix: String) -> XCUIElement {
        app.buttons.matching(
            NSPredicate(format: "identifier BEGINSWITH %@", prefix)
        ).firstMatch
    }

    /// Tap the n-th segment of a SwiftUI segmented picker by identifier.
    @MainActor
    private func selectSegment(_ app: XCUIApplication, id: String, index: Int) {
        let picker = app.segmentedControls[id].exists
            ? app.segmentedControls[id]
            : app.segmentedControls.containing(
                NSPredicate(format: "identifier == %@", id)
              ).firstMatch
        XCTAssertTrue(picker.waitForExistence(timeout: 10), "segment picker \(id) not found")
        picker.buttons.element(boundBy: index).tap()
    }

    /// Full-screen, device-resolution screenshot (App Store wants the whole frame,
    /// including the status bar, which the script overrides to a clean 9:41).
    @MainActor
    private func capture(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    /// Pop the current screen via the navigation bar's leading (back) button.
    @MainActor
    private func goBack(_ app: XCUIApplication) {
        let back = app.navigationBars.buttons.element(boundBy: 0)
        if back.exists { back.tap() }
        sleep(1)
    }
}
