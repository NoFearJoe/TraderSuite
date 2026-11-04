import XCTest

/// The onboarding flow: intro page first, the asset pages, the subscription
/// promo (left via "continue for free"), then the closing "which instrument
/// do you trade most?" question whose answer picks the tab the app lands on.
final class OnboardingUITests: XCTestCase {

    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    @MainActor
    func testInstrumentChoicePicksLandingTab() {
        let app = XCUIApplication()
        app.launchArguments += [
            "-UITestScreenshots", "1",
            "-UITestTab", "futures",
            // The argument domain beats the seed's "onboarding done" flag.
            "-onboarding.completed", "0",
        ]
        app.launch()

        let next = app.buttons["onboarding.primary"]
        XCTAssertTrue(next.waitForExistence(timeout: 20), "onboarding did not appear")
        capture("onboarding_intro")

        // Intro → futures → bonds → options → promo.
        let continueFree = app.buttons["onboarding.continueFree"]
        for _ in 0..<4 {
            XCTAssertFalse(continueFree.exists)
            next.tap()
            sleep(1)
        }
        XCTAssertTrue(continueFree.waitForExistence(timeout: 5), "promo page did not appear")
        capture("onboarding_promo")

        // Promo → question without buying.
        let bonds = app.buttons["onboarding.instrument.bonds"]
        continueFree.tap()
        XCTAssertTrue(bonds.waitForExistence(timeout: 5), "question page did not appear")
        XCTAssertFalse(next.isEnabled, "start must wait for an answer")
        bonds.tap()
        XCTAssertTrue(next.isEnabled)
        capture("onboarding_question")

        XCTAssertFalse(app.buttons["onboarding.skip"].exists, "the last page must not offer Skip")

        next.tap()
        XCTAssertTrue(app.segmentedControls["bonds.segment"].waitForExistence(timeout: 10),
                      "the bonds tab did not open after choosing bonds")
        XCTAssertFalse(app.segmentedControls["futures.segment"].exists)
        capture("landing_bonds")
    }

    /// "Пропустить" on any page jumps straight to the closing question.
    @MainActor
    func testSkipJumpsToQuestion() {
        let app = XCUIApplication()
        app.launchArguments += [
            "-UITestScreenshots", "1",
            "-UITestTab", "futures",
            "-onboarding.completed", "0",
        ]
        app.launch()

        let skip = app.buttons["onboarding.skip"]
        XCTAssertTrue(skip.waitForExistence(timeout: 20), "onboarding did not appear")
        skip.tap()

        XCTAssertTrue(app.buttons["onboarding.instrument.futures"].waitForExistence(timeout: 5),
                      "skip did not open the question page")
        XCTAssertFalse(skip.exists)
        XCTAssertFalse(app.buttons["onboarding.primary"].isEnabled)
    }

    @MainActor
    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
