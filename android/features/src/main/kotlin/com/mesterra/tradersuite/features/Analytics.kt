package com.mesterra.tradersuite.features

import androidx.compose.runtime.Composable
import androidx.lifecycle.compose.LifecycleResumeEffect

/**
 * Seam over the analytics backend (AppMetrica, wired in `:app`), so screens and view models report
 * usage without depending on the SDK, and tests run with [NoopAnalytics]. Fire-and-forget: callers
 * never wait for it or handle failures.
 *
 * The catalog below mirrors iOS's `AnalyticsEvents.swift` name for name, so both platforms land in
 * the same funnels. Add an event on both, and remember the privacy policy lists what is sent.
 */
fun interface AnalyticsReporting {
    fun report(event: String, parameters: Map<String, String>)
}

fun AnalyticsReporting.log(event: AnalyticsEvent, parameters: Map<AnalyticsProperty, String> = emptyMap()) =
    report(event.rawValue, parameters.mapKeys { it.key.rawValue })

fun AnalyticsReporting.screen(screen: AnalyticsScreen) =
    report(AnalyticsEvent.SCREEN_VIEW.rawValue, mapOf(AnalyticsProperty.SCREEN.rawValue to screen.rawValue))

val NoopAnalytics = AnalyticsReporting { _, _ -> }

/**
 * Reports a `screen_view` each time the screen comes to the front: on opening, on coming back to it,
 * and on returning to the app (iOS's onAppear skips that last one). Keyed to the lifecycle, not to
 * composition, because navigation may compose a destination twice on its first visit.
 */
@Composable
fun TrackScreen(screen: AnalyticsScreen) {
    val analytics = LocalAppEnvironment.current.analytics
    LifecycleResumeEffect(screen) {
        analytics.screen(screen)
        onPauseOrDispose {}
    }
}

/** A user-facing screen, reported via the `screen_view` event. */
enum class AnalyticsScreen(val rawValue: String) {
    HOME("home"),
    BONDS("bonds"),
    BOND_DETAIL("bond_detail"),
    BOND_PORTFOLIO("bond_portfolio"),
    BOND_CALENDAR("bond_calendar"),
    BOND_LADDER_EDITOR("bond_ladder_editor"),
    BOND_STRATEGY_EDITOR("bond_strategy_editor"),
    OPTIONS("options"),
    OPTION_CHAIN("option_chain"),
    OPTION_CARD("option_card"),
    OPTION_CARD_INFO("option_card_info"),
    OPTION_STRATEGY_EDITOR("option_strategy_editor"),
    INSTRUMENT_INFO("instrument_info"),
    LOT_CALC("lot_calc"),
    AVERAGING("averaging"),
    DEPOSITS("deposits"),
    JOURNAL("journal"),
    PNL_CHART("pnl_chart"),
    SETTINGS("settings"),
    PAYWALL("paywall"),
    ONBOARDING("onboarding"),
    NOTIFICATION_SETUP("notification_setup"),
}

/** Every analytics event the app reports. */
enum class AnalyticsEvent(val rawValue: String) {
    /** A screen was shown. Carries SCREEN. */
    SCREEN_VIEW("screen_view"),
    ONBOARDING_COMPLETED("onboarding_completed"),
    TAB_SELECTED("tab_selected"), // TAB
    EXCHANGE_SELECTED("exchange_selected"), // EXCHANGE
    INSTRUMENT_ADDED("instrument_added"), // EXCHANGE FAMILY SYMBOL SOURCE
    INSTRUMENT_REMOVED("instrument_removed"), // EXCHANGE SYMBOL
    WATCHLIST_REORDERED("watchlist_reordered"), // EXCHANGE
    CONTRACT_ROLLED_OVER("contract_rolled_over"), // COUNT
    RISK_SELECTED("risk_selected"), // SCREEN EXCHANGE RISK_PERCENT IS_PRESET
    POSITION_CALCULATED("position_calculated"), // EXCHANGE SYMBOL RISK_PERCENT LOTS LIMITED_BY_MARGIN
    AVERAGING_CALCULATED("averaging_calculated"), // EXCHANGE SYMBOL LOTS
    DEPOSIT_SELECTED("deposit_selected"), // EXCHANGE
    DEPOSIT_CREATED("deposit_created"), // EXCHANGE
    DEPOSIT_DELETED("deposit_deleted"), // EXCHANGE
    TRADE_SAVED("trade_saved"), // EXCHANGE SYMBOL LOTS
    TRADE_CLOSED("trade_closed"), // EXCHANGE SYMBOL
    TRADE_DELETED("trade_deleted"), // EXCHANGE
    NOTIFICATION_CONFIGURED("notification_configured"), // EXCHANGE ENABLED LEAD_DAYS
    PAYWALL_SHOWN("paywall_shown"), // SOURCE
    PAYWALL_BLOCKED("paywall_blocked"), // FEATURE: a free-tier cap was hit
    SUBSCRIPTION_ACTIVATED("subscription_activated"),
    APP_SHARED("app_shared"),
    APP_RATED("app_rated"),
    SUPPORT_CONTACTED("support_contacted"),
}

/** Every parameter key attached to an event. Values are sent as strings. */
enum class AnalyticsProperty(val rawValue: String) {
    SCREEN("screen"),
    TAB("tab"),
    EXCHANGE("exchange"),
    FAMILY("family"),
    SYMBOL("symbol"),
    SOURCE("source"),
    RISK_PERCENT("risk_percent"),
    IS_PRESET("is_preset"),
    LOTS("lots"),
    LIMITED_BY_MARGIN("limited_by_margin"),
    ENABLED("enabled"),
    LEAD_DAYS("lead_days"),
    FEATURE("feature"),
    COUNT("count"),
}

/** Stable values for SOURCE, so funnels group cleanly. */
enum class AnalyticsSource(val rawValue: String) {
    SEARCH("search"),
    BOND_SEARCH("bond_search"),
    BOND_CARD("bond_card"),
    INSTRUMENT_INFO("instrument_info"),
    SETTINGS("settings"),
    PRO_GATE("pro_gate"),
}

/** Stable values for FEATURE on `paywall_blocked`. */
enum class AnalyticsFeature(val rawValue: String) {
    DEPOSITS("deposits"),
    PNL_CHART("pnl_chart"),
    BOND_PORTFOLIOS("bond_portfolios"),
    STRATEGIES("strategies"),
    OPTION_STRATEGIES("option_strategies"),
}

/** Shorthand for the many events that only name their exchange. */
fun AnalyticsReporting.logExchange(event: AnalyticsEvent, exchangeRaw: String) =
    log(event, mapOf(AnalyticsProperty.EXCHANGE to exchangeRaw))

/** A free-tier cap was hit at [feature]. */
fun AnalyticsReporting.blocked(feature: AnalyticsFeature) =
    log(AnalyticsEvent.PAYWALL_BLOCKED, mapOf(AnalyticsProperty.FEATURE to feature.rawValue))
