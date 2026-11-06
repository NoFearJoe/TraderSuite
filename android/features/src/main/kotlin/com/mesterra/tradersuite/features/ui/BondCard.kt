package com.mesterra.tradersuite.features.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.UnfoldMore
import androidx.compose.material.icons.outlined.StarOutline
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavController
import com.mesterra.tradersuite.core.bonds.YieldCompounding
import com.mesterra.tradersuite.features.blocked
import com.mesterra.tradersuite.features.logExchange
import com.mesterra.tradersuite.features.log
import com.mesterra.tradersuite.features.TrackScreen
import com.mesterra.tradersuite.features.AnalyticsFeature
import com.mesterra.tradersuite.features.AnalyticsSource
import com.mesterra.tradersuite.features.AnalyticsScreen
import com.mesterra.tradersuite.features.AnalyticsProperty
import com.mesterra.tradersuite.features.AnalyticsEvent
import com.mesterra.tradersuite.features.BondDetail
import com.mesterra.tradersuite.features.BondDetailViewModel
import com.mesterra.tradersuite.features.BondReliability
import com.mesterra.tradersuite.features.LocalAppEnvironment
import com.mesterra.tradersuite.features.R
import com.mesterra.tradersuite.features.formatDate
import com.mesterra.tradersuite.features.formatDecimal
import com.mesterra.tradersuite.features.formatMoney
import java.math.BigDecimal
import kotlinx.coroutines.launch

private val HUNDRED = BigDecimal(100)

/** A yield fraction for display: 0.15386… -> "15,39 %". */
private fun rate(fraction: BigDecimal): String = "${formatDecimal(fraction * HUNDRED)} %"

private fun signedRate(fraction: BigDecimal): String = (if (fraction.signum() >= 0) "+" else "−") + rate(fraction.abs())

/**
 * The bond card: reference data on top, then the user types the price and the card computes everything
 * from the cached schedule: yields, duration, after-tax result vs a deposit, coupon reinvestment.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BondCardScreen(initial: BondDetail, nav: NavController) {
    TrackScreen(AnalyticsScreen.BOND_DETAIL)
    val env = LocalAppEnvironment.current
    val model = viewModel(key = "bond-${initial.exchange}-${initial.symbol}") {
        BondDetailViewModel(initial, env.bonds, env.portfolios, env.registry, env.calcDrafts)
    }
    val scope = rememberCoroutineScope()
    var refreshing by remember { mutableStateOf(false) }
    val detail = model.detail
    val output = model.output()
    val money = { amount: BigDecimal -> formatMoney(amount, detail.currencyCode) }

    LaunchedEffect(Unit) { model.load() }
    LaunchedEffect(model.draft) { model.onInputsChanged() }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(detail.displayName, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                navigationIcon = {
                    IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.android_back)) }
                },
                actions = {
                    IconButton(onClick = {
                        scope.launch {
                            val tracked = model.toggleTracked()
                            env.analytics.log(
                                if (tracked) AnalyticsEvent.INSTRUMENT_ADDED else AnalyticsEvent.INSTRUMENT_REMOVED,
                                mapOf(
                                    AnalyticsProperty.EXCHANGE to detail.exchange.rawValue,
                                    AnalyticsProperty.SYMBOL to detail.symbol,
                                    AnalyticsProperty.SOURCE to AnalyticsSource.BOND_CARD.rawValue,
                                ),
                            )
                        }
                    }) {
                        Icon(
                            if (model.isTracked) Icons.Filled.Star else Icons.Outlined.StarOutline,
                            stringResource(if (model.isTracked) R.string.action_remove_from_watchlist else R.string.action_add_to_watchlist),
                            tint = if (model.isTracked) Color(0xFFFBC02D) else Color.Unspecified,
                        )
                    }
                },
            )
        },
    ) { padding ->
        PullToRefreshBox(
            isRefreshing = refreshing,
            onRefresh = {
                scope.launch {
                    refreshing = true
                    model.refresh()
                    refreshing = false
                }
            },
            modifier = Modifier.padding(padding).fillMaxSize().imePadding(),
        ) {
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                model.errorMessage?.let { ErrorText(it.resolve()) }

                SectionTitle(stringResource(R.string.bond_section_reference))
                ResultRow(stringResource(R.string.bond_face_value), money(detail.faceValue))
                detail.couponValue?.let { coupon ->
                    val percent = detail.couponPercent
                    ResultRow(stringResource(R.string.bond_coupon), if (percent != null) "${money(coupon)} (${formatDecimal(percent)} %)" else money(coupon))
                }
                detail.couponPeriodDays?.let { ResultRow(stringResource(R.string.bond_coupon_period), stringResource(R.string.bond_days_format, it)) }
                detail.nextCouponDate?.let { ResultRow(stringResource(R.string.bond_next_coupon), formatDate(it)) }
                detail.maturityDate?.let { ResultRow(stringResource(R.string.bond_maturity), formatDate(it)) }
                detail.offerDate?.let { ResultRow(stringResource(R.string.bond_offer), formatDate(it)) }
                BondReliability.stars(detail.listingLevel)?.let { stars ->
                    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(stringResource(R.string.bond_reliability), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f))
                        ReliabilityStars(stars)
                    }
                }

                SectionTitle(stringResource(R.string.bond_section_inputs))
                SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                    listOf(
                        BondDetailViewModel.PriceInputMode.MONEY to R.string.bond_price_mode_money,
                        BondDetailViewModel.PriceInputMode.PERCENT to R.string.bond_price_mode_percent,
                    ).forEachIndexed { index, (mode, title) ->
                        SegmentedButton(
                            selected = model.priceMode == mode,
                            onClick = { model.priceMode = mode },
                            shape = SegmentedButtonDefaults.itemShape(index, 2),
                        ) { Text(stringResource(title)) }
                    }
                }
                NumberField(
                    if (model.priceMode == BondDetailViewModel.PriceInputMode.MONEY) {
                        stringResource(R.string.bond_price_money, detail.currencyCode)
                    } else {
                        stringResource(R.string.bond_price_percent)
                    },
                    model.priceText,
                ) { model.priceText = it }
                NumberField(stringResource(R.string.bond_commission_percent), model.commissionText) { model.commissionText = it }
                NumberField(stringResource(R.string.bond_tax_percent), model.taxRateText) { model.taxRateText = it }

                SectionTitle(stringResource(R.string.bond_section_yield))
                if (model.hasUndeterminedCoupons) WarningLabel(stringResource(R.string.bond_floater_warning))
                when {
                    model.isLoadingFlows -> Row(verticalAlignment = Alignment.CenterVertically) {
                        CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                        Spacer(Modifier.width(8.dp))
                        Text(stringResource(R.string.bond_schedule_loading), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    output != null -> {
                        ResultRow(stringResource(R.string.bond_accrued), money(output.accrued))
                        ResultRow(stringResource(R.string.bond_dirty_price), money(output.dirtyPrice))
                        output.yieldToMaturity?.let { ResultRow(stringResource(R.string.bond_ytm), rate(it)) }
                        output.yieldToOffer?.let { ResultRow(stringResource(R.string.bond_yield_to_offer), rate(it)) }
                        output.currentYield?.let { ResultRow(stringResource(R.string.bond_current_yield), rate(it)) }
                        output.macaulayYears?.let { ResultRow(stringResource(R.string.bond_duration), stringResource(R.string.bond_years_format, formatDecimal(it))) }
                        output.priceChangePlus1pp?.let { ResultRow(stringResource(R.string.bond_price_change), money(it)) }
                    }
                    else -> FooterText(stringResource(R.string.bond_enter_price_hint))
                }
                if (model.yieldCompounding == YieldCompounding.SEMIANNUAL) FooterText(stringResource(R.string.bond_ytm_semiannual_note))

                SectionTitle(stringResource(R.string.bond_section_deposit))
                NumberField(stringResource(R.string.bond_deposit_rate), model.depositRateText) { model.depositRateText = it }
                output?.taxAmount?.let { ResultRow(stringResource(R.string.bond_tax_amount), money(it)) }
                output?.netAnnualYield?.let { ResultRow(stringResource(R.string.bond_net_yield), rate(it)) }
                output?.advantageOverDeposit?.let { ResultRow(stringResource(R.string.bond_advantage), signedRate(it), valueColor = profitColor(it)) }
                FooterText(stringResource(R.string.bond_tax_disclaimer))

                SectionTitle(stringResource(R.string.bond_section_reinvest))
                NumberField(stringResource(R.string.bond_reinvest_quantity), model.reinvestQuantityText, keyboardType = KeyboardType.Number) { model.reinvestQuantityText = it }
                val reinvestment = output?.reinvestment
                if (model.reinvestQuantityText.isNotBlank() && reinvestment == null) {
                    ErrorText(stringResource(if (output == null) R.string.bond_reinvest_error_price else R.string.bond_reinvest_error_quantity))
                }
                reinvestment?.let { result ->
                    ResultRow(stringResource(R.string.bond_reinvest_investment), money(result.initialInvestment))
                    ResultRow(stringResource(R.string.bond_reinvest_final), money(result.finalCapital))
                    ResultRow(stringResource(R.string.bond_reinvest_quantity_final), stringResource(R.string.bond_reinvest_quantity_change, result.finalQuantity, result.purchasedQuantity))
                    ResultRow(stringResource(R.string.bond_reinvest_yield), rate(result.effectiveAnnualYield))
                    ResultRow(stringResource(R.string.bond_reinvest_idle), money(result.finalCapitalWithoutReinvestment))
                }
                FooterText(stringResource(R.string.bond_reinvest_assumption))

                PortfolioSection(model)
                Spacer(Modifier.height(24.dp))
            }
        }
    }
}

/** The bond's position in one of the portfolios: the menu chooses which, the field edits its quantity. */
@Composable
private fun PortfolioSection(model: BondDetailViewModel) {
    val scope = rememberCoroutineScope()
    var menu by remember { mutableStateOf(false) }
    val defaultName = stringResource(R.string.portfolio_default_name)
    SectionTitle(stringResource(R.string.bond_section_portfolio))
    if (model.portfolios.size > 1) {
        Box {
            TextButton(onClick = { menu = true }, modifier = Modifier.fillMaxWidth()) {
                Text(stringResource(R.string.bond_portfolio_picker), modifier = Modifier.weight(1f))
                Text(model.portfolios.firstOrNull { it.id == model.selectedPortfolioID }?.name.orEmpty(), fontWeight = FontWeight.SemiBold)
                Icon(Icons.Filled.UnfoldMore, null, modifier = Modifier.size(16.dp))
            }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                model.portfolios.forEach { portfolio ->
                    DropdownMenuItem(text = { Text(portfolio.name) }, onClick = {
                        menu = false
                        scope.launch { model.selectPortfolio(portfolio.id) }
                    })
                }
            }
        }
    }
    NumberField(stringResource(R.string.bond_portfolio_quantity), model.portfolioQuantityText, keyboardType = KeyboardType.Number) { text ->
        scope.launchNow { model.setPortfolioQuantity(text, defaultName) }
    }
    FooterText(stringResource(R.string.bond_portfolio_footer))
}
