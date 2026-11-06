package com.mesterra.tradersuite.features.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.AddCircleOutline
import androidx.compose.material.icons.filled.AutoFixHigh
import androidx.compose.material.icons.filled.Cancel
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.EventBusy
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.rememberDatePickerState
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavController
import com.mesterra.tradersuite.exchange.BondSummary
import com.mesterra.tradersuite.exchange.ExchangeID
import com.mesterra.tradersuite.features.TrackScreen
import com.mesterra.tradersuite.features.AnalyticsScreen
import com.mesterra.tradersuite.features.BondBucketStrategyFactory
import com.mesterra.tradersuite.features.BondReliability
import com.mesterra.tradersuite.features.BondStrategyEditorViewModel
import com.mesterra.tradersuite.features.BondStrategyKind
import com.mesterra.tradersuite.features.LadderEditorViewModel
import com.mesterra.tradersuite.features.LadderGrid
import com.mesterra.tradersuite.features.LadderStrategy
import com.mesterra.tradersuite.features.LocalAppEnvironment
import com.mesterra.tradersuite.features.PortfolioListViewModel
import com.mesterra.tradersuite.features.R
import com.mesterra.tradersuite.features.RungBond
import com.mesterra.tradersuite.features.formatDate
import com.mesterra.tradersuite.features.formatDecimal
import com.mesterra.tradersuite.features.formatMoney
import com.mesterra.tradersuite.persistence.BondPositionEntity
import java.time.Duration
import java.time.Instant
import java.time.Month
import java.time.ZoneOffset
import java.time.format.TextStyle
import java.util.UUID
import kotlinx.coroutines.launch

private val BondStrategyKind.title: Int
    get() = when (this) {
        BondStrategyKind.BULLET -> R.string.strategy_bullet_title
        BondStrategyKind.BARBELL -> R.string.strategy_barbell_title
        BondStrategyKind.INCOME -> R.string.strategy_income_title
    }

private val BondStrategyKind.subtitle: Int
    get() = when (this) {
        BondStrategyKind.BULLET -> R.string.strategy_bullet_subtitle
        BondStrategyKind.BARBELL -> R.string.strategy_barbell_subtitle
        BondStrategyKind.INCOME -> R.string.strategy_income_subtitle
    }

private val BondStrategyKind.info: Int
    get() = when (this) {
        BondStrategyKind.BULLET -> R.string.strategy_bullet_info
        BondStrategyKind.BARBELL -> R.string.strategy_barbell_info
        BondStrategyKind.INCOME -> R.string.strategy_income_info
    }

/** The editors' bar: back + delete. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun EditorBar(nav: NavController, onDelete: () -> Unit) {
    TopAppBar(
        title = { Text(stringResource(R.string.strategy_editor_title)) },
        navigationIcon = {
            IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.android_back)) }
        },
        actions = {
            IconButton(onClick = onDelete) { Icon(Icons.Filled.Delete, stringResource(R.string.ladder_delete)) }
        },
    )
}

/** Apply's confirmation: spells out what it will and will not touch, and what happens to the rest. */
@Composable
private fun ApplyDialog(message: String, hasUnassigned: Boolean, onDismiss: () -> Unit, onApply: (keepingUnassigned: Boolean) -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.ladder_apply_confirm_title)) },
        text = { Text(message) },
        confirmButton = {
            Column(horizontalAlignment = Alignment.End) {
                if (hasUnassigned) {
                    TextButton(onClick = { onDismiss(); onApply(true) }) { Text(stringResource(R.string.ladder_apply_keep)) }
                    TextButton(onClick = { onDismiss(); onApply(false) }) {
                        Text(stringResource(R.string.ladder_apply_remove), color = MaterialTheme.colorScheme.error)
                    }
                } else {
                    TextButton(onClick = { onDismiss(); onApply(false) }) { Text(stringResource(R.string.ladder_apply)) }
                }
                TextButton(onClick = onDismiss) { Text(stringResource(R.string.portfolio_alert_cancel)) }
            }
        },
    )
}

/** The draft's exits: back to the portfolio's state, or onto it. */
@Composable
private fun DraftActions(canApply: Boolean, onReset: () -> Unit, onApply: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(top = 16.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        OutlinedButton(onClick = onReset, modifier = Modifier.weight(1f)) { Text(stringResource(R.string.ladder_reset), maxLines = 1, overflow = TextOverflow.Ellipsis) }
        Button(onClick = onApply, enabled = canApply, modifier = Modifier.weight(1f)) { Text(stringResource(R.string.ladder_apply), maxLines = 1, overflow = TextOverflow.Ellipsis) }
    }
}

@Composable
private fun UnassignedSection(title: Int, footer: Int, positions: List<BondPositionEntity>) {
    if (positions.isEmpty()) return
    val pieces = stringResource(R.string.portfolio_pieces_suffix)
    SectionTitle(stringResource(title))
    positions.forEach { ResultRow(it.displayName, "${it.quantity} $pieces") }
    FooterText(stringResource(footer))
}

/** One seated bond: name, maturity, the editable price, removal. */
@Composable
private fun SeatedBondRow(bond: RungBond, currency: String, onPrice: (String) -> Unit, onRemove: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(bond.displayName, style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
            bond.maturityDate?.let {
                Text(stringResource(R.string.bond_maturity_until, formatDate(it)), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        if (bond.isPriceFallback == true) {
            Icon(Icons.Filled.Warning, stringResource(R.string.strategy_price_fallback_warning), tint = WarningOrange, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(4.dp))
        }
        NumberField(stringResource(R.string.portfolio_price_placeholder), bond.priceString, Modifier.width(128.dp), suffix = currency, onChange = onPrice)
        IconButton(onClick = onRemove) { Icon(Icons.Filled.Cancel, stringResource(R.string.action_delete), tint = MaterialTheme.colorScheme.onSurfaceVariant) }
    }
}

/** Pick a bond: pre-filtered candidates, narrowed by a search. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun BondPickerSheet(
    title: String,
    isLoading: Boolean,
    emptyTitle: String,
    emptyDescription: String?,
    onDismiss: () -> Unit,
    candidates: suspend (query: String) -> List<BondSummary>,
    onPick: (BondSummary) -> Unit,
) {
    var query by remember { mutableStateOf("") }
    var results by remember { mutableStateOf(emptyList<BondSummary>()) }
    var loaded by remember { mutableStateOf(false) }
    LaunchedEffect(query) {
        results = candidates(query)
        loaded = true
    }
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxSize().imePadding()) {
            Text(title, style = MaterialTheme.typography.titleLarge, modifier = FormModifier)
            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                placeholder = { Text(stringResource(R.string.bonds_search_prompt), maxLines = 1) },
                leadingIcon = { Icon(Icons.Filled.Search, null) },
                singleLine = true,
                modifier = FormModifier.padding(vertical = 8.dp),
            )
            when {
                !loaded || isLoading -> Box(Modifier.fillMaxWidth().padding(48.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
                results.isEmpty() -> EmptyState(Icons.Filled.EventBusy, emptyTitle, description = emptyDescription)
                else -> LazyColumn(Modifier.fillMaxSize()) {
                    items(results, key = { it.symbol }) { summary ->
                        Row(Modifier.fillMaxWidth().clickable { onPick(summary) }.padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(summary.displayName, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    summary.maturityDate?.let {
                                        Text(stringResource(R.string.bond_maturity_until, formatDate(it)), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    }
                                    BondReliability.stars(summary.listingLevel)?.let { ReliabilityStars(it, 10.dp) }
                                }
                            }
                            summary.couponPercent?.let { Text("${formatDecimal(it)} %", style = MaterialTheme.typography.bodyMedium) }
                        }
                        HorizontalDivider()
                    }
                }
            }
        }
    }
}

/**
 * A portfolio's ladder: budget, the rung grid with its bonds, and the allocation with the maturity
 * staircase. A DRAFT built from the portfolio: "reset" re-seeds it, "apply" replaces the positions.
 */
@Composable
fun LadderEditorScreen(portfolioID: UUID, nav: NavController) {
    TrackScreen(AnalyticsScreen.BOND_LADDER_EDITOR)
    val env = LocalAppEnvironment.current
    val model = viewModel(key = "ladder-$portfolioID") {
        LadderEditorViewModel(portfolioID, env.ladders, env.portfolios, env.bonds, env.registry)
    }
    val scope = rememberCoroutineScope()
    var pickerRung by remember { mutableStateOf<Int?>(null) }
    var confirmApply by remember { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf(false) }
    val currency = model.exchange.currencyCode
    val output = model.output

    LaunchedEffect(Unit) { model.load() }

    Scaffold(topBar = { EditorBar(nav) { confirmDelete = true } }) { padding ->
        Column(Modifier.padding(padding).fillMaxSize().imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
            model.errorMessage?.let { ErrorText(it.resolve()) }
            SectionTitle(stringResource(R.string.ladder_section_budget))
            NumberField(stringResource(R.string.ladder_budget_field, currency), model.budgetText) { text ->
                scope.launchNow { model.setBudget(text) }
            }

            SectionTitle(stringResource(R.string.ladder_section_rungs))
            model.targetDates.forEachIndexed { index, target ->
                Row(Modifier.fillMaxWidth().clickable { pickerRung = index }.padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.ladder_rung_format, index + 1, formatDate(target)), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
                    Icon(Icons.Filled.AddCircleOutline, stringResource(R.string.strategy_add_bond), tint = MaterialTheme.colorScheme.primary)
                }
                model.bonds(index).forEachIndexed { bondIndex, bond ->
                    SeatedBondRow(
                        bond, currency,
                        onPrice = { text -> scope.launchNow { model.setPrice(text, bondIndex, index) } },
                        onRemove = { scope.launch { model.removeBond(bondIndex, index) } },
                    )
                }
                HorizontalDivider()
            }
            FooterText(stringResource(R.string.ladder_rungs_footer))
            if (model.hasFallbackPrices) WarningLabel(stringResource(R.string.strategy_price_fallback_warning))

            UnassignedSection(R.string.ladder_unassigned_section, R.string.ladder_unassigned_footer, model.unassignedPositions)

            SectionTitle(stringResource(R.string.ladder_section_result))
            if (output == null) {
                FooterText(stringResource(R.string.ladder_result_hint))
            } else {
                model.ladder?.let { ladder -> MaturityStaircase(ladder.startDate, model.targetDates.last(), output.rungAllocations) }
                output.rungAllocations.forEach { rung ->
                    rung.entries.forEach { entry ->
                        Row(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
                            Column(Modifier.weight(1f)) {
                                Text(entry.bond.displayName, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(stringResource(R.string.ladder_rung_short_format, rung.index + 1), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                            Column(horizontalAlignment = Alignment.End) {
                                // A rung the slice cannot afford is a planning problem: make it visible.
                                Text(
                                    stringResource(R.string.ladder_quantity_format, entry.quantity),
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = if (entry.quantity == 0) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface,
                                )
                                Text(formatMoney(entry.cost, currency), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                    }
                }
                ResultRow(stringResource(R.string.ladder_per_rung), formatMoney(output.perRungBudget, currency))
                ResultRow(stringResource(R.string.ladder_total_cost), formatMoney(output.totalCost, currency))
                ResultRow(stringResource(R.string.ladder_remainder), formatMoney(output.remainder, currency))
            }
            DraftActions(output != null, onReset = { scope.launch { model.resetToPortfolio() } }, onApply = { confirmApply = true })
            FooterText(stringResource(R.string.ladder_actions_footer))
            Spacer(Modifier.height(24.dp))
        }
    }

    pickerRung?.let { rung ->
        val target = model.targetDates.getOrNull(rung)
        BondPickerSheet(
            title = target?.let { stringResource(R.string.ladder_picker_title, formatDate(it)) }.orEmpty(),
            isLoading = model.isLoadingMarket,
            emptyTitle = stringResource(R.string.ladder_picker_empty_title),
            emptyDescription = stringResource(R.string.ladder_picker_empty_description),
            onDismiss = { pickerRung = null },
            candidates = { model.candidates(rung, it) },
        ) { summary ->
            pickerRung = null
            scope.launch { model.addBond(summary, rung) }
        }
    }
    if (confirmApply) {
        val unassigned = model.unassignedPositions.size
        val parts = buildList {
            add(stringResource(R.string.ladder_apply_confirm_message))
            if (unassigned > 0) add(stringResource(R.string.ladder_apply_unassigned_format, unassigned))
            if (model.emptyRungCount > 0) add(stringResource(R.string.ladder_apply_empty_format, model.emptyRungCount))
        }
        ApplyDialog(parts.joinToString("\n\n"), unassigned > 0, onDismiss = { confirmApply = false }) { keep ->
            scope.launch { if (model.applyToPortfolio(keep)) nav.popBackStack() }
        }
    }
    if (confirmDelete) {
        ConfirmDialog(
            stringResource(R.string.ladder_delete_confirm_title), stringResource(R.string.ladder_delete_confirm_message), stringResource(R.string.ladder_delete),
            onDismiss = { confirmDelete = false },
        ) { scope.launch { if (model.deleteStrategy()) nav.popBackStack() } }
    }
}

/** The rungs as bars from the ladder's start to each maturity: the staircase, shortest to longest. */
@Composable
private fun MaturityStaircase(start: Instant, end: Instant, rungs: List<LadderEditorViewModel.RungAllocation>) {
    val total = Duration.between(start, end).toDays().coerceAtLeast(1)
    Column(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        rungs.forEach { rung ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.ladder_rung_short_format, rung.index + 1), style = MaterialTheme.typography.labelSmall, modifier = Modifier.width(64.dp), maxLines = 1)
                val fraction = (Duration.between(start, rung.targetDate).toDays().toFloat() / total).coerceIn(0.02f, 1f)
                Box(Modifier.weight(1f)) {
                    Box(Modifier.fillMaxWidth(fraction).height(12.dp).clip(RoundedCornerShape(3.dp)).background(MaterialTheme.colorScheme.primary))
                }
            }
        }
    }
}

/** The bucket-strategy editor (bullet / barbell / income). */
@Composable
fun BondStrategyEditorScreen(portfolioID: UUID, kindRaw: String, nav: NavController) {
    TrackScreen(AnalyticsScreen.BOND_STRATEGY_EDITOR)
    val env = LocalAppEnvironment.current
    val model = viewModel(key = "strategy-$portfolioID-$kindRaw") {
        BondStrategyEditorViewModel(portfolioID, kindRaw, env.bondStrategies, env.portfolios, env.bonds, env.registry)
    }
    val scope = rememberCoroutineScope()
    var pickerBucket by remember { mutableStateOf<Int?>(null) }
    var confirmApply by remember { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf(false) }
    var isAutoFilling by remember { mutableStateOf(false) }
    val currency = model.exchange.currencyCode
    val output = model.output

    LaunchedEffect(Unit) { model.load() }

    Scaffold(topBar = { EditorBar(nav) { confirmDelete = true } }) { padding ->
        Column(Modifier.padding(padding).fillMaxSize().imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
            model.errorMessage?.let { ErrorText(it.resolve()) }
            StrategyParameters(model)
            SectionTitle(stringResource(R.string.ladder_section_budget))
            NumberField(stringResource(R.string.ladder_budget_field, currency), model.budgetText) { text ->
                scope.launchNow { model.setBudget(text) }
            }
            if (model.kind == BondStrategyKind.INCOME) {
                IncomeCoverage(model, isAutoFilling) {
                    scope.launch {
                        isAutoFilling = true
                        model.autoFillIncome()
                        isAutoFilling = false
                    }
                }
            }
            (0 until model.bucketCount).forEach { bucket ->
                SectionTitle(bucketTitle(model, bucket))
                model.bonds(bucket).forEachIndexed { bondIndex, bond ->
                    SeatedBondRow(
                        bond, currency,
                        onPrice = { text -> scope.launchNow { model.setPrice(text, bondIndex, bucket) } },
                        onRemove = { scope.launch { model.removeBond(bondIndex, bucket) } },
                    )
                }
                TextButton(onClick = { pickerBucket = bucket }) {
                    Icon(Icons.Filled.Add, null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(4.dp))
                    Text(stringResource(R.string.strategy_add_bond))
                }
                if (model.hasFallbackPrices(bucket)) WarningLabel(stringResource(R.string.strategy_price_fallback_warning))
            }
            UnassignedSection(R.string.strategy_unassigned_section, R.string.strategy_unassigned_footer, model.unassignedPositions)
            if (output != null) {
                val pieces = stringResource(R.string.portfolio_pieces_suffix)
                SectionTitle(stringResource(R.string.strategy_allocation_section))
                output.bucketAllocations.flatMap { it.entries }.forEach { entry ->
                    ResultRow(entry.bond.displayName, "${entry.quantity} $pieces · ${formatMoney(entry.cost, currency)}")
                }
                ResultRow(stringResource(R.string.ladder_total_cost), formatMoney(output.totalCost, currency))
                ResultRow(stringResource(R.string.ladder_remainder), formatMoney(output.remainder, currency))
                FooterText(stringResource(R.string.strategy_allocation_footer))
            }
            DraftActions(output != null, onReset = { scope.launch { model.resetToPortfolio() } }, onApply = { confirmApply = true })
            Spacer(Modifier.height(24.dp))
        }
    }

    pickerBucket?.let { bucket ->
        BondPickerSheet(
            title = stringResource(R.string.strategy_add_bond),
            isLoading = model.isLoadingMarket,
            emptyTitle = stringResource(R.string.strategy_picker_empty),
            emptyDescription = null,
            onDismiss = { pickerBucket = null },
            candidates = { model.candidates(bucket, it) },
        ) { summary ->
            pickerBucket = null
            scope.launch { model.addBond(summary, bucket) }
        }
    }
    if (confirmApply) {
        val unassigned = model.unassignedPositions.size
        val parts = buildList {
            add(stringResource(R.string.strategy_apply_confirm_message))
            if (unassigned > 0) add(stringResource(R.string.ladder_apply_unassigned_format, unassigned))
            if (model.kind == BondStrategyKind.BARBELL && model.emptyBucketCount > 0) add(stringResource(R.string.strategy_apply_empty_format, model.emptyBucketCount))
        }
        ApplyDialog(parts.joinToString("\n\n"), unassigned > 0, onDismiss = { confirmApply = false }) { keep ->
            scope.launch { if (model.applyToPortfolio(keep)) nav.popBackStack() }
        }
    }
    if (confirmDelete) {
        ConfirmDialog(
            stringResource(R.string.ladder_delete_confirm_title), stringResource(R.string.strategy_delete_confirm_message), stringResource(R.string.ladder_delete),
            onDismiss = { confirmDelete = false },
        ) { scope.launch { if (model.deleteStrategy()) nav.popBackStack() } }
    }
}

@Composable
private fun bucketTitle(model: BondStrategyEditorViewModel, bucket: Int): String = when (model.kind) {
    BondStrategyKind.BULLET -> stringResource(R.string.strategy_bucket_bullet)
    BondStrategyKind.BARBELL ->
        if (bucket == 0) {
            stringResource(R.string.strategy_bucket_short_format, model.payload.shortMaxYears ?: 3)
        } else {
            stringResource(R.string.strategy_bucket_long_format, model.payload.longMinYears ?: 10)
        }
    BondStrategyKind.INCOME -> stringResource(R.string.strategy_bucket_income)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun StrategyParameters(model: BondStrategyEditorViewModel) {
    val scope = rememberCoroutineScope()
    val payload = model.payload
    when (model.kind) {
        BondStrategyKind.BULLET -> {
            var picking by remember { mutableStateOf(false) }
            val target = payload.targetDate ?: Instant.now()
            SectionTitle(stringResource(R.string.section_parameters))
            Row(Modifier.fillMaxWidth().clickable { picking = true }.padding(vertical = 10.dp)) {
                Text(stringResource(R.string.strategy_bullet_target), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
                Text(formatDate(target), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.primary)
            }
            val months = payload.windowMonths ?: 6
            StepperRow(stringResource(R.string.strategy_bullet_window_format, months), months, 1..24) { scope.launch { model.setWindowMonths(it) } }
            FooterText(stringResource(R.string.strategy_bullet_params_footer))
            if (picking) {
                // The picker works in UTC days: carry the Moscow calendar day across.
                val day = target.atZone(LadderGrid.zone).toLocalDate()
                val state = rememberDatePickerState(initialSelectedDateMillis = day.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli())
                DatePickerDialog(
                    onDismissRequest = { picking = false },
                    confirmButton = {
                        TextButton(onClick = {
                            picking = false
                            state.selectedDateMillis?.let { millis ->
                                val chosen = Instant.ofEpochMilli(millis).atZone(ZoneOffset.UTC).toLocalDate()
                                scope.launch { model.setTargetDate(chosen.atStartOfDay(LadderGrid.zone).toInstant()) }
                            }
                        }) { Text(stringResource(R.string.action_done)) }
                    },
                    dismissButton = { TextButton(onClick = { picking = false }) { Text(stringResource(R.string.portfolio_alert_cancel)) } },
                ) { DatePicker(state = state) }
            }
        }
        BondStrategyKind.BARBELL -> {
            val share = payload.shortSharePercent ?: 50
            val short = payload.shortMaxYears ?: 3
            val long = payload.longMinYears ?: 10
            SectionTitle(stringResource(R.string.section_parameters))
            StepperRow(stringResource(R.string.strategy_barbell_share_format, share, 100 - share), share, 10..90, step = 5) { scope.launch { model.setShortShare(it) } }
            StepperRow(stringResource(R.string.strategy_barbell_short_format, short), short, 1..10) { scope.launch { model.setShortMaxYears(it) } }
            StepperRow(stringResource(R.string.strategy_barbell_long_format, long), long, 2..30) { scope.launch { model.setLongMinYears(it) } }
            FooterText(stringResource(R.string.strategy_barbell_params_footer))
        }
        BondStrategyKind.INCOME -> Unit
    }
}

@Composable
private fun IncomeCoverage(model: BondStrategyEditorViewModel, isAutoFilling: Boolean, onAutoFill: () -> Unit) {
    val covered = model.coveredMonths
    val locale = LocalConfiguration.current.locales[0]
    SectionTitle(stringResource(R.string.strategy_income_coverage))
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        (1..12).chunked(6).forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                row.forEach { month ->
                    val isCovered = month in covered
                    Text(
                        Month.of(month).getDisplayName(TextStyle.SHORT_STANDALONE, locale).uppercase(locale),
                        style = MaterialTheme.typography.labelSmall,
                        maxLines = 1,
                        textAlign = TextAlign.Center,
                        color = if (isCovered) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier
                            .weight(1f)
                            .clip(RoundedCornerShape(6.dp))
                            .background(if (isCovered) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceVariant)
                            .padding(vertical = 6.dp),
                    )
                }
            }
        }
    }
    TextButton(onClick = onAutoFill, enabled = !isAutoFilling && covered.size < 12) {
        if (isAutoFilling) {
            CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
            Spacer(Modifier.width(6.dp))
            Text(stringResource(R.string.strategy_income_autofill_loading))
        } else {
            Icon(Icons.Filled.AutoFixHigh, null, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(6.dp))
            Text(stringResource(R.string.strategy_income_autofill))
        }
    }
    FooterText(stringResource(if (covered.size == 12) R.string.strategy_income_coverage_full else R.string.strategy_income_coverage_footer))
}

/**
 * "Create by strategy": an optional name plus the strategy list with info buttons. Picking one creates
 * the portfolio as STRATEGY-MANAGED with its draft (the ladder asks for term × step first) and opens it.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun StrategyCreateScreen(exchange: ExchangeID, nav: NavController) {
    val env = LocalAppEnvironment.current
    val list = viewModel(key = "create-$exchange") { PortfolioListViewModel(env.portfolios, exchange, env.ladders, env.bondStrategies) }
    val scope = rememberCoroutineScope()
    var name by remember { mutableStateOf("") }
    var info by remember { mutableStateOf<BondStrategyKind?>(null) }
    var ladderInfo by remember { mutableStateOf(false) }
    var ladderSetup by remember { mutableStateOf(false) }
    val titles = BondStrategyKind.entries.associateWith { stringResource(it.title) }
    val ladderTitle = stringResource(R.string.strategy_ladder_title)

    fun open(id: UUID) = nav.navigate(PortfolioRoute(id.toString())) { popUpTo<StrategyCreateRoute> { inclusive = true } }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.portfolios_create_by_strategy), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                navigationIcon = {
                    IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.android_back)) }
                },
            )
        },
    ) { padding ->
        Column(Modifier.padding(padding).fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
            OutlinedTextField(
                value = name,
                onValueChange = { name = it },
                label = { Text(stringResource(R.string.portfolios_name_placeholder)) },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            SectionTitle(stringResource(R.string.strategies_title))
            StrategyRow(ladderTitle, stringResource(R.string.strategy_ladder_subtitle), onInfo = { ladderInfo = true }) { ladderSetup = true }
            BondStrategyKind.entries.forEach { kind ->
                StrategyRow(titles.getValue(kind), stringResource(kind.subtitle), onInfo = { info = kind }) {
                    scope.launch {
                        val portfolio = list.create(name, titles.getValue(kind), isStrategyManaged = true)
                        BondBucketStrategyFactory.create(kind, portfolio, titles.getValue(kind), env.bondStrategies, env.portfolios, env.bonds)
                        open(portfolio.id)
                    }
                }
            }
            FooterText(stringResource(R.string.portfolio_create_strategy_intro))
        }
    }

    if (ladderSetup) {
        LadderSetupDialog(onDismiss = { ladderSetup = false }) { termYears, stepMonths, ladderName ->
            ladderSetup = false
            scope.launch {
                val portfolio = list.create(name, ladderTitle, isStrategyManaged = true)
                LadderStrategy.createLadder(portfolio, termYears, stepMonths, ladderName, env.ladders, env.portfolios, env.bonds)
                open(portfolio.id)
            }
        }
    }
    if (ladderInfo) {
        InfoDialog(
            stringResource(R.string.ladder_info_title),
            listOf(stringResource(R.string.ladder_info_intro), stringResource(R.string.ladder_info_steps), stringResource(R.string.ladder_info_benefit)),
        ) { ladderInfo = false }
    }
    info?.let { kind -> InfoDialog(titles.getValue(kind), listOf(stringResource(kind.info))) { info = null } }
}

@Composable
private fun StrategyRow(title: String, subtitle: String, onInfo: () -> Unit, onTap: () -> Unit) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f).clickable(onClick = onTap).padding(vertical = 10.dp)) {
            Text(title, style = MaterialTheme.typography.bodyLarge)
            Text(subtitle, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        IconButton(onClick = onInfo) { Icon(Icons.Filled.Info, null, tint = MaterialTheme.colorScheme.primary) }
    }
    HorizontalDivider()
}

/** The ladder's grid: term in years and rung spacing in months; the rung count is derived. */
@Composable
private fun LadderSetupDialog(onDismiss: () -> Unit, onCreate: (termYears: Int, stepMonths: Int, name: String) -> Unit) {
    var termYears by remember { mutableStateOf(5) }
    var stepMonths by remember { mutableStateOf(6) }
    val ladderName = stringResource(
        R.string.ladder_name_format,
        pluralStringResource(R.plurals.ladder_name_format_years, termYears, termYears),
        pluralStringResource(R.plurals.ladder_name_format_months, stepMonths, stepMonths),
    )
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.ladder_create_title)) },
        text = {
            Column {
                StepperRow("${stringResource(R.string.ladder_setup_term)}: $termYears", termYears, 1..10) { termYears = it }
                Text(stringResource(R.string.ladder_setup_step), style = MaterialTheme.typography.bodyMedium)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf(3 to R.string.ladder_step_3, 6 to R.string.ladder_step_6, 12 to R.string.ladder_step_12).forEach { (months, title) ->
                        FilterChip(selected = stepMonths == months, onClick = { stepMonths = months }, label = { Text(stringResource(title)) })
                    }
                }
                ResultRow(stringResource(R.string.ladder_setup_rungs), maxOf(1, termYears * 12 / stepMonths).toString())
            }
        },
        confirmButton = { TextButton(onClick = { onCreate(termYears, stepMonths, ladderName) }) { Text(stringResource(R.string.ladder_setup_create)) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.portfolio_alert_cancel)) } },
    )
}
