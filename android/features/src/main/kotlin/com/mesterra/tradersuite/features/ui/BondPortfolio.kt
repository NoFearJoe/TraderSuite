package com.mesterra.tradersuite.features.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.CalendarMonth
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Layers
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.PieChart
import androidx.compose.material.icons.filled.RemoveCircle
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.SearchOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavController
import com.mesterra.tradersuite.core.bonds.LadderPayment
import com.mesterra.tradersuite.exchange.BondSummary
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
import com.mesterra.tradersuite.features.BondPortfolioViewModel
import com.mesterra.tradersuite.features.LocalAppEnvironment
import com.mesterra.tradersuite.features.MonthGrid
import com.mesterra.tradersuite.features.R
import com.mesterra.tradersuite.features.SubscriptionLimit
import com.mesterra.tradersuite.features.bondCategory
import com.mesterra.tradersuite.features.formatDate
import com.mesterra.tradersuite.features.formatDecimal
import com.mesterra.tradersuite.features.formatMonthYear
import com.mesterra.tradersuite.features.parseDecimal
import com.mesterra.tradersuite.features.formatMoney
import com.mesterra.tradersuite.persistence.BondPositionEntity
import java.math.BigDecimal
import java.time.YearMonth
import java.time.ZoneId
import java.time.temporal.WeekFields
import java.util.UUID
import kotlinx.coroutines.launch

private const val DISPLAY_MODE_KEY = "bonds.portfolio.displayMode"
private const val MODE_CALENDAR = "calendar"
private const val MODE_LIST = "list"

@Composable
private fun portfolioModel(id: UUID): BondPortfolioViewModel {
    val env = LocalAppEnvironment.current
    return viewModel(key = "portfolio-$id") {
        BondPortfolioViewModel(id, env.portfolios, env.bonds, env.ladders, env.bondStrategies, env.registry)
    }
}

/**
 * One portfolio: summary, the payment-calendar tool and the positions. A MANUAL portfolio edits its
 * positions directly; a STRATEGY-CREATED one pins its strategy on top and changes ONLY through it, so
 * the positions render read-only. Both kinds rename and duplicate.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PortfolioScreen(id: UUID, nav: NavController) {
    TrackScreen(AnalyticsScreen.BOND_PORTFOLIO)
    val env = LocalAppEnvironment.current
    val model = portfolioModel(id)
    val scope = rememberCoroutineScope()
    var menu by remember { mutableStateOf(false) }
    var showAdd by remember { mutableStateOf(false) }
    var renaming by remember { mutableStateOf(false) }
    var duplicating by remember { mutableStateOf(false) }
    var duplicatedName by remember { mutableStateOf<String?>(null) }
    var confirmDelete by remember { mutableStateOf(false) }
    var showPaywall by remember { mutableStateOf(false) }
    var refreshing by remember { mutableStateOf(false) }
    val isSubscribed = env.subscriptions.isSubscribed()
    val name = model.portfolio?.name.orEmpty()

    // On every return too: a strategy apply adds positions whose bonds have no cached schedule yet.
    LaunchedEffect(Unit) { model.reload() }
    // Here and not in the add sheet: closing the sheet cancels its scope, and the fetch with it.
    val heldSymbols = model.positions.map { it.symbol }
    LaunchedEffect(heldSymbols) { model.loadMissingSchedules() }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(name, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                navigationIcon = {
                    IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.android_back)) }
                },
                actions = {
                    if (model.portfolio != null && !model.isManaged) {
                        IconButton(onClick = { showAdd = true }) { Icon(Icons.Filled.Add, stringResource(R.string.portfolio_add_title)) }
                    }
                    Box {
                        IconButton(onClick = { menu = true }) { Icon(Icons.Filled.MoreVert, null) }
                        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                            DropdownMenuItem(text = { Text(stringResource(R.string.portfolios_rename)) }, onClick = {
                                menu = false
                                renaming = true
                            })
                            val locked = !isSubscribed && model.portfolioCount >= SubscriptionLimit.BOND_PORTFOLIOS
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.portfolios_duplicate), color = if (locked) ProGold else Color.Unspecified) },
                                onClick = {
                                    menu = false
                                    if (locked) {
                                        env.analytics.blocked(AnalyticsFeature.BOND_PORTFOLIOS)
                                        showPaywall = true
                                    } else {
                                        duplicating = true
                                    }
                                },
                            )
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.portfolio_delete), color = MaterialTheme.colorScheme.error) },
                                onClick = {
                                    menu = false
                                    confirmDelete = true
                                },
                            )
                        }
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
                    model.reload()
                    model.loadMissingSchedules()
                    refreshing = false
                }
            },
            modifier = Modifier.padding(padding).fillMaxSize().imePadding(),
        ) {
            if (model.positions.isEmpty() && model.portfolio != null && !model.isManaged) {
                Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
                    EmptyState(Icons.Filled.PieChart, stringResource(R.string.portfolio_empty_title), description = stringResource(R.string.portfolio_empty_description))
                }
            } else {
                Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
                    model.errorMessage?.let { ErrorText(it.resolve()) }
                    if (model.isManaged) StrategiesSection(model, id, isSubscribed, nav) {
                        env.analytics.blocked(AnalyticsFeature.STRATEGIES)
                        showPaywall = true
                    }
                    if (model.positions.isEmpty()) {
                        if (model.isManaged) FooterText(stringResource(R.string.portfolio_managed_empty_hint))
                    } else {
                        SummarySection(model)
                        FilledTonalButton(
                            onClick = { nav.navigate(PortfolioCalendarRoute(id.toString())) },
                            modifier = Modifier.padding(top = 8.dp).testTag("portfolio.calendar"),
                        ) {
                            Icon(Icons.Filled.CalendarMonth, null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(stringResource(R.string.portfolio_payment_calendar))
                        }
                        HoldingsSection(model, nav)
                    }
                    Spacer(Modifier.height(24.dp))
                }
            }
        }
    }

    if (showAdd) AddBondSheet(model) { showAdd = false }
    if (renaming) {
        TextInputDialog(
            stringResource(R.string.portfolios_rename), name, stringResource(R.string.portfolios_name_placeholder), stringResource(R.string.action_done),
            onDismiss = { renaming = false },
        ) { scope.launch { model.rename(it) } }
    }
    if (duplicating) {
        val suggested = stringResource(R.string.portfolios_copy_name, name)
        TextInputDialog(
            stringResource(R.string.portfolios_duplicate), suggested, stringResource(R.string.portfolios_name_placeholder), stringResource(R.string.ladder_setup_create),
            onDismiss = { duplicating = false },
        ) { scope.launch { duplicatedName = model.duplicate(it, suggested) } }
    }
    duplicatedName?.let { copy ->
        AlertDialog(
            onDismissRequest = { duplicatedName = null },
            title = { Text(stringResource(R.string.portfolios_duplicated_title)) },
            text = { Text(stringResource(R.string.portfolios_duplicated_message, copy)) },
            confirmButton = { TextButton(onClick = { duplicatedName = null }) { Text(stringResource(R.string.action_done)) } },
        )
    }
    if (confirmDelete) {
        ConfirmDialog(
            stringResource(R.string.portfolio_delete_confirm_title), stringResource(R.string.portfolio_delete_confirm_message), stringResource(R.string.portfolio_delete),
            onDismiss = { confirmDelete = false },
        ) { scope.launch { if (model.deletePortfolio()) nav.popBackStack() } }
    }
    if (showPaywall) PaywallSheet { showPaywall = false }
}

/** The portfolio's strategies, pinned on top: the ONLY way a managed portfolio changes. */
@Composable
private fun StrategiesSection(model: BondPortfolioViewModel, id: UUID, isSubscribed: Boolean, nav: NavController, onLocked: () -> Unit) {
    SectionTitle(stringResource(R.string.portfolio_section_strategy))
    @Composable
    fun cell(title: String, subtitle: String?, route: Any, tag: String) {
        Row(
            Modifier.fillMaxWidth().testTag("portfolio.strategyCell.$tag").clickable { if (isSubscribed) nav.navigate(route) else onLocked() }.padding(vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(Icons.Filled.Layers, null, tint = MaterialTheme.colorScheme.primary)
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(title, style = MaterialTheme.typography.bodyLarge)
                subtitle?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            }
            if (!isSubscribed) ProBadge()
            Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null)
        }
    }
    model.ladder?.let { cell(it.name, stringResource(R.string.ladder_row_rungs_format, it.rungCount), LadderRoute(id.toString()), "ladder") }
    model.strategies.forEach { cell(it.name, null, StrategyRoute(id.toString(), it.kindRaw), it.kindRaw) }
}

@Composable
private fun SummarySection(model: BondPortfolioViewModel) {
    val currency = model.exchange.currencyCode
    val money = { amount: BigDecimal -> formatMoney(amount, currency) }
    SectionTitle(stringResource(R.string.portfolio_section_summary))
    model.nextPayment()?.let { next ->
        ResultRow(stringResource(R.string.portfolio_next_payment), "${formatDate(next.date)} · ${if (next.isEstimated) "≈ " else ""}${money(next.amount)}")
    }
    ResultRow(stringResource(R.string.portfolio_total_income), (if (model.totalIncomeIsEstimated()) "≈ " else "") + money(model.totalIncome()))
    // Rough by construction: always shown with "≈".
    model.approximateAnnualYieldPercent()?.let { ResultRow(stringResource(R.string.portfolio_annual_yield), "≈ ${formatDecimal(it)} %") }
    model.totalCost().takeIf { it.signum() > 0 }?.let { ResultRow(stringResource(R.string.portfolio_total_cost), money(it)) }
}

@Composable
private fun HoldingsSection(model: BondPortfolioViewModel, nav: NavController) {
    SectionTitle(stringResource(R.string.portfolio_section_holdings))
    model.positions.forEach { position ->
        HoldingRow(model, position, nav)
        HorizontalDivider()
    }
    if (model.isManaged) FooterText(stringResource(R.string.portfolio_managed_holdings_footer))
}

/** A position: identity + cost on the left (opens the card), quantity and price on the right. */
@Composable
private fun HoldingRow(model: BondPortfolioViewModel, position: BondPositionEntity, nav: NavController) {
    val scope = rememberCoroutineScope()
    val bond = model.cachedBonds[position.symbol]
    val currency = model.exchange.currencyCode
    val pieces = stringResource(R.string.portfolio_pieces_suffix)
    Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Row(
            Modifier.weight(1f).clickable(enabled = bond != null) { bond?.let(BondDetail::of)?.let(nav::openBondCard) },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            BondIcon(bond?.categoryRaw?.let(::bondCategory), position.displayName, position.symbol, size = 32.dp)
            Spacer(Modifier.width(10.dp))
            Column {
                Text(position.displayName, style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                model.positionCost(position).takeIf { it.signum() > 0 }?.let {
                    Text(formatMoney(it, currency), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
        Spacer(Modifier.width(8.dp))
        if (model.isManaged) {
            // Read-only: quantities and prices come from the strategy.
            Column(horizontalAlignment = Alignment.End) {
                Text("${position.quantity} $pieces", style = MaterialTheme.typography.bodyMedium)
                if (position.purchasePricePerBond.signum() > 0) {
                    Text("${formatDecimal(position.purchasePricePerBond)} $currency", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        } else {
            Column(Modifier.width(132.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                NumberField(pieces, model.quantityTexts[position.symbol].orEmpty(), keyboardType = KeyboardType.Number) { text ->
                    scope.launchNow { model.setQuantityText(text, position.symbol) }
                }
                NumberField(stringResource(R.string.portfolio_price_placeholder), model.priceTexts[position.symbol].orEmpty(), suffix = currency) { text ->
                    scope.launchNow { model.setPriceText(text, position.symbol) }
                }
            }
            IconButton(onClick = { scope.launch { model.removePosition(position) } }) {
                Icon(Icons.Filled.Delete, stringResource(R.string.action_delete), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

/** The "+" screen: a search over the market. Tapping a row asks for the quantity and an optional price. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AddBondSheet(model: BondPortfolioViewModel, onDismiss: () -> Unit) {
    val scope = rememberCoroutineScope()
    var query by remember { mutableStateOf("") }
    var pending by remember { mutableStateOf<BondSummary?>(null) }
    LaunchedEffect(query) { model.search(query) }
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxSize().imePadding()) {
            Text(stringResource(R.string.portfolio_add_title), style = MaterialTheme.typography.titleLarge, modifier = FormModifier)
            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                placeholder = { Text(stringResource(R.string.bonds_search_prompt), maxLines = 1) },
                leadingIcon = { Icon(Icons.Filled.Search, null) },
                singleLine = true,
                modifier = FormModifier.padding(vertical = 8.dp),
            )
            when {
                query.isBlank() -> EmptyState(Icons.Filled.Search, stringResource(R.string.bonds_search_empty_prompt))
                model.isSearchingList -> Box(Modifier.fillMaxWidth().padding(48.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
                model.searchResults.isEmpty() -> EmptyState(Icons.Filled.SearchOff, stringResource(R.string.android_search_no_results, query))
                else -> LazyColumn(Modifier.fillMaxSize()) {
                    items(model.searchResults, key = { it.symbol }) { summary ->
                        val held = model.isHeld(summary.symbol)
                        Row(
                            Modifier.fillMaxWidth().clickable(enabled = !held) { pending = summary }.padding(horizontal = 16.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            BondSummaryText(summary, Modifier.weight(1f))
                            if (held) {
                                IconButton(onClick = { scope.launch { model.removePosition(summary.symbol) } }) {
                                    Icon(Icons.Filled.RemoveCircle, stringResource(R.string.action_delete), tint = MaterialTheme.colorScheme.error)
                                }
                            }
                        }
                        HorizontalDivider()
                    }
                }
            }
        }
    }
    pending?.let { summary -> AddPositionDialog(summary, model.exchange.currencyCode, onCancel = { pending = null }) { quantity, price ->
        pending = null
        scope.launch { if (model.addPosition(summary, quantity, price)) onDismiss() }
    } }
}

/** Quantity is mandatory (invalid input closes without adding); price is optional. */
@Composable
private fun AddPositionDialog(summary: BondSummary, currency: String, onCancel: () -> Unit, onAdd: (Int, BigDecimal?) -> Unit) {
    var quantity by remember { mutableStateOf("") }
    var price by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onCancel,
        title = { Text(stringResource(R.string.portfolio_add_alert_title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(summary.displayName, style = MaterialTheme.typography.bodyMedium)
                NumberField(stringResource(R.string.portfolio_alert_quantity), quantity, keyboardType = KeyboardType.Number) { quantity = it }
                NumberField(stringResource(R.string.portfolio_alert_price, currency), price) { price = it }
            }
        },
        confirmButton = {
            TextButton(onClick = {
                val count = parseDecimal(quantity)?.takeIf { it >= BigDecimal.ONE }?.toInt()
                if (count == null) onCancel() else onAdd(count, parseDecimal(price)?.takeIf { it.signum() > 0 })
            }) { Text(stringResource(R.string.portfolio_alert_add)) }
        },
        dismissButton = { TextButton(onClick = onCancel) { Text(stringResource(R.string.portfolio_alert_cancel)) } },
    )
}

/** The payment calendar: month sections as a grid (default) or a plain list, with monthly totals. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PortfolioCalendarScreen(id: UUID, nav: NavController) {
    TrackScreen(AnalyticsScreen.BOND_CALENDAR)
    val env = LocalAppEnvironment.current
    val model = portfolioModel(id)
    val scope = rememberCoroutineScope()
    var mode by remember { mutableStateOf(env.preferences.getString(DISPLAY_MODE_KEY) ?: MODE_CALENDAR) }
    var selected by remember { mutableStateOf<LadderPayment?>(null) }
    var refreshing by remember { mutableStateOf(false) }
    val currency = model.exchange.currencyCode
    val money = { amount: BigDecimal -> formatMoney(amount, currency) }

    // Bonds added just before opening may not have their schedules yet.
    LaunchedEffect(Unit) {
        model.reload()
        model.loadMissingSchedules()
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.portfolio_payment_calendar)) },
                navigationIcon = {
                    IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.android_back)) }
                },
            )
        },
    ) { padding ->
        PullToRefreshBox(
            isRefreshing = refreshing,
            onRefresh = {
                scope.launch {
                    refreshing = true
                    model.loadMissingSchedules()
                    refreshing = false
                }
            },
            modifier = Modifier.padding(padding).fillMaxSize(),
        ) {
            val months = model.monthSections()
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
                when {
                    model.isLoading -> Row(Modifier.padding(vertical = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                        CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                        Spacer(Modifier.width(8.dp))
                        Text(stringResource(R.string.portfolio_loading), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    months.isEmpty() -> FooterText(stringResource(R.string.portfolio_calendar_hint))
                    else -> {
                        SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().testTag("portfolio.viewMode")) {
                            listOf(MODE_CALENDAR to R.string.portfolio_view_calendar, MODE_LIST to R.string.portfolio_view_list)
                                .forEachIndexed { index, (value, title) ->
                                    SegmentedButton(
                                        selected = mode == value,
                                        onClick = {
                                            mode = value
                                            env.preferences.putString(DISPLAY_MODE_KEY, value)
                                        },
                                        shape = SegmentedButtonDefaults.itemShape(index, 2),
                                    ) { Text(stringResource(title)) }
                                }
                        }
                        months.forEach { month ->
                            SectionTitle(formatMonthYear(month.month))
                            if (mode == MODE_LIST) {
                                month.payments.forEach { PaymentRow(it, money) }
                            } else {
                                MonthGridView(month.month, month.payments, selected) { selected = if (selected == it) null else it }
                                selected?.takeIf { it in month.payments }?.let { PaymentRow(it, money) }
                            }
                            FooterText(stringResource(R.string.portfolio_month_total, (if (month.isEstimated) "≈ " else "") + money(month.total)))
                        }
                        Spacer(Modifier.height(24.dp))
                    }
                }
            }
        }
    }
}

/** Date + payers, the coupon/principal split when principal returns, and "≈" on estimates. */
@Composable
private fun PaymentRow(payment: LadderPayment, money: (BigDecimal) -> String) {
    Row(Modifier.fillMaxWidth().padding(vertical = 6.dp)) {
        Column(Modifier.weight(1f)) {
            Text(formatDate(payment.date), style = MaterialTheme.typography.bodyMedium)
            Text(payment.sources.joinToString(", "), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (payment.principalAmount.signum() > 0) {
                if (payment.couponAmount.signum() > 0) {
                    Text(stringResource(R.string.portfolio_payment_coupons, money(payment.couponAmount)), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                Text(stringResource(R.string.portfolio_payment_principal, money(payment.principalAmount)), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.outline)
            }
        }
        Text((if (payment.isEstimated) "≈ " else "") + money(payment.amount), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
    }
}

/** A weekday-aligned month. Days with payments are filled and show the amount; tapping selects one. */
@Composable
private fun MonthGridView(month: YearMonth, payments: List<LadderPayment>, selected: LadderPayment?, onSelect: (LadderPayment) -> Unit) {
    val locale = LocalConfiguration.current.locales[0]
    val firstDay = WeekFields.of(locale).firstDayOfWeek
    val moscow = ZoneId.of("Europe/Moscow")
    val byDay = payments.associateBy { it.date.atZone(moscow).dayOfMonth }
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(Modifier.fillMaxWidth()) {
            MonthGrid.weekdaySymbols(firstDay, locale).forEach {
                Text(it, modifier = Modifier.weight(1f), textAlign = TextAlign.Center, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        MonthGrid.monthCells(month, firstDay).chunked(7).forEach { week ->
            Row(Modifier.fillMaxWidth()) {
                (0 until 7).forEach { column ->
                    val day = week.getOrNull(column)
                    Column(Modifier.weight(1f).height(48.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                        if (day != null) {
                            val payment = byDay[day]
                            DayCell(day, payment, payment != null && payment == selected) { payment?.let(onSelect) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun DayCell(day: Int, payment: LadderPayment?, isSelected: Boolean, onClick: () -> Unit) {
    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.clickable(enabled = payment != null, onClick = onClick)) {
        val number = Modifier.size(28.dp).clip(CircleShape)
        Box(
            if (payment != null) {
                number.background(MaterialTheme.colorScheme.primary).then(
                    if (isSelected) Modifier.border(3.dp, MaterialTheme.colorScheme.tertiary, CircleShape) else Modifier,
                )
            } else {
                number
            },
            contentAlignment = Alignment.Center,
        ) {
            Text(
                day.toString(),
                style = MaterialTheme.typography.bodySmall,
                color = if (payment != null) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface,
            )
        }
        if (payment != null) {
            Text((if (payment.isEstimated) "≈" else "") + compactMoney(payment.amount), style = MaterialTheme.typography.labelSmall, maxLines = 1)
        }
    }
}
