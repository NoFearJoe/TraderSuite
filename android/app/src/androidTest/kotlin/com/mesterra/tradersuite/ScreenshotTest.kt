package com.mesterra.tradersuite

import android.content.Intent
import android.graphics.Bitmap
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.mesterra.tradersuite.features.ScreenshotDemo
import java.io.File
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Captures the Google Play screenshot set for one language: the same nine shots as iOS's
 * `ScreenshotUITests.swift`. The language comes from the per-app locale `scripts/screenshots.sh` sets
 * before the run; the app seeds matching demo data on launch ([ScreenshotDemo]).
 *
 * The app is relaunched once per tab instead of tapping the tab bar, as on iOS, so every capture starts
 * from the same navigation state. Shots land in the app's `files/screenshots/NN_name.png`; the script
 * pulls them out with `run-as`.
 */
@RunWith(AndroidJUnit4::class)
class ScreenshotTest {
    @get:Rule
    val rule = createEmptyComposeRule()

    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val output = File(instrumentation.targetContext.filesDir, "screenshots").apply {
        deleteRecursively()
        mkdirs()
    }

    @Test
    fun captureScreenshots() {
        captureFuturesTab()
        captureBondsTab()
        captureOptionsTab()
    }

    // Futures (01–04)

    private fun captureFuturesTab() = launch("futures") { scenario ->
        // 1: the watchlist
        val calc = await(tag("watchlistRow.calc"))
        capture("01_watchlist")

        // 2: the position sizing calculator, its result pre-filled
        calc.performClick()
        settle(2_000)
        capture("02_position_sizing")
        back(scenario)

        // 3: the averaging calculator
        await(tag("watchlistRow.averaging")).performClick()
        settle(2_000)
        capture("03_averaging")
        back(scenario)

        // 4: the trade journal (the futures tab's second segment)
        await(tag("futures.segment.journal")).performClick()
        settle(2_000)
        capture("04_journal")
    }

    // Bonds (05–06)

    private fun captureBondsTab() = launch("bonds") {
        // 5: the bond portfolio with its pinned strategy cell
        await(tagPrefix("portfolios.row.")).performClick()
        await(tag("portfolio.strategyCell.bullet"))
        await(tag("portfolio.calendar"))
        settle(1_000)
        capture("05_bond_portfolio")

        // 6: the payment calendar (month grid)
        rule.onNode(tag("portfolio.calendar"), useUnmergedTree = true).performClick()
        await(tag("portfolio.viewMode"))
        settle(1_000)
        capture("06_payment_calendar")
    }

    // Options (07–09)

    private fun captureOptionsTab() = launch("options") { scenario ->
        // 7: the gold option chain, the ATM strike highlighted by the autofilled price
        await(tagPrefix("optionFamily.")).performClick()
        val hero = await(tag("optionCell.${ScreenshotDemo.HERO_OPTION_SYMBOL}"))
        settle(2_000) // the underlying price autofill
        capture("07_option_chain")

        // 8: the gold call's card, scrolled to the valuation section
        hero.performClick()
        await(tag("optionCard.model"))
        settle(500)
        scrollIntoFrame("optionCard.scroll", "optionCard.model", 0.3f)
        settle(1_000)
        capture("08_option_card")
        back(scenario) // chain
        back(scenario) // board

        // 9: the saved bull spread with its payoff chart
        await(tag("options.segment.strategies")).performClick()
        await(tagPrefix("strategyRow.")).performClick()
        await(tag("strategyEditor.payoff"))
        settle(2_000) // chain load + chart
        scrollIntoFrame("strategyEditor.scroll", "strategyEditor.payoff", 0.45f)
        settle(1_000)
        capture("09_option_strategy")
    }

    // Helpers

    private fun launch(tab: String, body: (ActivityScenario<MainActivity>) -> Unit) {
        val intent = Intent(instrumentation.targetContext, MainActivity::class.java)
            .putExtra(ScreenshotDemo.EXTRA_ENABLED, true)
            .putExtra(ScreenshotDemo.EXTRA_TAB, tab)
        ActivityScenario.launch<MainActivity>(intent).use(body)
    }

    private fun tag(tag: String) = hasTestTag(tag)

    /** Rows carry ids in their tags: match the first one by prefix. */
    private fun tagPrefix(prefix: String) = SemanticsMatcher("testTag starts with $prefix") {
        it.config.getOrNull(SemanticsProperties.TestTag)?.startsWith(prefix) == true
    }

    private fun await(matcher: SemanticsMatcher, timeoutMillis: Long = 20_000): SemanticsNodeInteraction {
        rule.waitUntil(timeoutMillis) { rule.onAllNodes(matcher, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        return rule.onAllNodes(matcher, useUnmergedTree = true)[0]
    }

    /** Compose idles before async loads land: give them a moment, as the iOS test's sleeps do. */
    private fun settle(millis: Long) {
        rule.waitForIdle()
        Thread.sleep(millis)
        rule.waitForIdle()
    }

    /**
     * Scroll [scrollerTag] so [anchorTag] starts at [fraction] of its height from the top, as the iOS
     * shots frame the option card's valuation and the strategy's payoff chart.
     */
    private fun scrollIntoFrame(scrollerTag: String, anchorTag: String, fraction: Float) {
        val anchor = rule.onNode(tag(anchorTag), useUnmergedTree = true)
        // Bounds are clipped to the viewport: bring the anchor on screen before measuring it.
        anchor.performScrollTo()
        rule.waitForIdle()
        val scroller = rule.onNode(tag(scrollerTag))
        val viewport = scroller.fetchSemanticsNode().boundsInRoot
        val top = anchor.fetchSemanticsNode().boundsInRoot.top
        val target = viewport.top + viewport.height * fraction
        if (top > target) scroller.performSemanticsAction(SemanticsActions.ScrollBy) { it(0f, top - target) }
        rule.waitForIdle()
    }

    private fun back(scenario: ActivityScenario<MainActivity>) {
        scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }
        settle(1_000)
    }

    /** The whole screen with the status and navigation bars, which the script puts into demo mode. */
    private fun capture(name: String) {
        rule.waitForIdle()
        val bitmap = instrumentation.uiAutomation.takeScreenshot() ?: error("screenshot $name failed")
        // Google Play wants PNGs without alpha: an opaque bitmap is encoded as plain RGB.
        bitmap.setHasAlpha(false)
        File(output, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
