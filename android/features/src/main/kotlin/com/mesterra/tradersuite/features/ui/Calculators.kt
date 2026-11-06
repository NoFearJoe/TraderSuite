package com.mesterra.tradersuite.features.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.MenuBook
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.CleaningServices
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Error
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.SwapHoriz
import androidx.compose.material.icons.filled.UnfoldMore
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavController
import com.mesterra.tradersuite.core.TradeDirection
import com.mesterra.tradersuite.core.over
import com.mesterra.tradersuite.features.logExchange
import com.mesterra.tradersuite.features.log
import com.mesterra.tradersuite.features.TrackScreen
import com.mesterra.tradersuite.features.AnalyticsReporting
import com.mesterra.tradersuite.features.AnalyticsScreen
import com.mesterra.tradersuite.features.AnalyticsProperty
import com.mesterra.tradersuite.features.AnalyticsEvent
import com.mesterra.tradersuite.features.AveragingCalcInputs
import com.mesterra.tradersuite.features.AveragingViewModel
import com.mesterra.tradersuite.features.CalcOutcome
import com.mesterra.tradersuite.features.CalcSession
import com.mesterra.tradersuite.features.InstrumentDetail
import com.mesterra.tradersuite.features.LocalAppEnvironment
import com.mesterra.tradersuite.features.LotCalcViewModel
import com.mesterra.tradersuite.features.R
import com.mesterra.tradersuite.features.RiskChoice
import com.mesterra.tradersuite.features.UiText
import com.mesterra.tradersuite.features.formatDecimal
import com.mesterra.tradersuite.features.formatMoney
import com.mesterra.tradersuite.features.formatPrice
import java.math.BigDecimal
import java.util.UUID
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/*
 * The calculators share one layout: a big trailing result on top, its details ("—" until there is a
 * result), the journal button, and pinned to the bottom the status line, the inputs and a row of
 * compact chips showing only the selected option. Normally it all fits above the keyboard with room
 * to spare; where it doesn't (landscape, small screens) the whole column scrolls.
 */

/** The shared frame: an inline bar with the instrument and the eraser, the content below. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun CalcFrame(
    detail: InstrumentDetail,
    nav: NavController,
    canClear: Boolean,
    onClear: () -> Unit,
    top: @Composable ColumnScope.() -> Unit,
    bottom: @Composable ColumnScope.() -> Unit,
) {
    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text(familyDisplayName(detail.family), style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(detail.symbol, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                },
                navigationIcon = {
                    IconButton(onClick = { nav.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.android_back))
                    }
                },
                actions = {
                    IconButton(onClick = onClear, enabled = canClear) {
                        Icon(Icons.Filled.CleaningServices, stringResource(R.string.action_clear_fields))
                    }
                },
            )
        },
    ) { padding ->
        BoxWithConstraints(Modifier.padding(padding).fillMaxSize().imePadding()) {
            // At least the full height, so SpaceBetween pins the inputs to the bottom; taller content scrolls.
            Column(
                Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .heightIn(min = maxHeight)
                    .padding(start = 20.dp, end = 20.dp, top = 8.dp, bottom = 12.dp),
                verticalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp), content = top)
                Column(Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp), content = bottom)
            }
        }
    }
}

@Composable
private fun ResultReadout(caption: String, value: Int) {
    Column(Modifier.fillMaxWidth().testTag("calc.result"), horizontalAlignment = Alignment.End) {
        Text(caption, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(
            value.toString(),
            fontSize = 64.sp,
            lineHeight = 68.sp,
            fontWeight = FontWeight.Bold,
            fontFamily = FontFamily.Monospace,
            maxLines = 1,
        )
    }
}

@Composable
private fun DetailRow(label: String, value: String) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        Text(label, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
        Text(value, style = MaterialTheme.typography.bodyMedium, maxLines = 1, textAlign = TextAlign.End)
    }
}

@Composable
private fun WarningRow(text: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Filled.Warning, null, tint = WarningOrange, modifier = Modifier.size(16.dp))
        Spacer(Modifier.width(6.dp))
        Text(text, style = MaterialTheme.typography.bodySmall, color = WarningOrange)
    }
}

/** "9 612 RUB · 1,92 %": the amount plus its share of the selected deposit, when there is one. */
private fun moneyWithShare(amount: BigDecimal, session: CalcSession): String {
    val money = formatMoney(amount, session.currency)
    val balance = session.selectedDeposit?.balance?.takeIf { it.signum() > 0 } ?: return money
    return "$money · ${formatDecimal((amount * BigDecimal(100)) over balance)} %"
}

/** Right above the inputs: the spinner, the problem, or the fill-in prompt. */
@Composable
private fun StatusRow(session: CalcSession, invalid: UiText?, hasResult: Boolean, prompt: String) {
    val message = session.specError ?: invalid
    when {
        session.isLoadingSpec -> CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
        message != null -> StatusLabel(Icons.Filled.Error, message.resolve(), MaterialTheme.colorScheme.error)
        !hasResult -> StatusLabel(Icons.Filled.Info, prompt, MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun StatusLabel(icon: ImageVector, text: String, color: Color) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, tint = color, modifier = Modifier.size(16.dp))
        Spacer(Modifier.width(6.dp))
        Text(text, style = MaterialTheme.typography.bodySmall, color = color)
    }
}

private val ChipShape = RoundedCornerShape(12.dp)

/** A labeled price/quantity input card: caption on top, a big text field beneath. */
@Composable
private fun RowScope.PriceField(
    label: String,
    value: String,
    tag: String,
    focusRequester: FocusRequester? = null,
    onChange: (String) -> Unit,
) {
    Column(
        Modifier
            .weight(1f)
            .clip(ChipShape)
            .background(MaterialTheme.colorScheme.surfaceVariant)
            .padding(horizontal = 12.dp, vertical = 8.dp),
    ) {
        Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
        BasicTextField(
            value = value,
            onValueChange = onChange,
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
            textStyle = MaterialTheme.typography.titleLarge.copy(color = MaterialTheme.colorScheme.onSurface),
            cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
            modifier = Modifier
                .fillMaxWidth()
                .testTag(tag)
                .then(if (focusRequester != null) Modifier.focusRequester(focusRequester) else Modifier),
            decorationBox = { inner ->
                Box {
                    if (value.isEmpty()) {
                        Text("0", style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.5f))
                    }
                    inner()
                }
            },
        )
    }
}

/** A control's collapsed face: caption + the SELECTED value only. */
@Composable
private fun ChipFace(
    caption: String,
    value: String,
    tag: String,
    modifier: Modifier = Modifier,
    icon: ImageVector = Icons.Filled.UnfoldMore,
    valueColor: Color = Color.Unspecified,
    onClick: () -> Unit,
) {
    Column(
        modifier
            .fillMaxWidth()
            .clip(ChipShape)
            .background(MaterialTheme.colorScheme.surfaceVariant)
            .clickable(onClick = onClick)
            .testTag(tag)
            .padding(horizontal = 10.dp, vertical = 8.dp),
    ) {
        Text(caption, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                value,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.SemiBold,
                color = valueColor,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Icon(icon, null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(14.dp))
        }
    }
}

/** The compact deposit / risk / trade-type row shared by both calculators. */
@Composable
private fun ControlsRow(
    session: CalcSession,
    riskCaption: String,
    riskChoice: RiskChoice,
    riskWholePercent: BigDecimal?,
    customRiskText: String,
    direction: TradeDirection,
    onRisk: (RiskChoice) -> Unit,
    onCustomRiskText: (String) -> Unit,
    onDirection: (TradeDirection) -> Unit,
) {
    var depositMenu by remember { mutableStateOf(false) }
    var riskMenu by remember { mutableStateOf(false) }
    var customRisk by remember { mutableStateOf(false) }
    var picker by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Box(Modifier.weight(1f)) {
            val deposit = session.selectedDeposit
            ChipFace(
                stringResource(R.string.section_deposit),
                deposit?.let { compactMoney(it.balance) } ?: stringResource(R.string.select_deposit_prompt),
                "calc.deposit",
            ) { if (session.deposits.isEmpty()) picker = true else depositMenu = true }
            DropdownMenu(expanded = depositMenu, onDismissRequest = { depositMenu = false }) {
                session.deposits.forEach { item ->
                    val money = formatMoney(item.balance, item.currencyCode)
                    DropdownMenuItem(
                        text = { Text(if (item.name.isEmpty()) money else "${item.name} · $money") },
                        trailingIcon = { if (item.id == deposit?.id) Icon(Icons.Filled.Check, null) },
                        onClick = {
                            depositMenu = false
                            session.selectDeposit(item.id)
                        },
                    )
                }
                HorizontalDivider()
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.deposits_title)) },
                    onClick = {
                        depositMenu = false
                        picker = true
                    },
                )
            }
        }
        Box(Modifier.weight(1f)) {
            ChipFace(
                riskCaption,
                riskWholePercent?.let { "${formatDecimal(it)} %" } ?: stringResource(R.string.risk_custom),
                "calc.risk",
            ) { riskMenu = true }
            DropdownMenu(expanded = riskMenu, onDismissRequest = { riskMenu = false }) {
                RiskChoice.PRESETS.forEach { percent ->
                    DropdownMenuItem(
                        text = { Text("${percent.toPlainString()} %") },
                        trailingIcon = { if (riskChoice == RiskChoice.Preset(percent)) Icon(Icons.Filled.Check, null) },
                        onClick = {
                            riskMenu = false
                            onRisk(RiskChoice.Preset(percent))
                        },
                    )
                }
                HorizontalDivider()
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.risk_custom)) },
                    trailingIcon = { if (riskChoice == RiskChoice.Custom) Icon(Icons.Filled.Check, null) },
                    onClick = {
                        riskMenu = false
                        customRisk = true
                    },
                )
            }
        }
        ChipFace(
            stringResource(R.string.field_trade_type),
            stringResource(if (direction == TradeDirection.LONG) R.string.trade_direction_buy else R.string.trade_direction_sell),
            "calc.direction",
            modifier = Modifier.weight(1f),
            icon = Icons.Filled.SwapHoriz,
            valueColor = if (direction == TradeDirection.LONG) ProfitGreen else LossRed,
        ) { onDirection(if (direction == TradeDirection.LONG) TradeDirection.SHORT else TradeDirection.LONG) }
    }

    if (customRisk) {
        var text by remember { mutableStateOf(customRiskText) }
        AlertDialog(
            onDismissRequest = { customRisk = false },
            title = { Text(stringResource(R.string.field_risk_percent)) },
            text = {
                OutlinedTextField(
                    value = text,
                    onValueChange = { text = it },
                    singleLine = true,
                    placeholder = { Text("0") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    onCustomRiskText(text)
                    onRisk(RiskChoice.Custom)
                    customRisk = false
                }) { Text(stringResource(R.string.action_done)) }
            },
            dismissButton = {
                TextButton(onClick = { customRisk = false }) { Text(stringResource(R.string.action_cancel)) }
            },
        )
    }
    if (picker) {
        DepositPickerSheet(
            exchange = session.detail.exchange,
            selectedID = session.selectedDeposit?.id,
            onSelect = { id ->
                scope.launch {
                    session.reloadDeposits()
                    session.selectDeposit(id)
                }
            },
            onDismiss = {
                picker = false
                scope.launch { session.reloadDeposits() }
            },
        )
    }
}

/** iOS sends the whole percent as plain text ("1.5"), and nothing when the custom field isn't a number. */
private fun riskPercentParam(whole: BigDecimal?): Map<AnalyticsProperty, String> =
    whole?.let { mapOf(AnalyticsProperty.RISK_PERCENT to it.stripTrailingZeros().toPlainString()) }.orEmpty()

private fun AnalyticsReporting.logRiskSelected(screen: AnalyticsScreen, detail: InstrumentDetail, choice: RiskChoice, whole: BigDecimal?) =
    log(
        AnalyticsEvent.RISK_SELECTED,
        mapOf(
            AnalyticsProperty.SCREEN to screen.rawValue,
            AnalyticsProperty.EXCHANGE to detail.exchange.rawValue,
            AnalyticsProperty.IS_PRESET to (choice is RiskChoice.Preset).toString(),
        ) + riskPercentParam(whole),
    )

private fun AnalyticsReporting.logTradeSaved(detail: InstrumentDetail, lots: Int) =
    log(
        AnalyticsEvent.TRADE_SAVED,
        mapOf(
            AnalyticsProperty.EXCHANGE to detail.exchange.rawValue,
            AnalyticsProperty.SYMBOL to detail.symbol,
            AnalyticsProperty.LOTS to lots.toString(),
        ),
    )

/** The lot-sizing calculator. */
@Composable
fun LotCalcScreen(detail: InstrumentDetail, nav: NavController) {
    val env = LocalAppEnvironment.current
    val model = viewModel(key = "lot-${detail.exchange}-${detail.symbol}") { LotCalcViewModel(detail, env) }
    val inputs = model.inputs
    val session = model.session
    val scope = rememberCoroutineScope()
    val entryFocus = remember { FocusRequester() }
    val outcome = model.outcome
    val result = model.result

    LaunchedEffect(Unit) { model.load() }
    LaunchedEffect(Unit) {
        // Once the push transition settles.
        delay(400)
        if (!env.isDemo) entryFocus.requestFocus()
    }
    LaunchedEffect(inputs.draft, session.selectedDeposit?.id) { model.onInputsChanged() }
    TrackScreen(AnalyticsScreen.LOT_CALC)
    // The final result once, as the screen goes: an event per keystroke would drown it (as on iOS).
    DisposableEffect(Unit) {
        onDispose {
            model.result?.let { result ->
                env.analytics.log(
                    AnalyticsEvent.POSITION_CALCULATED,
                    mapOf(
                        AnalyticsProperty.EXCHANGE to detail.exchange.rawValue,
                        AnalyticsProperty.SYMBOL to detail.symbol,
                        AnalyticsProperty.LOTS to result.lots.toString(),
                        AnalyticsProperty.LIMITED_BY_MARGIN to result.limitedByMargin.toString(),
                    ) + riskPercentParam(inputs.riskWholePercent),
                )
            }
        }
    }

    CalcFrame(detail, nav, canClear = !inputs.draft.isEmpty, onClear = {
        inputs.clear()
        entryFocus.requestFocus()
    }, top = {
        ResultReadout(stringResource(R.string.field_lots_count), result?.lots ?: 0)
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            DetailRow(stringResource(R.string.field_position_value), result?.let { formatMoney(it.positionValue, session.currency) } ?: "—")
            DetailRow(stringResource(R.string.field_loss_at_stop), result?.let { moneyWithShare(it.lossAtStop, session) } ?: "—")
            DetailRow(stringResource(R.string.field_margin_short), result?.let { moneyWithShare(it.margin, session) } ?: "—")
            if (result?.limitedByMargin == true) WarningRow(stringResource(R.string.warning_margin_limited))
        }
        if (result != null && result.lots > 0) {
            if (session.savedToJournal) {
                OutlinedButton(onClick = {
                    scope.launch {
                        model.deleteTrade()
                        if (!session.savedToJournal) env.analytics.logExchange(AnalyticsEvent.TRADE_DELETED, detail.exchange.rawValue)
                    }
                }, modifier = Modifier.fillMaxWidth().testTag("calc.deleteTrade")) {
                    Icon(Icons.Filled.Delete, null, tint = MaterialTheme.colorScheme.error, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(stringResource(R.string.action_remove_from_journal), color = MaterialTheme.colorScheme.error, fontWeight = FontWeight.SemiBold)
                }
            } else {
                OutlinedButton(onClick = {
                    scope.launch {
                        model.saveTrade()
                        if (session.savedToJournal) env.analytics.logTradeSaved(detail, result.lots)
                    }
                }, modifier = Modifier.fillMaxWidth().testTag("calc.saveTrade")) {
                    Icon(Icons.AutoMirrored.Filled.MenuBook, null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(stringResource(R.string.action_save_trade), fontWeight = FontWeight.SemiBold)
                }
            }
        }
    }, bottom = {
        StatusRow(session, (outcome as? CalcOutcome.Invalid)?.let { UiText(it.message) }, result != null, stringResource(R.string.empty_lot_calc_prompt))
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            PriceField(stringResource(R.string.field_entry_price), inputs.entryText, "calc.entry", entryFocus) { inputs.entryText = it }
            PriceField(stringResource(R.string.field_stop_loss_price), inputs.stopText, "calc.stop") { inputs.stopText = it }
        }
        ControlsRow(
            session, stringResource(R.string.field_risk), inputs.riskChoice, inputs.riskWholePercent, inputs.customRiskText, inputs.direction,
            onRisk = {
                if (it != inputs.riskChoice) {
                    inputs.riskChoice = it
                    env.analytics.logRiskSelected(AnalyticsScreen.LOT_CALC, detail, it, inputs.riskWholePercent)
                }
            },
            onCustomRiskText = { inputs.customRiskText = it },
            onDirection = { inputs.direction = it },
        )
    })
}

/** What the leg popup is editing: an existing leg, or a new one when the id is null. */
private data class LegEditor(val id: UUID?, val entry: String, val lots: String)

/** The position-averaging calculator. */
@Composable
fun AveragingScreen(detail: InstrumentDetail, nav: NavController) {
    val env = LocalAppEnvironment.current
    val model = viewModel(key = "averaging-${detail.exchange}-${detail.symbol}") { AveragingViewModel(detail, env) }
    val inputs = model.inputs
    val session = model.session
    val scope = rememberCoroutineScope()
    val outcome = model.outcome
    val result = model.result
    var editor by remember { mutableStateOf<LegEditor?>(null) }

    LaunchedEffect(Unit) { model.load() }
    LaunchedEffect(inputs.draft, session.selectedDeposit?.id, session.spec) { model.onInputsChanged() }
    TrackScreen(AnalyticsScreen.AVERAGING)
    DisposableEffect(Unit) {
        onDispose {
            model.result?.let { result ->
                env.analytics.log(
                    AnalyticsEvent.AVERAGING_CALCULATED,
                    mapOf(
                        AnalyticsProperty.EXCHANGE to detail.exchange.rawValue,
                        AnalyticsProperty.SYMBOL to detail.symbol,
                        AnalyticsProperty.LOTS to result.totalLots.toString(),
                    ),
                )
            }
        }
    }

    CalcFrame(detail, nav, canClear = !inputs.draft.isEmpty, onClear = { inputs.clear() }, top = {
        ResultReadout(stringResource(R.string.field_add_lots), result?.newLots ?: 0)
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            DetailRow(stringResource(R.string.field_total_lots), result?.totalLots?.toString() ?: "—")
            DetailRow(stringResource(R.string.field_average_price), result?.let { formatPrice(it.averagePrice, session.spec?.minStep ?: BigDecimal.ONE) } ?: "—")
            DetailRow(stringResource(R.string.field_loss_at_stop), result?.let { moneyWithShare(it.lossAtStop, session) } ?: "—")
            DetailRow(stringResource(R.string.field_margin_short), result?.let { moneyWithShare(it.margin, session) } ?: "—")
            if (result != null) {
                if (!result.canAdd) {
                    WarningRow(stringResource(R.string.warning_risk_budget_exhausted))
                } else if (result.limitedByMargin) {
                    WarningRow(stringResource(R.string.warning_margin_limited))
                }
            }
        }
        if (result != null && result.newLots > 0) {
            OutlinedButton(
                onClick = {
                    scope.launch {
                        model.saveTrade()
                        if (session.savedToJournal) env.analytics.logTradeSaved(detail, result.totalLots)
                    }
                },
                enabled = !session.savedToJournal,
                modifier = Modifier.fillMaxWidth().testTag("averaging.saveTrade"),
            ) {
                Icon(if (session.savedToJournal) Icons.Filled.Check else Icons.AutoMirrored.Filled.MenuBook, null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(6.dp))
                Text(stringResource(if (session.savedToJournal) R.string.trade_saved else R.string.action_save_trade), fontWeight = FontWeight.SemiBold)
            }
        }
    }, bottom = {
        StatusRow(session, (outcome as? CalcOutcome.Invalid)?.let { UiText(it.message) }, result != null, stringResource(R.string.empty_averaging_prompt))
        LegsRow(inputs) { editor = it }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            PriceField(stringResource(R.string.new_position_label), inputs.newEntryText, "averaging.newEntry") { inputs.newEntryText = it }
            PriceField(stringResource(R.string.field_common_stop), inputs.stopText, "averaging.stop") { inputs.stopText = it }
        }
        ControlsRow(
            session, stringResource(R.string.field_risk_per_position), inputs.riskChoice, inputs.riskWholePercent, inputs.customRiskText, inputs.direction,
            onRisk = {
                if (it != inputs.riskChoice) {
                    inputs.riskChoice = it
                    env.analytics.logRiskSelected(AnalyticsScreen.AVERAGING, detail, it, inputs.riskWholePercent)
                }
            },
            onCustomRiskText = { inputs.customRiskText = it },
            onDirection = { inputs.direction = it },
        )
    })
    editor?.let { current -> LegEditorDialog(current, inputs) { editor = null } }
}

/** The open legs as ONE scrollable row of "entry × lots" chips, plus a trailing add chip. */
@Composable
private fun LegsRow(inputs: AveragingCalcInputs, onEdit: (LegEditor) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(stringResource(R.string.section_open_positions), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            inputs.legs.forEach { leg ->
                Text(
                    "${leg.entryText.ifBlank { "—" }} × ${leg.lotsText.ifBlank { "—" }}",
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = if (leg.isFilled) Color.Unspecified else MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier
                        .clip(ChipShape)
                        .background(MaterialTheme.colorScheme.surfaceVariant)
                        .clickable { onEdit(LegEditor(leg.id, leg.entryText, leg.lotsText)) }
                        .padding(horizontal = 12.dp, vertical = 9.dp),
                )
            }
            Row(
                Modifier
                    .clip(ChipShape)
                    .background(MaterialTheme.colorScheme.surfaceVariant)
                    .clickable { onEdit(LegEditor(null, "", "")) }
                    .testTag("averaging.addLeg")
                    .padding(horizontal = 12.dp, vertical = 9.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Filled.Add, null, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(4.dp))
                Text(stringResource(R.string.action_add_position), style = MaterialTheme.typography.bodyMedium)
            }
        }
    }
}

@Composable
private fun LegEditorDialog(editor: LegEditor, inputs: AveragingCalcInputs, onDismiss: () -> Unit) {
    var entry by remember { mutableStateOf(editor.entry) }
    var lots by remember { mutableStateOf(editor.lots) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(if (editor.id == null) R.string.action_add_position else R.string.averaging_position_alert_title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(
                    value = entry,
                    onValueChange = { entry = it },
                    label = { Text(stringResource(R.string.field_entry_price)) },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                )
                OutlinedTextField(
                    value = lots,
                    onValueChange = { lots = it },
                    label = { Text(stringResource(R.string.field_lots)) },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                )
            }
        },
        confirmButton = {
            TextButton(onClick = {
                inputs.commitLeg(editor.id, entry, lots)
                onDismiss()
            }) { Text(stringResource(R.string.action_done)) }
        },
        dismissButton = {
            Row {
                if (editor.id != null) {
                    TextButton(onClick = {
                        inputs.removeLeg(editor.id)
                        onDismiss()
                    }) { Text(stringResource(R.string.action_delete), color = MaterialTheme.colorScheme.error) }
                }
                TextButton(onClick = onDismiss) { Text(stringResource(R.string.action_cancel)) }
            }
        },
    )
}
