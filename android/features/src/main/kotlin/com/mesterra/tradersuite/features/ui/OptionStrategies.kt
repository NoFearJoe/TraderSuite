package com.mesterra.tradersuite.features.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Remove
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavBackStackEntry
import androidx.navigation.NavController
import com.mesterra.tradersuite.core.options.OptionType
import com.mesterra.tradersuite.core.options.PayoffBound
import com.mesterra.tradersuite.exchange.ExchangeID
import com.mesterra.tradersuite.exchange.OptionSummary
import com.mesterra.tradersuite.features.TrackScreen
import com.mesterra.tradersuite.features.AnalyticsScreen
import com.mesterra.tradersuite.features.LocalAppEnvironment
import com.mesterra.tradersuite.features.OptionOutcome
import com.mesterra.tradersuite.features.OptionStrategyEditorViewModel
import com.mesterra.tradersuite.features.R
import com.mesterra.tradersuite.features.StrategyLeg
import com.mesterra.tradersuite.features.StrategyTemplate
import com.mesterra.tradersuite.features.displayCode
import com.mesterra.tradersuite.features.formatDate
import com.mesterra.tradersuite.features.formatDecimal
import com.mesterra.tradersuite.features.formatMoney
import com.mesterra.tradersuite.features.formatPrice
import com.mesterra.tradersuite.features.formatStrike
import com.mesterra.tradersuite.features.parseDecimal
import com.mesterra.tradersuite.persistence.OptionStrategyEntity
import java.math.BigDecimal
import java.time.Instant
import java.util.UUID
import kotlin.math.abs
import kotlinx.coroutines.launch

private val StrategyTemplate.title: Int
    get() = when (this) {
        StrategyTemplate.BULL_SPREAD -> R.string.option_template_bull_spread
        StrategyTemplate.STRADDLE -> R.string.option_template_straddle
        StrategyTemplate.STRANGLE -> R.string.option_template_strangle
        StrategyTemplate.IRON_CONDOR -> R.string.option_template_iron_condor
        StrategyTemplate.COVERED_CALL -> R.string.option_template_covered_call
    }

/** Legs from the underlying's chain (one series per strategy), the exact payoff and a what-if. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OptionStrategyEditorScreen(id: UUID, exchange: ExchangeID, nav: NavController, entry: NavBackStackEntry) {
    TrackScreen(AnalyticsScreen.OPTION_STRATEGY_EDITOR)
    val env = LocalAppEnvironment.current
    val board = optionsBoard(nav, entry)
    var loaded by remember { mutableStateOf<Pair<OptionStrategyEntity, List<OptionSummary>>?>(null) }
    LaunchedEffect(id) {
        val entity = env.optionStrategies.all(exchange.rawValue).firstOrNull { it.id == id }
        if (entity == null) {
            nav.popBackStack()
        } else {
            loaded = entity to board.loadChain(entity.underlyingFamily, exchange)
        }
    }
    val ready = loaded
    if (ready == null) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
    } else {
        val model = viewModel(key = "option-strategy-$id") { OptionStrategyEditorViewModel(ready.first, env.optionStrategies, ready.second) }
        LaunchedEffect(Unit) { env.registry.optionChainProvider(exchange)?.let { model.autoFillFuturesPrice(it) } }
        EditorContent(model, exchange, nav)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun EditorContent(model: OptionStrategyEditorViewModel, exchange: ExchangeID, nav: NavController) {
    val scope = rememberCoroutineScope()
    var menu by remember { mutableStateOf(false) }
    var renaming by remember { mutableStateOf(false) }
    var showPicker by remember { mutableStateOf(false) }
    var pendingTemplate by remember { mutableStateOf<StrategyTemplate?>(null) }
    var needsPrice by remember { mutableStateOf(false) }
    val apply = { template: StrategyTemplate ->
        scope.launch { needsPrice = !model.applyTemplate(template) }
        Unit
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(model.name, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                navigationIcon = {
                    IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.android_back)) }
                },
                actions = {
                    Box {
                        IconButton(onClick = { menu = true }) { Icon(Icons.Filled.MoreVert, stringResource(R.string.option_templates)) }
                        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                            DropdownMenuItem(text = { Text(stringResource(R.string.option_strategy_rename)) }, onClick = {
                                menu = false
                                renaming = true
                            })
                            HorizontalDivider()
                            Text(
                                stringResource(R.string.option_templates),
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                            )
                            StrategyTemplate.entries.forEach { template ->
                                DropdownMenuItem(text = { Text(stringResource(template.title)) }, onClick = {
                                    menu = false
                                    if (model.legs.isEmpty()) apply(template) else pendingTemplate = template
                                })
                            }
                        }
                    }
                },
            )
        },
    ) { padding ->
        Column(Modifier.padding(padding).fillMaxSize().imePadding().testTag("strategyEditor.scroll").verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
            SectionTitle(stringResource(R.string.section_option_inputs))
            NumberField(stringResource(R.string.option_chain_futures_price), model.futuresPriceText) { text ->
                scope.launchNow { model.setFuturesPrice(text) }
            }
            model.expiration?.let { expiration ->
                ResultRow(stringResource(R.string.option_chain_series), formatDate(expiration, exchange.zone))
                model.daysToExpiry?.takeIf { it >= 0 }?.let { ResultRow(stringResource(R.string.option_days_left), it.toString()) }
            }
            if (needsPrice) ErrorText(stringResource(R.string.option_template_needs_price))
            model.underlyingSymbol?.let { FooterText(stringResource(R.string.option_chain_underlying_format, displayCode(it))) }

            SectionTitle(stringResource(R.string.option_legs_title))
            model.legs.forEach { leg ->
                LegRow(leg, model)
                HorizontalDivider()
            }
            AddLegButton(model) { showPicker = true }
            when {
                model.unpricedLegCount > 0 -> FooterText(stringResource(R.string.option_legs_unpriced_format, model.unpricedLegCount))
                model.legs.isEmpty() -> FooterText(stringResource(R.string.option_legs_empty_hint))
            }

            model.analysis?.let { analysis ->
                AnalysisSection(model, analysis, exchange)
                WhatIfSection(model, exchange)
            }
            Spacer(Modifier.height(24.dp))
        }
    }

    if (showPicker) LegPickerSheet(model, exchange) { showPicker = false }
    if (renaming) {
        TextInputDialog(
            stringResource(R.string.option_strategy_rename), model.name, stringResource(R.string.portfolios_name_placeholder), stringResource(R.string.action_save),
            onDismiss = { renaming = false },
        ) { scope.launch { model.rename(it) } }
    }
    pendingTemplate?.let { template ->
        ConfirmDialog(
            stringResource(R.string.option_template_replace_title),
            stringResource(R.string.option_template_replace_message),
            stringResource(R.string.option_template_replace_confirm),
            onDismiss = { pendingTemplate = null },
        ) { apply(template) }
    }
}

@Composable
private fun AddLegButton(model: OptionStrategyEditorViewModel, onPickOption: () -> Unit) {
    val scope = rememberCoroutineScope()
    var menu by remember { mutableStateOf(false) }
    Box {
        TextButton(onClick = { menu = true }) {
            Icon(Icons.Filled.Add, null, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(4.dp))
            Text(stringResource(R.string.option_leg_add))
        }
        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
            DropdownMenuItem(text = { Text(stringResource(R.string.option_leg_add_option)) }, onClick = {
                menu = false
                onPickOption()
            })
            DropdownMenuItem(text = { Text(stringResource(R.string.option_leg_add_futures_long)) }, onClick = {
                menu = false
                scope.launch { model.addUnderlyingLeg(true) }
            })
            DropdownMenuItem(text = { Text(stringResource(R.string.option_leg_add_futures_short)) }, onClick = {
                menu = false
                scope.launch { model.addUnderlyingLeg(false) }
            })
        }
    }
}

/** One leg: side + kind + strike, a quantity stepper, and the premium the payoff waits for. */
@Composable
private fun LegRow(leg: StrategyLeg, model: OptionStrategyEditorViewModel) {
    val scope = rememberCoroutineScope()
    val strike = parseDecimal(leg.strikeText)?.let { formatStrike(it) } ?: leg.strikeText
    val kind = when (leg.kind) {
        StrategyLeg.Kind.CALL -> "${stringResource(R.string.option_type_call)} $strike"
        StrategyLeg.Kind.PUT -> "${stringResource(R.string.option_type_put)} $strike"
        StrategyLeg.Kind.UNDERLYING -> stringResource(R.string.option_leg_futures)
    }
    Column(Modifier.padding(vertical = 6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                stringResource(if (leg.isLong) R.string.option_leg_side_long else R.string.option_leg_side_short),
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.SemiBold,
                color = if (leg.isLong) ProfitGreen else LossRed,
            )
            Spacer(Modifier.width(8.dp))
            Text(kind, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            IconButton(onClick = { scope.launch { model.updateLeg(leg.copy(quantity = maxOf(1, leg.quantity - 1))) } }, enabled = leg.quantity > 1) {
                Icon(Icons.Filled.Remove, null)
            }
            Text("×${leg.quantity}", style = MaterialTheme.typography.bodyMedium)
            IconButton(onClick = { scope.launch { model.updateLeg(leg.copy(quantity = minOf(1000, leg.quantity + 1))) } }, enabled = leg.quantity < 1000) {
                Icon(Icons.Filled.Add, null)
            }
            IconButton(onClick = { scope.launch { model.removeLeg(leg) } }) {
                Icon(Icons.Filled.Delete, stringResource(R.string.action_delete), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        NumberField(
            stringResource(if (leg.kind == StrategyLeg.Kind.UNDERLYING) R.string.option_leg_entry_price else R.string.field_premium_points),
            leg.premiumText,
        ) { text -> scope.launchNow { model.updateLeg(leg.copy(premiumText = text)) } }
    }
}

@Composable
private fun AnalysisSection(model: OptionStrategyEditorViewModel, analysis: OptionStrategyEditorViewModel.Analysis, exchange: ExchangeID) {
    val point = model.pointValue
    val suffix = stringResource(R.string.option_points_suffix)
    val amount = { points: BigDecimal ->
        if (point != null) formatMoney(points * point, exchange.currencyCode) else "${formatDecimal(points)} $suffix"
    }
    // Breakevens can be divisions: show them at the precision of the strikes, not 38 digits.
    val tick = model.legs.mapNotNull { parseDecimal(it.strikeText) }.maxByOrNull { it.stripTrailingZeros().scale() } ?: BigDecimal.ONE
    val priceText = { price: BigDecimal -> formatPrice(price, tick) }
    val bound = { value: PayoffBound ->
        when (value) {
            PayoffBound.Unlimited -> null
            is PayoffBound.Amount -> amount(value.value)
        }
    }
    val unlimited = stringResource(R.string.option_strategy_unlimited)

    SectionTitle(stringResource(R.string.option_strategy_payoff), Modifier.testTag("strategyEditor.payoff"))
    PayoffChart(analysis, priceText, amount)
    if (analysis.breakevens.isNotEmpty()) {
        ResultRow(stringResource(R.string.option_strategy_breakevens), analysis.breakevens.joinToString(" · ", transform = priceText))
    }
    ResultRow(stringResource(R.string.option_strategy_max_profit), bound(analysis.maxProfit) ?: unlimited)
    ResultRow(stringResource(R.string.option_strategy_max_loss), bound(analysis.maxLoss) ?: unlimited)
    FooterText(stringResource(R.string.option_strategy_payoff_footer))
}

/**
 * The expiration payoff: one line, so no legend (the section title names it). A recessive dashed zero
 * line, ringed markers on the breakevens, min/max labels, and press-and-drag for the exact value at
 * any price, since a touch screen has no hover. The rows under it carry the same facts as text.
 */
@Composable
private fun PayoffChart(
    analysis: OptionStrategyEditorViewModel.Analysis,
    priceText: (BigDecimal) -> String,
    amountText: (BigDecimal) -> String,
) {
    val profile = analysis.profile
    if (profile.size < 2) return
    val line = MaterialTheme.colorScheme.primary
    val surface = MaterialTheme.colorScheme.surface
    val axis = MaterialTheme.colorScheme.outline
    val muted = MaterialTheme.typography.labelSmall
    val mutedColor = MaterialTheme.colorScheme.onSurfaceVariant

    val xs = remember(profile) { profile.map { it.underlying.toDouble() } }
    val ys = remember(profile) { profile.map { it.profit.toDouble() } }
    val minX = xs.first()
    val maxX = xs.last()
    // Always includes zero: the zero line is what the chart is read against.
    val low = profile.minOf { it.profit }.min(BigDecimal.ZERO)
    val high = profile.maxOf { it.profit }.max(BigDecimal.ZERO)
    val minY = low.toDouble()
    val spanY = (high.toDouble() - minY).takeIf { it > 0 } ?: 1.0
    var inspected by remember(profile) { mutableStateOf<Int?>(null) }

    val readout = inspected?.let { profile.getOrNull(it) }
    Text(
        readout?.let { "${priceText(it.underlying)} → ${amountText(it.profit)}" } ?: " ",
        style = MaterialTheme.typography.bodySmall,
        fontWeight = FontWeight.SemiBold,
        modifier = Modifier.padding(bottom = 4.dp),
    )
    // The labels sit beside and under the plot, never on it: the line reaches every corner.
    Row(Modifier.fillMaxWidth().height(216.dp)) {
        Column(Modifier.weight(1f)) {
            Canvas(
                Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .semantics {
                        contentDescription = profile.first().let { "${priceText(it.underlying)}: ${amountText(it.profit)}" } + " … " +
                            profile.last().let { "${priceText(it.underlying)}: ${amountText(it.profit)}" }
                    }
                    .pointerInput(profile) {
                        detectTapGestures(onPress = { offset ->
                            inspected = nearestIndex(xs, minX + (offset.x / size.width) * (maxX - minX))
                            tryAwaitRelease()
                        })
                    }
                    .pointerInput(profile) {
                        // Horizontal only: a vertical drag must keep scrolling the page.
                        detectHorizontalDragGestures { change, _ ->
                            inspected = nearestIndex(xs, minX + (change.position.x / size.width) * (maxX - minX))
                        }
                    },
            ) {
                val px = { x: Double -> ((x - minX) / (maxX - minX)).toFloat() * size.width }
                val py = { y: Double -> (1 - (y - minY) / spanY).toFloat() * size.height }
                drawLine(
                    axis,
                    Offset(0f, py(0.0)),
                    Offset(size.width, py(0.0)),
                    strokeWidth = 1.dp.toPx(),
                    pathEffect = PathEffect.dashPathEffect(floatArrayOf(4.dp.toPx(), 4.dp.toPx())),
                )
                val path = Path().apply {
                    xs.indices.forEach { i ->
                        if (i == 0) moveTo(px(xs[i]), py(ys[i])) else lineTo(px(xs[i]), py(ys[i]))
                    }
                }
                drawPath(path, line, style = Stroke(width = 2.dp.toPx()))
                analysis.breakevens.forEach { breakeven ->
                    val center = Offset(px(breakeven.toDouble()), py(0.0))
                    drawCircle(surface, radius = 6.dp.toPx(), center = center)
                    drawCircle(line, radius = 4.dp.toPx(), center = center)
                }
                inspected?.let { i ->
                    val x = px(xs[i])
                    drawLine(axis, Offset(x, 0f), Offset(x, size.height), strokeWidth = 1.dp.toPx())
                    drawCircle(surface, radius = 6.dp.toPx(), center = Offset(x, py(ys[i])))
                    drawCircle(line, radius = 4.dp.toPx(), center = Offset(x, py(ys[i])))
                }
            }
            Row(Modifier.fillMaxWidth().padding(top = 2.dp)) {
                Text(priceText(profile.first().underlying), style = muted, color = mutedColor)
                Spacer(Modifier.weight(1f))
                Text(priceText(profile.last().underlying), style = muted, color = mutedColor)
            }
        }
        Spacer(Modifier.width(8.dp))
        Column(Modifier.fillMaxHeight().padding(bottom = 18.dp), horizontalAlignment = Alignment.End) {
            Text(amountText(high), style = muted, color = mutedColor)
            Spacer(Modifier.weight(1f))
            Text(amountText(low), style = muted, color = mutedColor)
        }
    }
}

private fun nearestIndex(xs: List<Double>, x: Double): Int = xs.indices.minBy { abs(xs[it] - x) }

@Composable
private fun WhatIfSection(model: OptionStrategyEditorViewModel, exchange: ExchangeID) {
    val scope = rememberCoroutineScope()
    val suffix = stringResource(R.string.option_points_suffix)
    SectionTitle(stringResource(R.string.section_what_if))
    NumberField(stringResource(R.string.field_whatif_futures), model.whatIfFuturesText) { text -> scope.launchNow { model.setWhatIfFutures(text) } }
    NumberField(stringResource(R.string.field_whatif_vol), model.whatIfVolText) { text -> scope.launchNow { model.setWhatIfVol(text) } }
    NumberField(stringResource(R.string.field_whatif_days), model.whatIfDaysText, keyboardType = KeyboardType.Number, placeholder = "0") { text -> scope.launchNow { model.setWhatIfDays(text) } }
    when (val whatIf = model.whatIf) {
        OptionOutcome.Empty -> Unit
        is OptionOutcome.Invalid -> ErrorText(whatIf.message.resolve())
        is OptionOutcome.Value -> {
            val output = whatIf.value
            val value = output.profitMoney
            ResultRow(
                if (output.remainingDays == 0) stringResource(R.string.option_strategy_whatif_expiry) else stringResource(R.string.option_whatif_result_days, output.remainingDays),
                if (value != null) {
                    signedText(value) { formatMoney(it, exchange.currencyCode) }
                } else {
                    signedText(output.profitPoints) { "${formatDecimal(it)} $suffix" }
                },
                valueColor = profitColor(output.profitPoints),
            )
        }
    }
    FooterText(stringResource(R.string.option_strategy_whatif_footer))
}

/** Side, type, series (locked once one exists) and the strike. Tapping a strike adds the leg. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun LegPickerSheet(model: OptionStrategyEditorViewModel, exchange: ExchangeID, onDismiss: () -> Unit) {
    val screenScope = rememberCoroutineScope()
    var isLong by remember { mutableStateOf(true) }
    var type by remember { mutableStateOf(OptionType.CALL) }
    var series by remember { mutableStateOf<Instant?>(model.candidateSeries.firstOrNull()) }
    val rows = remember(series) { series?.let(model::strikeRows).orEmpty() }
    val candidates = remember(rows, type) { rows.mapNotNull { if (type == OptionType.CALL) it.call else it.put } }

    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxSize()) {
            Column(FormModifier) {
                Text(stringResource(R.string.option_leg_add_option), style = MaterialTheme.typography.titleLarge)
                Spacer(Modifier.height(8.dp))
                SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                    listOf(true to R.string.trade_direction_buy, false to R.string.trade_direction_sell).forEachIndexed { index, (value, title) ->
                        SegmentedButton(selected = isLong == value, onClick = { isLong = value }, shape = SegmentedButtonDefaults.itemShape(index, 2)) { Text(stringResource(title)) }
                    }
                }
                Spacer(Modifier.height(8.dp))
                SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                    listOf(OptionType.CALL to R.string.option_type_call, OptionType.PUT to R.string.option_type_put).forEachIndexed { index, (value, title) ->
                        SegmentedButton(selected = type == value, onClick = { type = value }, shape = SegmentedButtonDefaults.itemShape(index, 2)) { Text(stringResource(title)) }
                    }
                }
                SeriesRow(series?.let { formatDate(it, exchange.zone) } ?: "—", model.candidateSeries.map { it to formatDate(it, exchange.zone) }) { series = it }
                SectionTitle(stringResource(R.string.option_chain_strike))
            }
            LazyColumn(Modifier.fillMaxSize()) {
                items(candidates, key = { it.symbol }) { option ->
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .clickable {
                                screenScope.launch {
                                    model.addLeg(option, isLong)
                                    onDismiss()
                                }
                            }
                            .padding(horizontal = 16.dp, vertical = 12.dp),
                    ) {
                        Text(formatStrike(option.strike), Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
                        val cell = option.marginBuy?.let { formatMoney(it, exchange.currencyCode) } ?: option.referencePremium?.let { formatDecimal(it) }
                        cell?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                    }
                    HorizontalDivider()
                }
            }
        }
    }
}
