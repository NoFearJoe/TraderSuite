package com.mesterra.tradersuite.features.ui

import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ShowChart
import androidx.compose.material.icons.filled.AccountBalance
import androidx.compose.material.icons.filled.Construction
import androidx.compose.material.icons.filled.ScatterPlot
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.sp
import androidx.navigation.NavController
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.navigation
import androidx.navigation.compose.rememberNavController
import androidx.navigation.toRoute
import com.mesterra.tradersuite.exchange.ExchangeID
import com.mesterra.tradersuite.features.log
import com.mesterra.tradersuite.features.AnalyticsProperty
import com.mesterra.tradersuite.features.AnalyticsEvent
import com.mesterra.tradersuite.features.AppEnvironment
import com.mesterra.tradersuite.features.AppTab
import com.mesterra.tradersuite.features.BondDetail
import com.mesterra.tradersuite.features.InstrumentDetail
import com.mesterra.tradersuite.features.JournalPeriod
import com.mesterra.tradersuite.features.LocalAppEnvironment
import com.mesterra.tradersuite.features.R
import com.mesterra.tradersuite.persistence.DepositAssetClass
import java.time.Instant
import java.util.UUID
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable data object FuturesGraph
@Serializable data object HomeRoute
@Serializable data object DepositsRoute
@Serializable data object BondsGraph
@Serializable data object BondsHomeRoute
@Serializable data class BondCardRoute(val detailJson: String)
@Serializable data class PortfolioRoute(val id: String)
@Serializable data class PortfolioCalendarRoute(val id: String)
@Serializable data class LadderRoute(val portfolioID: String)
@Serializable data class StrategyRoute(val portfolioID: String, val kindRaw: String)
@Serializable data class StrategyCreateRoute(val exchange: String)
@Serializable data object OptionsGraph
@Serializable data object OptionsHomeRoute
@Serializable data class OptionChainRoute(val family: String, val displayName: String, val exchange: String)
@Serializable data class OptionCardRoute(val inputJson: String, val exchange: String)
@Serializable data class OptionStrategyEditorRoute(val id: String, val exchange: String)
@Serializable data class OptionDepositsRoute(val exchange: String)
@Serializable data object SettingsRoute
@Serializable data class PnlChartRoute(val period: String)

/** The route form of an [InstrumentDetail]. */
@Serializable
data class InstrumentArgs(
    val exchange: String,
    val family: String,
    val symbol: String,
    val expirationMillis: Long?,
    val iconUrl: String?,
) {
    fun toDetail() = InstrumentDetail(
        ExchangeID.fromRawValue(exchange) ?: ExchangeID.CME,
        family,
        symbol,
        expirationMillis?.let(Instant::ofEpochMilli),
        iconUrl,
    )
}

@Serializable
data class InfoRoute(val exchange: String, val family: String, val symbol: String, val expirationMillis: Long?, val iconUrl: String?) {
    val detail get() = InstrumentArgs(exchange, family, symbol, expirationMillis, iconUrl).toDetail()
}

@Serializable
data class LotCalcRoute(val exchange: String, val family: String, val symbol: String, val expirationMillis: Long?, val iconUrl: String?) {
    val detail get() = InstrumentArgs(exchange, family, symbol, expirationMillis, iconUrl).toDetail()
}

@Serializable
data class AveragingRoute(val exchange: String, val family: String, val symbol: String, val expirationMillis: Long?, val iconUrl: String?) {
    val detail get() = InstrumentArgs(exchange, family, symbol, expirationMillis, iconUrl).toDetail()
}

fun NavController.openInfo(d: InstrumentDetail) =
    navigate(InfoRoute(d.exchange.rawValue, d.family, d.symbol, d.expiration?.toEpochMilli(), d.iconUrl))

fun NavController.openLotCalc(d: InstrumentDetail) =
    navigate(LotCalcRoute(d.exchange.rawValue, d.family, d.symbol, d.expiration?.toEpochMilli(), d.iconUrl))

/** A bond's whole snapshot travels with the route: the card opens before the bond is tracked. */
fun NavController.openBondCard(detail: BondDetail) =
    navigate(BondCardRoute(Json.encodeToString(detail)))

fun NavController.openAveraging(d: InstrumentDetail) =
    navigate(AveragingRoute(d.exchange.rawValue, d.family, d.symbol, d.expiration?.toEpochMilli(), d.iconUrl))

private val AppTab.route: Any
    get() = when (this) {
        AppTab.FUTURES -> FuturesGraph
        AppTab.BONDS -> BondsGraph
        AppTab.OPTIONS -> OptionsGraph
        AppTab.SETTINGS -> SettingsRoute
    }

internal val AppTab.icon: ImageVector
    get() = when (this) {
        AppTab.FUTURES -> Icons.AutoMirrored.Filled.ShowChart
        AppTab.BONDS -> Icons.Filled.AccountBalance
        AppTab.OPTIONS -> Icons.Filled.ScatterPlot
        AppTab.SETTINGS -> Icons.Filled.Settings
    }

private val AppTab.title: Int
    get() = when (this) {
        AppTab.FUTURES -> R.string.tab_futures
        AppTab.BONDS -> R.string.tab_bonds
        AppTab.OPTIONS -> R.string.tab_options
        AppTab.SETTINGS -> R.string.settings_title
    }

private const val ONBOARDING_KEY = "onboarding.completed"

/** The app's root: one tab per asset class plus Settings, each with its own back stack. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TraderSuiteRoot(env: AppEnvironment) {
    val colors = if (isSystemInDarkTheme()) darkColorScheme() else lightColorScheme()
    MaterialTheme(colorScheme = colors) {
        CompositionLocalProvider(LocalAppEnvironment provides env) {
            var onboarded by remember { mutableStateOf(env.preferences.getString(ONBOARDING_KEY) == "1") }
            if (!onboarded) {
                OnboardingScreen {
                    env.preferences.putString(ONBOARDING_KEY, "1")
                    onboarded = true
                    env.analytics.log(AnalyticsEvent.ONBOARDING_COMPLETED)
                }
                return@CompositionLocalProvider
            }
            val nav = rememberNavController()
            Scaffold(
                bottomBar = {
                    // The calculators fit above the keyboard only without the tab bar.
                    if (!WindowInsets.isImeVisible) {
                        NavigationBar {
                            AppTab.entries.forEach { tab ->
                                NavigationBarItem(
                                    selected = env.router.selectedTab == tab,
                                    icon = { Icon(tab.icon, contentDescription = null) },
                                    // One line that shrinks: on a 320 dp screen "Impostazioni" otherwise breaks before its last letter.
                                    label = { Text(stringResource(tab.title), maxLines = 1, softWrap = false, autoSize = TextAutoSize.StepBased(minFontSize = 8.sp, maxFontSize = LocalTextStyle.current.fontSize)) },
                                    onClick = {
                                        env.router.selectedTab = tab
                                        env.analytics.log(AnalyticsEvent.TAB_SELECTED, mapOf(AnalyticsProperty.TAB to tab.rawValue))
                                        nav.navigate(tab.route) {
                                            popUpTo(nav.graph.findStartDestination().id) { saveState = true }
                                            launchSingleTop = true
                                            restoreState = true
                                        }
                                    },
                                )
                            }
                        }
                    }
                },
            ) { padding ->
                NavHost(
                    navController = nav,
                    startDestination = env.router.selectedTab.route,
                    modifier = Modifier.padding(padding).consumeWindowInsets(padding),
                    enterTransition = { EnterTransition.None },
                    exitTransition = { ExitTransition.None },
                ) {
                    navigation<FuturesGraph>(startDestination = HomeRoute) {
                        composable<HomeRoute> { HomeScreen(nav) }
                        composable<DepositsRoute> { DepositsScreen(nav) }
                        composable<InfoRoute> { InstrumentInfoScreen(it.toRoute<InfoRoute>().detail, nav) }
                        composable<LotCalcRoute> { LotCalcScreen(it.toRoute<LotCalcRoute>().detail, nav) }
                        composable<PnlChartRoute> {
                            PnlChartScreen(JournalPeriod.valueOf(it.toRoute<PnlChartRoute>().period), nav)
                        }
                        composable<AveragingRoute> { AveragingScreen(it.toRoute<AveragingRoute>().detail, nav) }
                    }
                    navigation<BondsGraph>(startDestination = BondsHomeRoute) {
                        composable<BondsHomeRoute> { BondsScreen(nav) }
                        composable<BondCardRoute> {
                            BondCardScreen(Json.decodeFromString(it.toRoute<BondCardRoute>().detailJson), nav)
                        }
                        composable<PortfolioRoute> { PortfolioScreen(UUID.fromString(it.toRoute<PortfolioRoute>().id), nav) }
                        composable<PortfolioCalendarRoute> {
                            PortfolioCalendarScreen(UUID.fromString(it.toRoute<PortfolioCalendarRoute>().id), nav)
                        }
                        composable<LadderRoute> { LadderEditorScreen(UUID.fromString(it.toRoute<LadderRoute>().portfolioID), nav) }
                        composable<StrategyRoute> {
                            val route = it.toRoute<StrategyRoute>()
                            BondStrategyEditorScreen(UUID.fromString(route.portfolioID), route.kindRaw, nav)
                        }
                        composable<StrategyCreateRoute> {
                            StrategyCreateScreen(
                                ExchangeID.fromRawValue(it.toRoute<StrategyCreateRoute>().exchange) ?: ExchangeID.CME,
                                nav,
                            )
                        }
                    }
                    navigation<OptionsGraph>(startDestination = OptionsHomeRoute) {
                        composable<OptionsHomeRoute> { OptionsScreen(nav, it) }
                        composable<OptionChainRoute> {
                            val route = it.toRoute<OptionChainRoute>()
                            OptionChainScreen(route.family, route.displayName, optionExchange(route.exchange), nav, it)
                        }
                        composable<OptionCardRoute> {
                            val route = it.toRoute<OptionCardRoute>()
                            OptionCardScreen(Json.decodeFromString(route.inputJson), optionExchange(route.exchange), nav)
                        }
                        composable<OptionStrategyEditorRoute> {
                            val route = it.toRoute<OptionStrategyEditorRoute>()
                            OptionStrategyEditorScreen(UUID.fromString(route.id), optionExchange(route.exchange), nav, it)
                        }
                        composable<OptionDepositsRoute> {
                            val env = LocalAppEnvironment.current
                            DepositsScreen(
                                nav,
                                DepositAssetClass.OPTIONS,
                                optionExchange(it.toRoute<OptionDepositsRoute>().exchange),
                                env.availableExchanges.filter { id -> env.registry.optionChainProvider(id) != null },
                            )
                        }
                    }
                    composable<SettingsRoute> { SettingsScreen() }
                }
            }
        }
    }
}

private fun optionExchange(raw: String): ExchangeID = ExchangeID.fromRawValue(raw) ?: ExchangeID.CME

