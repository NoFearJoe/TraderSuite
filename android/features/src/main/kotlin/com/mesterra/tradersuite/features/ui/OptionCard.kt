package com.mesterra.tradersuite.features.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.HelpOutline
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.UnfoldMore
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavController
import com.mesterra.tradersuite.core.TradeDirection
import com.mesterra.tradersuite.core.options.OptionType
import com.mesterra.tradersuite.exchange.ExchangeID
import com.mesterra.tradersuite.features.blocked
import com.mesterra.tradersuite.features.logExchange
import com.mesterra.tradersuite.features.log
import com.mesterra.tradersuite.features.TrackScreen
import com.mesterra.tradersuite.features.AnalyticsFeature
import com.mesterra.tradersuite.features.AnalyticsSource
import com.mesterra.tradersuite.features.AnalyticsScreen
import com.mesterra.tradersuite.features.AnalyticsProperty
import com.mesterra.tradersuite.features.AnalyticsEvent
import com.mesterra.tradersuite.features.DepositsViewModel
import com.mesterra.tradersuite.features.LocalAppEnvironment
import com.mesterra.tradersuite.features.OptionCardInput
import com.mesterra.tradersuite.features.OptionCardViewModel
import com.mesterra.tradersuite.features.OptionOutcome
import com.mesterra.tradersuite.features.R
import com.mesterra.tradersuite.features.RiskChoice
import com.mesterra.tradersuite.features.SubscriptionLimit
import com.mesterra.tradersuite.features.displayCode
import com.mesterra.tradersuite.features.formatDate
import com.mesterra.tradersuite.features.formatDecimal
import com.mesterra.tradersuite.features.formatMoney
import com.mesterra.tradersuite.features.formatPrice
import com.mesterra.tradersuite.features.formatStrike
import com.mesterra.tradersuite.features.parseDecimal
import com.mesterra.tradersuite.persistence.DepositAssetClass
import com.mesterra.tradersuite.persistence.DepositEntity
import java.math.BigDecimal
import kotlinx.coroutines.launch

private val HUNDRED = BigDecimal(100)

/** Profit with its sign always shown; a true minus, as on iOS. */
internal fun signedText(value: BigDecimal, format: (BigDecimal) -> String): String =
    (if (value.signum() < 0) "−" else "+") + format(value.abs())

/**
 * The option card: reference data, the typed price and premium, the model's estimates, a what-if and
 * risk-based sizing against an options deposit of this exchange. Inputs are drafted per symbol.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OptionCardScreen(input: OptionCardInput, exchange: ExchangeID, nav: NavController) {
    TrackScreen(AnalyticsScreen.OPTION_CARD)
    val env = LocalAppEnvironment.current
    val option = remember(input) { input.toSummary() }
    val model = viewModel(key = "option-$exchange-${option.symbol}") { OptionCardViewModel(option, exchange, env.calcDrafts) }
    val deposits = viewModel(key = "option-deposits-$exchange") { DepositsViewModel(env.deposits, exchange, DepositAssetClass.OPTIONS) }
    var showInfo by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        deposits.reload()
        model.load(input.futuresPriceText)
        // Prefill from the exchange; manual input wins.
        env.registry.optionChainProvider(exchange)?.let { model.autoFillFuturesPrice(it) }
    }
    LaunchedEffect(model.draft) { model.persistDraft() }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(option.displayName, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                navigationIcon = {
                    IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.android_back)) }
                },
                actions = {
                    IconButton(onClick = { showInfo = true }) { Icon(Icons.AutoMirrored.Filled.HelpOutline, stringResource(R.string.option_info_title)) }
                },
            )
        },
    ) { padding ->
        Column(Modifier.padding(padding).fillMaxSize().imePadding().testTag("optionCard.scroll").verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
            AboutSection(model)
            InputsSection(model)
            ModelSection(model)
            WhatIfSection(model)
            SizingSection(model, deposits)
            Spacer(Modifier.height(24.dp))
        }
    }
    if (showInfo) OptionInfoSheet { showInfo = false }
}

@Composable
private fun AboutSection(model: OptionCardViewModel) {
    val option = model.option
    val currency = model.exchange.currencyCode
    val money = { amount: BigDecimal -> formatMoney(amount, currency) }
    SectionTitle(stringResource(R.string.section_about_contract))
    ResultRow(stringResource(R.string.field_option_type), stringResource(if (option.type == OptionType.CALL) R.string.option_type_call else R.string.option_type_put))
    ResultRow(stringResource(R.string.field_strike), formatStrike(option.strike))
    ResultRow(stringResource(R.string.field_underlying_futures), displayCode(option.underlyingSymbol))
    option.expiration?.let { expiration ->
        ResultRow(stringResource(R.string.field_expiration), formatDate(expiration, model.exchange.zone))
        val days = model.daysToExpiry
        if (days != null && days >= 0) {
            ResultRow(stringResource(R.string.option_days_left), days.toString())
        } else {
            ErrorText(stringResource(R.string.option_error_expired))
        }
    }
    ResultRow(stringResource(R.string.field_price_step), formatPrice(option.minStep, option.minStep))
    ResultRow(stringResource(R.string.field_step_value), money(option.stepPrice))
    option.marginBuy?.let { ResultRow(stringResource(R.string.field_margin_buy), money(it)) }
    option.marginSell?.let { ResultRow(stringResource(R.string.field_margin_sell), money(it)) }
    ResultRow(stringResource(R.string.field_exchange_fee), money(option.exchangeFeePerSide))
}

@Composable
private fun InputsSection(model: OptionCardViewModel) {
    SectionTitle(stringResource(R.string.section_option_inputs))
    SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
        listOf(TradeDirection.LONG to R.string.trade_direction_buy, TradeDirection.SHORT to R.string.trade_direction_sell).forEachIndexed { index, (direction, title) ->
            SegmentedButton(
                selected = model.direction == direction,
                onClick = { model.direction = direction },
                shape = SegmentedButtonDefaults.itemShape(index, 2),
            ) { Text(stringResource(title)) }
        }
    }
    NumberField(stringResource(R.string.option_chain_futures_price), model.futuresPriceText) { model.futuresPriceText = it }
    NumberField(stringResource(R.string.field_premium_points), model.premiumText) { model.premiumText = it }
    val point = model.pointValue
    val premium = parseDecimal(model.premiumText)?.takeIf { it.signum() > 0 }
    if (point != null && premium != null) {
        FooterText(stringResource(R.string.option_premium_money_format, formatMoney(premium * point, model.exchange.currencyCode)))
    }
    FooterText(stringResource(R.string.option_inputs_footer))
}

@Composable
private fun ModelSection(model: OptionCardViewModel) {
    val currency = model.exchange.currencyCode
    val point = model.pointValue ?: BigDecimal.ZERO
    when (val analysis = model.analysis) {
        OptionOutcome.Empty -> Unit
        is OptionOutcome.Invalid -> {
            SectionTitle(stringResource(R.string.section_option_model))
            ErrorText(analysis.message.resolve())
        }
        is OptionOutcome.Value -> {
            val output = analysis.value
            SectionTitle(stringResource(R.string.section_option_model), Modifier.testTag("optionCard.model"))
            ResultRow(stringResource(R.string.field_implied_vol), "${formatDecimal(output.impliedVol * HUNDRED)} %")
            ResultRow(stringResource(R.string.field_delta), formatDecimal(output.greeks.delta))
            ResultRow(stringResource(R.string.field_theta_day), formatMoney(output.greeks.thetaPerDay * point, currency))
            ResultRow(stringResource(R.string.field_vega_point), formatMoney(output.greeks.vega.movePointLeft(2) * point, currency))
            ResultRow(stringResource(R.string.field_breakeven_expiry), formatStrike(output.breakeven))
            // Margined and premium-style options settle differently: the disclaimer must match.
            FooterText(stringResource(if (model.option.marginBuy == null) R.string.option_model_footer_premium else R.string.option_model_footer))
        }
    }
}

@Composable
private fun WhatIfSection(model: OptionCardViewModel) {
    val output = (model.analysis as? OptionOutcome.Value)?.value ?: return
    SectionTitle(stringResource(R.string.section_what_if))
    NumberField(stringResource(R.string.field_whatif_futures), model.whatIfFuturesText) { model.whatIfFuturesText = it }
    // The solved IV is what a blank field falls back to: show it, so the default is visible.
    NumberField(stringResource(R.string.field_whatif_vol), model.whatIfVolText, placeholder = formatDecimal(output.impliedVol * HUNDRED)) { model.whatIfVolText = it }
    NumberField(stringResource(R.string.field_whatif_days), model.whatIfDaysText, keyboardType = KeyboardType.Number, placeholder = "0") { model.whatIfDaysText = it }
    when (val whatIf = model.whatIf) {
        OptionOutcome.Empty -> Unit
        is OptionOutcome.Invalid -> ErrorText(whatIf.message.resolve())
        is OptionOutcome.Value -> ResultRow(
            if (whatIf.value.remainingDays == 0) {
                stringResource(R.string.option_whatif_result_expiry)
            } else {
                stringResource(R.string.option_whatif_result_days, whatIf.value.remainingDays)
            },
            signedText(whatIf.value.profitMoney) { formatMoney(it, model.exchange.currencyCode) },
            valueColor = profitColor(whatIf.value.profitMoney),
        )
    }
    FooterText(stringResource(R.string.option_whatif_footer))
}

@Composable
private fun SizingSection(model: OptionCardViewModel, deposits: DepositsViewModel) {
    val env = LocalAppEnvironment.current
    val scope = rememberCoroutineScope()
    val currency = model.exchange.currencyCode
    var selectedID by rememberSaveable { mutableStateOf<String?>(null) }
    var creating by remember { mutableStateOf(false) }
    var showPaywall by remember { mutableStateOf(false) }
    val selected = deposits.deposits.firstOrNull { it.id.toString() == selectedID } ?: deposits.deposits.firstOrNull()
    // The product's limit holds on every entry point, this one included.
    val atLimit = !env.subscriptions.isSubscribed() && deposits.deposits.size >= SubscriptionLimit.DEPOSITS_PER_EXCHANGE
    val requestCreate = {
        if (atLimit) {
            env.analytics.blocked(AnalyticsFeature.DEPOSITS)
            showPaywall = true
        } else {
            creating = true
        }
    }

    SectionTitle(stringResource(R.string.section_position_sizing))
    DepositRow(deposits.deposits, selected, atLimit, onSelect = { selectedID = it.id.toString() }, onCreate = requestCreate)
    RiskChips(model)
    if (model.direction == TradeDirection.SHORT) {
        NumberField(stringResource(R.string.field_stop_premium), model.stopPremiumText) { model.stopPremiumText = it }
    }
    when (val sizing = model.sizing(selected?.balance)) {
        OptionOutcome.Empty -> Unit
        is OptionOutcome.Invalid -> ErrorText(sizing.message.resolve())
        is OptionOutcome.Value -> {
            ResultRow(stringResource(R.string.field_lots_count), sizing.value.result.recommendedLots.toString())
            ResultRow(stringResource(R.string.field_total_risk), formatMoney(sizing.value.result.totalRisk, currency))
            ResultRow(stringResource(R.string.field_initial_margin), formatMoney(sizing.value.totalMargin, currency))
            if (sizing.value.result.limitedByMargin) WarningLabel(stringResource(R.string.option_limited_by_margin))
        }
    }
    FooterText(stringResource(R.string.option_sizing_footer))

    if (creating) {
        DepositFormSheet(
            title = stringResource(R.string.new_deposit_title),
            initialName = "",
            initialBalance = "",
            exchange = model.exchange,
            errorText = deposits.errorMessage?.resolve(),
            onDismiss = { creating = false },
        ) { name, balance ->
            scope.launch {
                deposits.addDeposit(name, model.exchange, balance)?.let {
                    env.analytics.logExchange(AnalyticsEvent.DEPOSIT_CREATED, model.exchange.rawValue)
                    selectedID = it.id.toString()
                    creating = false
                }
            }
        }
    }
    if (showPaywall) PaywallSheet { showPaywall = false }
}

@Composable
private fun DepositRow(deposits: List<DepositEntity>, selected: DepositEntity?, atLimit: Boolean, onSelect: (DepositEntity) -> Unit, onCreate: () -> Unit) {
    if (deposits.isEmpty()) {
        TextButton(onClick = onCreate) {
            Icon(Icons.Filled.Add, null, modifier = Modifier.size(18.dp))
            Text(stringResource(R.string.action_add_deposit))
        }
        return
    }
    val label = { deposit: DepositEntity -> "${deposit.name} · ${formatMoney(deposit.balance, deposit.currencyCode)}" }
    var menu by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth(), verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
        Text(stringResource(R.string.section_deposit), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
        Box {
            TextButton(onClick = { menu = true }) {
                Text(selected?.let(label) ?: stringResource(R.string.select_deposit_prompt), maxLines = 1, overflow = TextOverflow.Ellipsis)
                Icon(Icons.Filled.UnfoldMore, null, modifier = Modifier.size(16.dp))
            }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                deposits.forEach { deposit ->
                    DropdownMenuItem(text = { Text(label(deposit)) }, onClick = {
                        menu = false
                        onSelect(deposit)
                    })
                }
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.action_add_deposit)) },
                    leadingIcon = { Icon(Icons.Filled.Add, null, tint = if (atLimit) ProGold else LocalContentColor.current) },
                    onClick = {
                        menu = false
                        onCreate()
                    },
                )
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun RiskChips(model: OptionCardViewModel) {
    Text(stringResource(R.string.field_risk), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(top = 8.dp))
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        RiskChoice.PRESETS.forEach { percent ->
            FilterChip(
                selected = model.riskChoice == RiskChoice.Preset(percent),
                onClick = { model.riskChoice = RiskChoice.Preset(percent) },
                label = { Text("${percent.toPlainString()} %") },
            )
        }
        FilterChip(
            selected = model.riskChoice == RiskChoice.Custom,
            onClick = { model.riskChoice = RiskChoice.Custom },
            label = { Text(stringResource(R.string.risk_custom)) },
        )
    }
    if (model.riskChoice == RiskChoice.Custom) {
        NumberField(stringResource(R.string.field_risk_percent), model.customRiskText) { model.customRiskText = it }
    }
}

/** A plain-language guide to the card, for users without an options background. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun OptionInfoSheet(onDismiss: () -> Unit) {
    TrackScreen(AnalyticsScreen.OPTION_CARD_INFO)
    val sections = listOf(
        R.string.option_info_overview_title to R.string.option_info_overview_body,
        R.string.section_about_contract to R.string.option_info_contract_body,
        R.string.section_option_inputs to R.string.option_info_inputs_body,
        R.string.section_option_model to R.string.option_info_model_body,
        R.string.section_what_if to R.string.option_info_whatif_body,
        R.string.section_position_sizing to R.string.option_info_sizing_body,
    )
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
            Text(stringResource(R.string.option_info_title), style = MaterialTheme.typography.titleLarge)
            sections.forEach { (title, body) ->
                Text(stringResource(title), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 16.dp, bottom = 4.dp))
                Text(stringResource(body), style = MaterialTheme.typography.bodyMedium)
            }
            FooterText(stringResource(R.string.option_info_disclaimer), Modifier.padding(top = 16.dp))
            Spacer(Modifier.height(24.dp))
        }
    }
}
