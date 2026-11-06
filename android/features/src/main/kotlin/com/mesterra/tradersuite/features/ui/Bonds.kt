package com.mesterra.tradersuite.features.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Sort
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ArrowDownward
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Layers
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.SearchOff
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.Work
import androidx.compose.material.icons.outlined.StarOutline
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavController
import com.mesterra.tradersuite.exchange.BondPrice
import com.mesterra.tradersuite.exchange.BondSummary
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
import com.mesterra.tradersuite.features.BondDetail
import com.mesterra.tradersuite.features.BondReliability
import com.mesterra.tradersuite.features.BondSortOrder
import com.mesterra.tradersuite.features.BondsRegionPolicy
import com.mesterra.tradersuite.features.BondsViewModel
import com.mesterra.tradersuite.features.LocalAppEnvironment
import com.mesterra.tradersuite.features.PortfolioListViewModel
import com.mesterra.tradersuite.features.R
import com.mesterra.tradersuite.features.SubscriptionLimit
import com.mesterra.tradersuite.features.bondCategory
import com.mesterra.tradersuite.features.formatDate
import com.mesterra.tradersuite.features.formatDecimal
import com.mesterra.tradersuite.features.formatMoney
import com.mesterra.tradersuite.persistence.BondEntity
import com.mesterra.tradersuite.persistence.BondPortfolioEntity
import java.math.BigDecimal
import java.util.Locale
import kotlinx.coroutines.launch
import sh.calvin.reorderable.ReorderableItem
import sh.calvin.reorderable.rememberReorderableLazyListState

private const val EXCHANGE_KEY = "bonds.exchange"
private const val SEGMENT_KEY = "bonds.segment"
private const val REGION_NOTICE_KEY = "bonds.regionNoticeShown"
private const val SEGMENT_PORTFOLIOS = "portfolios"
private const val SEGMENT_FAVORITES = "favorites"

/**
 * The bonds tab, a PORTFOLIO BUILDER first: portfolios open by default, favorites with live prices
 * sit next to them, and a search over the market opens any bond's card.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BondsScreen(nav: NavController) {
    val env = LocalAppEnvironment.current
    val model = viewModel { BondsViewModel(env.bonds, env.portfolios, env.registry) }
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    val region = remember { Locale.getDefault().country }
    val exchanges = remember { env.availableExchanges.filter { env.registry.bondProvider(it) != null } }

    // Navigation may compose this screen twice on the first visit, losing what `remember` held. So
    // nothing here decides from "no market saved yet": the notice has its own key, set on dismissal.
    var showRegionNotice by remember {
        mutableStateOf(BondsRegionPolicy.showsUnsupportedRegionNotice(region) && env.preferences.getString(REGION_NOTICE_KEY) == null)
    }
    var exchange by remember {
        val preferred = BondsRegionPolicy.defaultExchange(region)
        val fallback = if (preferred in exchanges) preferred else exchanges.firstOrNull() ?: ExchangeID.CME
        mutableStateOf(ExchangeID.fromRawValue(env.preferences.getString(EXCHANGE_KEY).orEmpty())?.takeIf { it in exchanges } ?: fallback)
    }
    // The first visit's market sticks even if the region changes later.
    LaunchedEffect(Unit) {
        if (env.preferences.getString(EXCHANGE_KEY) == null) env.preferences.putString(EXCHANGE_KEY, exchange.rawValue)
    }
    val portfolios = viewModel(key = "portfolios-$exchange") {
        PortfolioListViewModel(env.portfolios, exchange, env.ladders, env.bondStrategies)
    }

    var segment by remember { mutableStateOf(env.preferences.getString(SEGMENT_KEY) ?: SEGMENT_PORTFOLIOS) }
    var query by rememberSaveable { mutableStateOf("") }
    var searchFocused by remember { mutableStateOf(false) }
    val isSearchActive = searchFocused || query.isNotEmpty()
    var showCreateChoice by remember { mutableStateOf(false) }
    var showCreateManual by remember { mutableStateOf(false) }
    var duplicateSource by remember { mutableStateOf<BondPortfolioEntity?>(null) }
    var showPaywall by remember { mutableStateOf(false) }
    var refreshing by remember { mutableStateOf(false) }

    val isSubscribed = env.subscriptions.isSubscribed()
    val atPortfolioLimit = !isSubscribed && portfolios.rows.size >= SubscriptionLimit.BOND_PORTFOLIOS
    val requestCreate = {
        if (atPortfolioLimit) {
            env.analytics.blocked(AnalyticsFeature.BOND_PORTFOLIOS)
            showPaywall = true
        } else {
            showCreateChoice = true
        }
    }
    TrackScreen(AnalyticsScreen.BONDS)

    LaunchedEffect(exchange) {
        model.reload()
        portfolios.reload()
        model.loadPrices(exchange)
    }
    LaunchedEffect(query, exchange) { model.search(query, exchange) }
    BackHandler(isSearchActive) {
        query = ""
        focus.clearFocus()
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.tab_bonds)) },
                navigationIcon = {
                    if (exchanges.size > 1) {
                        ExchangeMenu(exchange, exchanges) {
                            exchange = it
                            env.preferences.putString(EXCHANGE_KEY, it.rawValue)
                        }
                    }
                },
                actions = {
                    if (segment == SEGMENT_PORTFOLIOS) {
                        IconButton(onClick = requestCreate) {
                            Icon(
                                Icons.Filled.Add,
                                stringResource(R.string.portfolios_create_title),
                                tint = if (atPortfolioLimit) ProGold else Color.Unspecified,
                            )
                        }
                    }
                },
            )
        },
    ) { padding ->
        Column(Modifier.padding(padding).fillMaxSize()) {
            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                modifier = FormModifier.onFocusChanged { searchFocused = it.isFocused },
                placeholder = { Text(stringResource(R.string.bonds_search_prompt), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                leadingIcon = { Icon(Icons.Filled.Search, null) },
                trailingIcon = {
                    if (isSearchActive) {
                        IconButton(onClick = {
                            query = ""
                            focus.clearFocus()
                        }) { Icon(Icons.Filled.Close, stringResource(R.string.action_cancel)) }
                    }
                },
                singleLine = true,
            )
            Spacer(Modifier.height(8.dp))
            if (isSearchActive) {
                BondSearchResults(model, query, exchange, nav)
            } else {
                SingleChoiceSegmentedButtonRow(FormModifier) {
                    listOf(SEGMENT_PORTFOLIOS to R.string.bonds_segment_portfolios, SEGMENT_FAVORITES to R.string.bonds_segment_favorites)
                        .forEachIndexed { index, (value, title) ->
                            SegmentedButton(
                                selected = segment == value,
                                onClick = {
                                    segment = value
                                    env.preferences.putString(SEGMENT_KEY, value)
                                },
                                shape = SegmentedButtonDefaults.itemShape(index, 2),
                            ) { Text(stringResource(title)) }
                        }
                }
                Spacer(Modifier.height(8.dp))
                PullToRefreshBox(
                    isRefreshing = refreshing,
                    onRefresh = {
                        scope.launch {
                            refreshing = true
                            model.reload()
                            portfolios.reload()
                            model.loadPrices(exchange)
                            refreshing = false
                        }
                    },
                    modifier = Modifier.fillMaxSize(),
                ) {
                    if (segment == SEGMENT_PORTFOLIOS) {
                        PortfolioList(portfolios, atPortfolioLimit, nav, requestCreate) { source ->
                            if (atPortfolioLimit) {
                                env.analytics.blocked(AnalyticsFeature.BOND_PORTFOLIOS)
                                showPaywall = true
                            } else {
                                duplicateSource = source
                            }
                        }
                    } else {
                        FavoritesList(model, exchange, nav)
                    }
                }
            }
        }
    }

    if (showCreateChoice) {
        AlertDialog(
            onDismissRequest = { showCreateChoice = false },
            title = { Text(stringResource(R.string.portfolios_create_title)) },
            confirmButton = {
                Column(horizontalAlignment = Alignment.End) {
                    TextButton(onClick = {
                        showCreateChoice = false
                        showCreateManual = true
                    }) { Text(stringResource(R.string.portfolios_create_manual)) }
                    TextButton(onClick = {
                        showCreateChoice = false
                        // Strategies are subscription-only.
                        if (isSubscribed) {
                            nav.navigate(StrategyCreateRoute(exchange.rawValue))
                        } else {
                            env.analytics.blocked(AnalyticsFeature.STRATEGIES)
                            showPaywall = true
                        }
                    }) { Text(stringResource(R.string.portfolios_create_by_strategy)) }
                    TextButton(onClick = { showCreateChoice = false }) { Text(stringResource(R.string.portfolio_alert_cancel)) }
                }
            },
        )
    }
    if (showCreateManual) {
        val defaultName = stringResource(R.string.portfolio_default_name)
        TextInputDialog(
            stringResource(R.string.portfolios_create_title),
            "",
            stringResource(R.string.portfolios_name_placeholder),
            stringResource(R.string.ladder_setup_create),
            onDismiss = { showCreateManual = false },
        ) { name ->
            scope.launch { nav.navigate(PortfolioRoute(portfolios.create(name, defaultName).id.toString())) }
        }
    }
    duplicateSource?.let { source ->
        val suggested = stringResource(R.string.portfolios_copy_name, source.name)
        TextInputDialog(
            stringResource(R.string.portfolios_duplicate),
            suggested,
            stringResource(R.string.portfolios_name_placeholder),
            stringResource(R.string.ladder_setup_create),
            message = stringResource(R.string.portfolios_duplicate_message, source.name),
            onDismiss = { duplicateSource = null },
        ) { name -> scope.launch { portfolios.duplicate(source, name, suggested) } }
    }
    if (showPaywall) PaywallSheet { showPaywall = false }
    if (showRegionNotice) {
        val dismiss = {
            showRegionNotice = false
            env.preferences.putString(REGION_NOTICE_KEY, "1")
        }
        AlertDialog(
            onDismissRequest = dismiss,
            title = { Text(stringResource(R.string.bonds_region_notice_title)) },
            text = { Text(stringResource(R.string.bonds_region_notice_message)) },
            confirmButton = { TextButton(onClick = dismiss) { Text(stringResource(R.string.options_region_notice_ok)) } },
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
private fun PortfolioList(
    model: PortfolioListViewModel,
    atLimit: Boolean,
    nav: NavController,
    onCreate: () -> Unit,
    onDuplicate: (BondPortfolioEntity) -> Unit,
) {
    val scope = rememberCoroutineScope()
    LazyColumn(Modifier.fillMaxSize()) {
        model.errorMessage?.let { message -> item { ErrorText(message.resolve(), FormModifier) } }
        if (model.rows.isEmpty()) {
            item {
                Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                    EmptyState(Icons.Filled.Work, stringResource(R.string.portfolios_empty_title), description = stringResource(R.string.portfolios_empty_description))
                    Button(onClick = onCreate) { Text(stringResource(R.string.portfolios_create_title)) }
                }
            }
        }
        items(model.rows, key = { it.portfolio.id.toString() }) { row ->
            val portfolio = row.portfolio
            val dismiss = rememberSwipeToDismissBoxState()
            var menu by remember { mutableStateOf(false) }
            SwipeToDismissBox(
                state = dismiss,
                enableDismissFromStartToEnd = false,
                backgroundContent = { DeleteBackground(dismiss.targetValue != SwipeToDismissBoxValue.Settled) },
                onDismiss = { scope.launch { model.delete(portfolio) } },
            ) {
                Surface(Modifier.fillMaxWidth()) {
                    Box {
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .testTag("portfolios.row.${portfolio.id}")
                                .combinedClickable(
                                    onClick = { nav.navigate(PortfolioRoute(portfolio.id.toString())) },
                                    onLongClick = { menu = true },
                                )
                                .padding(horizontal = 16.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(Modifier.weight(1f)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    if (portfolio.isStrategyManaged) {
                                        Icon(Icons.Filled.Layers, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(16.dp))
                                        Spacer(Modifier.width(6.dp))
                                    }
                                    Text(portfolio.name, style = MaterialTheme.typography.titleMedium)
                                }
                                row.strategyName?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary) }
                                Text(
                                    stringResource(R.string.portfolios_positions_format, row.positionCount),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            if (row.totalCost.signum() > 0) {
                                Text(formatMoney(row.totalCost, model.exchange.currencyCode), style = MaterialTheme.typography.bodyMedium)
                            }
                        }
                        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.portfolios_duplicate)) },
                                leadingIcon = { Icon(Icons.Filled.ContentCopy, null, tint = if (atLimit) ProGold else Color.Unspecified) },
                                onClick = {
                                    menu = false
                                    onDuplicate(portfolio)
                                },
                            )
                        }
                    }
                }
            }
            HorizontalDivider()
        }
    }
}

/** The watch list: long-press a row to reorder it, swipe to un-star. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun FavoritesList(model: BondsViewModel, exchange: ExchangeID, nav: NavController) {
    val scope = rememberCoroutineScope()
    val analytics = LocalAppEnvironment.current.analytics
    val stored = model.bonds(exchange)
    var items by remember(stored) { mutableStateOf(stored) }
    val listState = rememberLazyListState()
    val reorderState = rememberReorderableLazyListState(listState) { from, to ->
        items = items.toMutableList().apply {
            val fromIndex = indexOfFirst { it.id.toString() == from.key }
            val toIndex = indexOfFirst { it.id.toString() == to.key }
            if (fromIndex >= 0 && toIndex >= 0) add(toIndex, removeAt(fromIndex))
        }
    }
    LazyColumn(state = listState, modifier = Modifier.fillMaxSize()) {
        model.errorMessage?.let { message -> item { ErrorText(message.resolve(), FormModifier) } }
        if (items.isEmpty()) {
            item { EmptyState(Icons.Filled.Star, stringResource(R.string.bonds_empty_title), description = stringResource(R.string.bonds_empty_description)) }
        }
        items(items, key = { it.id.toString() }) { bond ->
            ReorderableItem(reorderState, key = bond.id.toString()) {
                val dismiss = rememberSwipeToDismissBoxState()
                SwipeToDismissBox(
                    state = dismiss,
                    enableDismissFromStartToEnd = false,
                    backgroundContent = { DeleteBackground(dismiss.targetValue != SwipeToDismissBoxValue.Settled) },
                    onDismiss = {
                        analytics.log(
                            AnalyticsEvent.INSTRUMENT_REMOVED,
                            mapOf(AnalyticsProperty.EXCHANGE to exchange.rawValue, AnalyticsProperty.SYMBOL to bond.symbol),
                        )
                        scope.launch { model.remove(bond) }
                    },
                ) {
                    FavoriteRow(
                        bond,
                        model.prices[bond.symbol],
                        Modifier
                            .background(MaterialTheme.colorScheme.surface)
                            .longPressDraggableHandle(onDragStopped = { scope.launch { model.reorder(items) } }),
                    ) { BondDetail.of(bond)?.let(nav::openBondCard) }
                }
            }
            HorizontalDivider()
        }
    }
}

@Composable
private fun FavoriteRow(bond: BondEntity, price: BondPrice?, modifier: Modifier, onOpen: () -> Unit) {
    Row(modifier.fillMaxWidth().clickable(onClick = onOpen).padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        BondIcon(bondCategory(bond.categoryRaw), bond.displayName, bond.symbol)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(bond.displayName, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(bond.isin.ifEmpty { bond.symbol }, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Column(horizontalAlignment = Alignment.End) {
            if (price != null) {
                Row {
                    Text("${formatDecimal(price.percent)} %", style = MaterialTheme.typography.titleSmall)
                    price.changePercent?.takeIf { it.signum() != 0 }?.let { change ->
                        Spacer(Modifier.width(4.dp))
                        Text(
                            "(${if (change.signum() > 0) "+" else "−"}${formatDecimal(change.abs())} %)",
                            style = MaterialTheme.typography.bodySmall,
                            color = if (change.signum() > 0) ProfitGreen else LossRed,
                        )
                    }
                }
            } else {
                bond.couponPercent?.let { Text("${formatDecimal(it)} %", style = MaterialTheme.typography.titleSmall) }
            }
            bond.maturityDate?.let {
                Text(stringResource(R.string.bond_maturity_until, formatDate(it)), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

/**
 * Search hits: tapping a row OPENS the card (to study the bond before committing); the star toggles the
 * favorite in place, so the search stays open for more.
 */
@Composable
private fun BondSearchResults(model: BondsViewModel, query: String, exchange: ExchangeID, nav: NavController) {
    val analytics = LocalAppEnvironment.current.analytics
    val scope = rememberCoroutineScope()
    when {
        query.isBlank() -> EmptyState(Icons.Filled.Search, stringResource(R.string.bonds_search_empty_prompt))
        model.isSearching -> Box(Modifier.fillMaxWidth().padding(48.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
        model.errorMessage != null -> EmptyState(Icons.Filled.SearchOff, model.errorMessage!!.resolve())
        model.searchResults.isEmpty() -> EmptyState(Icons.Filled.SearchOff, stringResource(R.string.android_search_no_results, query))
        else -> Column {
            SortBar(model)
            LazyColumn(Modifier.fillMaxSize()) {
                items(model.searchResults, key = { it.symbol }) { summary ->
                    val tracked = model.isTracked(summary.symbol, exchange)
                    Row(Modifier.fillMaxWidth().clickable { nav.openBondCard(BondDetail.of(summary, exchange)) }.padding(start = 16.dp, end = 4.dp, top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                        BondSummaryText(summary, Modifier.weight(1f))
                        IconButton(onClick = {
                            scope.launch {
                                if (tracked) {
                                    analytics.log(
                                        AnalyticsEvent.INSTRUMENT_REMOVED,
                                        mapOf(AnalyticsProperty.EXCHANGE to exchange.rawValue, AnalyticsProperty.SYMBOL to summary.symbol),
                                    )
                                    model.removeTracked(summary.symbol, exchange)
                                } else {
                                    model.add(summary, exchange)
                                    analytics.log(
                                        AnalyticsEvent.INSTRUMENT_ADDED,
                                        mapOf(
                                            AnalyticsProperty.EXCHANGE to exchange.rawValue,
                                            AnalyticsProperty.SYMBOL to summary.symbol,
                                            AnalyticsProperty.SOURCE to AnalyticsSource.BOND_SEARCH.rawValue,
                                        ),
                                    )
                                }
                            }
                        }) {
                            Icon(
                                if (tracked) Icons.Filled.Star else Icons.Outlined.StarOutline,
                                stringResource(if (tracked) R.string.action_remove_from_watchlist else R.string.action_add_to_watchlist),
                                tint = if (tracked) Color(0xFFFBC02D) else MaterialTheme.colorScheme.primary,
                            )
                        }
                    }
                    HorizontalDivider()
                }
            }
        }
    }
}

/** A market bond's identity: name, ISIN and stars on the left, coupon and maturity on the right. */
@Composable
fun BondSummaryText(summary: BondSummary, modifier: Modifier = Modifier) {
    Row(modifier, verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(summary.displayName, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                summary.isin?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                BondReliability.stars(summary.listingLevel)?.let { ReliabilityStars(it, 10.dp) }
            }
        }
        Column(horizontalAlignment = Alignment.End) {
            summary.couponPercent?.let { Text("${formatDecimal(it)} %", style = MaterialTheme.typography.bodyMedium) }
            summary.maturityDate?.let {
                Text(stringResource(R.string.bond_maturity_until, formatDate(it)), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

/** The current ordering + a menu to change it; the sort lives WITH the results it orders. */
@Composable
private fun SortBar(model: BondsViewModel) {
    var menu by remember { mutableStateOf(false) }
    val titles = mapOf(
        BondSortOrder.Field.NAME to R.string.bonds_sort_name,
        BondSortOrder.Field.COUPON to R.string.bonds_sort_coupon,
        BondSortOrder.Field.MATURITY to R.string.bonds_sort_maturity,
    )
    val directionIcon = if (model.sortOrder.ascending) Icons.Filled.ArrowUpward else Icons.Filled.ArrowDownward
    Box(Modifier.fillMaxWidth().padding(horizontal = 8.dp), contentAlignment = Alignment.CenterEnd) {
        Box {
            TextButton(onClick = { menu = true }) {
                Icon(Icons.AutoMirrored.Filled.Sort, null, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(4.dp))
                Text(stringResource(titles.getValue(model.sortOrder.field)))
                Icon(directionIcon, null, modifier = Modifier.size(16.dp))
            }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                BondSortOrder.Field.entries.forEach { field ->
                    DropdownMenuItem(
                        text = { Text(stringResource(titles.getValue(field))) },
                        trailingIcon = { if (model.sortOrder.field == field) Icon(directionIcon, null) },
                        onClick = {
                            menu = false
                            model.selectSortField(field)
                        },
                    )
                }
            }
        }
    }
}
