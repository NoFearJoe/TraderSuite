package com.mesterra.tradersuite.features.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.CallMerge
import androidx.compose.material.icons.filled.AccountBalanceWallet
import androidx.compose.material.icons.filled.AddCircle
import androidx.compose.material.icons.filled.Calculate
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.SearchOff
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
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
import androidx.compose.ui.focus.FocusManager
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavController
import com.mesterra.tradersuite.exchange.ExchangeID
import com.mesterra.tradersuite.exchange.InstrumentSummary
import com.mesterra.tradersuite.features.screen
import com.mesterra.tradersuite.features.blocked
import com.mesterra.tradersuite.features.logExchange
import com.mesterra.tradersuite.features.log
import com.mesterra.tradersuite.features.TrackScreen
import com.mesterra.tradersuite.features.AnalyticsFeature
import com.mesterra.tradersuite.features.AnalyticsSource
import com.mesterra.tradersuite.features.AnalyticsScreen
import com.mesterra.tradersuite.features.AnalyticsProperty
import com.mesterra.tradersuite.features.AnalyticsEvent
import com.mesterra.tradersuite.features.InstrumentDetail
import com.mesterra.tradersuite.features.JournalPeriod
import com.mesterra.tradersuite.features.LocalAppEnvironment
import com.mesterra.tradersuite.features.R
import com.mesterra.tradersuite.features.TradeJournalViewModel
import com.mesterra.tradersuite.features.WatchlistViewModel
import com.mesterra.tradersuite.features.formatDate
import com.mesterra.tradersuite.persistence.TradeEntity
import com.mesterra.tradersuite.persistence.WatchlistEntity
import kotlinx.coroutines.launch
import sh.calvin.reorderable.ReorderableItem
import sh.calvin.reorderable.rememberReorderableLazyListState

private const val SEGMENT_KEY = "futures.segment"
private const val SEGMENT_JOURNAL = "journal"
private const val SEGMENT_WATCHLIST = "watchlist"

/** How many contracts a search group shows before the user expands it. */
private const val COLLAPSED_LIMIT = 2

/**
 * The futures tab: an exchange switcher and the deposits entry on top, a search to add instruments,
 * and two segments, the watchlist of the selected exchange and its trade journal.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(nav: NavController) {
    val env = LocalAppEnvironment.current
    val model = viewModel { WatchlistViewModel(env.watchlist, env.registry, env.scheduler) }
    val journal = viewModel { TradeJournalViewModel(env.trades) }
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current

    var query by rememberSaveable { mutableStateOf("") }
    var searchFocused by remember { mutableStateOf(false) }
    var segment by remember { mutableStateOf(env.preferences.getString(SEGMENT_KEY) ?: SEGMENT_WATCHLIST) }
    var period by rememberSaveable { mutableStateOf(JournalPeriod.ALL) }
    var closingTrade by remember { mutableStateOf<TradeEntity?>(null) }
    var showPaywall by remember { mutableStateOf(false) }
    val exchange = env.selectedExchange
    val isSearchActive = searchFocused || query.isNotEmpty()

    LaunchedEffect(Unit) {
        val rolled = model.start()
        if (rolled > 0) env.analytics.log(AnalyticsEvent.CONTRACT_ROLLED_OVER, mapOf(AnalyticsProperty.COUNT to rolled.toString()))
        journal.reload()
    }
    TrackScreen(AnalyticsScreen.HOME)
    LaunchedEffect(query, exchange) { model.search(query, exchange) }
    BackHandler(isSearchActive) {
        query = ""
        focus.clearFocus()
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { DepositsBarTitle(stringResource(R.string.watchlist_title)) },
                navigationIcon = {
                    ExchangeMenu(exchange, env.availableExchanges) {
                        env.selectedExchange = it
                        env.analytics.logExchange(AnalyticsEvent.EXCHANGE_SELECTED, it.rawValue)
                    }
                },
                actions = {
                    DepositsAction { nav.navigate(DepositsRoute) }
                },
            )
        },
    ) { padding ->
        Column(Modifier.padding(padding).fillMaxSize()) {
            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp)
                    .onFocusChanged { searchFocused = it.isFocused },
                placeholder = { Text(stringResource(R.string.search_futures_prompt), maxLines = 1, overflow = TextOverflow.Ellipsis) },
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
                SearchResults(model, query, exchange, focus) { query = "" }
            } else {
                SegmentSwitch(segment) {
                    segment = it
                    env.preferences.putString(SEGMENT_KEY, it)
                    if (it == SEGMENT_JOURNAL) env.analytics.screen(AnalyticsScreen.JOURNAL)
                }
                Spacer(Modifier.height(8.dp))
                if (segment == SEGMENT_JOURNAL) {
                    LazyColumn(Modifier.fillMaxSize()) {
                        journalSections(
                            model = journal,
                            exchange = exchange,
                            period = period,
                            onPeriod = { period = it },
                            onClose = { closingTrade = it },
                            // The chart is paid; its row is marked, and the check runs here.
                            onOpenChart = {
                                if (env.subscriptions.isSubscribed()) {
                                    nav.navigate(PnlChartRoute(period.name))
                                } else {
                                    env.analytics.blocked(AnalyticsFeature.PNL_CHART)
                                    showPaywall = true
                                }
                            },
                            onDelete = { trade ->
                                env.analytics.logExchange(AnalyticsEvent.TRADE_DELETED, exchange.rawValue)
                                scope.launch { journal.delete(trade) }
                            },
                        )
                    }
                } else {
                    WatchlistList(model, exchange, nav)
                }
            }
        }
    }

    closingTrade?.let { trade -> TradeCloseSheet(journal, trade) { closingTrade = null } }
    if (showPaywall) PaywallSheet { showPaywall = false }
}

@Composable
private fun SegmentSwitch(selected: String, onSelect: (String) -> Unit) {
    SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
        val options = listOf(
            SEGMENT_WATCHLIST to R.string.futures_segment_watchlist,
            SEGMENT_JOURNAL to R.string.futures_segment_journal,
        )
        options.forEachIndexed { index, (value, title) ->
            SegmentedButton(
                selected = selected == value,
                onClick = { onSelect(value) },
                shape = SegmentedButtonDefaults.itemShape(index, options.size),
                modifier = Modifier.testTag("futures.segment.$value"),
            ) { Text(stringResource(title)) }
        }
    }
}

/** The exchange's watchlist: long-press a row to reorder it, swipe to remove. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun WatchlistList(model: WatchlistViewModel, exchange: ExchangeID, nav: NavController) {
    val scope = rememberCoroutineScope()
    val analytics = LocalAppEnvironment.current.analytics
    val stored = model.watchlist.filter { it.exchangeIDRaw == exchange.rawValue }
    // The dragged order is local until the drop, when it's persisted.
    var items by remember(stored) { mutableStateOf(stored) }
    val listState = rememberLazyListState()
    val reorderState = rememberReorderableLazyListState(listState) { from, to ->
        items = items.toMutableList().apply {
            val fromIndex = indexOfFirst { it.id.toString() == from.key }
            val toIndex = indexOfFirst { it.id.toString() == to.key }
            if (fromIndex >= 0 && toIndex >= 0) add(toIndex, removeAt(fromIndex))
        }
    }

    Column(Modifier.fillMaxSize()) {
        model.errorMessage?.let {
            Text(
                it.resolve(),
                color = MaterialTheme.colorScheme.error,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
            )
        }
        if (items.isEmpty()) {
            EmptyState(
                Icons.Filled.Star,
                stringResource(R.string.empty_watchlist_title),
                description = stringResource(R.string.empty_watchlist_description),
            )
            return@Column
        }
        LazyColumn(state = listState, modifier = Modifier.fillMaxSize()) {
            items(items, key = { it.id.toString() }) { entry ->
                ReorderableItem(reorderState, key = entry.id.toString()) {
                    val dismiss = rememberSwipeToDismissBoxState()
                    SwipeToDismissBox(
                        state = dismiss,
                        enableDismissFromStartToEnd = false,
                        backgroundContent = { DeleteBackground(dismiss.targetValue != SwipeToDismissBoxValue.Settled) },
                        onDismiss = {
                            analytics.log(
                                AnalyticsEvent.INSTRUMENT_REMOVED,
                                mapOf(AnalyticsProperty.EXCHANGE to exchange.rawValue, AnalyticsProperty.SYMBOL to entry.activeSymbol),
                            )
                            scope.launch { model.remove(entry) }
                        },
                    ) {
                        WatchlistRow(
                            entry = entry,
                            nav = nav,
                            modifier = Modifier
                                .background(MaterialTheme.colorScheme.surface)
                                .longPressDraggableHandle(onDragStopped = {
                                    analytics.logExchange(AnalyticsEvent.WATCHLIST_REORDERED, exchange.rawValue)
                                    scope.launch { model.reorder(items) }
                                }),
                        )
                    }
                }
                HorizontalDivider()
            }
        }
    }
}

/** What's revealed under a row swiped to delete. */
@Composable
fun DeleteBackground(active: Boolean) {
    Box(
        Modifier.fillMaxSize().background(if (active) MaterialTheme.colorScheme.error else Color.Transparent).padding(end = 20.dp),
        contentAlignment = Alignment.CenterEnd,
    ) {
        Icon(Icons.Filled.Delete, stringResource(R.string.action_delete), tint = MaterialTheme.colorScheme.onError)
    }
}

/** A watchlist row: the instrument opens its card; two buttons go straight to the calculators. */
@Composable
private fun WatchlistRow(entry: WatchlistEntity, nav: NavController, modifier: Modifier = Modifier) {
    val detail = InstrumentDetail.of(entry) ?: return
    Row(
        modifier
            .fillMaxWidth()
            .clickable { nav.openInfo(detail) }
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        InstrumentIcon(entry.family)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            BoxWithConstraints {
                val style = MaterialTheme.typography.titleMedium
                val size = fittingFontSize(entry.displayName.split(' '), style, constraints.maxWidth, 12.sp) ?: 12.sp
                Text(entry.displayName, style = style.copy(fontSize = size), maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            Text(entry.activeSymbol, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Spacer(Modifier.width(8.dp))
        FilledTonalButton(onClick = { nav.openAveraging(detail) }, Modifier.rowAction().testTag("watchlistRow.averaging"), contentPadding = RowActionPadding, shape = RowActionShape) {
            RowActionContent(Icons.AutoMirrored.Filled.CallMerge, stringResource(R.string.averaging_title))
        }
        Spacer(Modifier.width(6.dp))
        androidx.compose.material3.Button(onClick = { nav.openLotCalc(detail) }, Modifier.rowAction().testTag("watchlistRow.calc"), contentPadding = RowActionPadding, shape = RowActionShape) {
            RowActionContent(Icons.Filled.Calculate, stringResource(R.string.action_position_sizing_short))
        }
    }
}

private val RowActionPadding = PaddingValues(horizontal = 6.dp, vertical = 4.dp)
private val RowActionShape = RoundedCornerShape(10.dp)

/** Capped so a long translation shrinks instead of squeezing the instrument's name. */
private fun Modifier.rowAction() = widthIn(max = 100.dp).height(48.dp)

/** An icon over a one-line caption that shrinks to fit. */
@Composable
private fun RowActionContent(icon: ImageVector, title: String) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Icon(icon, null, Modifier.size(18.dp))
        Text(title, maxLines = 1, softWrap = false, fontWeight = FontWeight.SemiBold, autoSize = TextAutoSize.StepBased(minFontSize = 6.sp, maxFontSize = 10.sp))
    }
}

/**
 * A top bar's title beside the exchange menu and [DepositsAction]: it shrinks to fit one line, and where
 * even that fails (a 320 dp screen, a large system font) it disappears. The tab bar still names the screen.
 */
@Composable
internal fun DepositsBarTitle(text: String) {
    BoxWithConstraints {
        val style = LocalTextStyle.current
        val size = fittingFontSize(listOf(text), style, constraints.maxWidth, 14.sp)
        if (size != null) Text(text, style = style.copy(fontSize = size), maxLines = 1, softWrap = false)
    }
}

/**
 * The largest size from [style]'s own down to [min] at which every piece fits [maxWidth] on one line,
 * or null. Line breaking would split a piece that doesn't fit mid-word ("BRM-12.2" / "6"), and
 * auto-sizing doesn't count that as overflow.
 */
@Composable
private fun fittingFontSize(pieces: List<String>, style: TextStyle, maxWidth: Int, min: TextUnit): TextUnit? {
    val measurer = rememberTextMeasurer()
    return remember(pieces, style, maxWidth, min) {
        generateSequence(style.fontSize.value) { it - 1f }
            .takeWhile { it >= min.value }
            .map { it.sp }
            .firstOrNull { size ->
                pieces.all { measurer.measure(it, style.copy(fontSize = size), softWrap = false, maxLines = 1).size.width <= maxWidth }
            }
    }
}

/** The deposits entry of the futures and options top bars: an icon and its title, as on iOS. */
@Composable
internal fun DepositsAction(onClick: () -> Unit) {
    TextButton(onClick = onClick, contentPadding = PaddingValues(horizontal = 8.dp)) {
        Icon(Icons.Filled.AccountBalanceWallet, null, Modifier.size(18.dp))
        Spacer(Modifier.width(5.dp))
        Text(stringResource(R.string.deposits_title), maxLines = 1)
    }
}

/**
 * Search hits grouped by instrument, each group a header plus its contracts by expiration. The
 * contract already tracked is hidden; other contracts of its family stay. Tapping one adds it.
 */
@Composable
private fun SearchResults(
    model: WatchlistViewModel,
    query: String,
    exchange: ExchangeID,
    focus: FocusManager,
    onAdded: () -> Unit,
) {
    val analytics = LocalAppEnvironment.current.analytics
    val scope = rememberCoroutineScope()
    var expanded by remember { mutableStateOf(setOf<String>()) }
    val groups = model.searchResults
        .filterNot { contract ->
            model.watchlist.any { it.exchangeIDRaw == exchange.rawValue && it.activeSymbol == contract.symbol }
        }
        .groupBy { it.family }

    when {
        query.isBlank() -> EmptyState(Icons.Filled.Search, stringResource(R.string.search_empty_prompt))
        model.isSearching -> Box(Modifier.fillMaxWidth().padding(48.dp), contentAlignment = Alignment.Center) {
            CircularProgressIndicator()
        }
        model.errorMessage != null -> EmptyState(Icons.Filled.SearchOff, model.errorMessage!!.resolve())
        groups.isEmpty() -> EmptyState(Icons.Filled.SearchOff, stringResource(R.string.android_search_no_results, query))
        else -> LazyColumn(Modifier.fillMaxSize()) {
            groups.forEach { (family, contracts) ->
                searchGroup(family, contracts, exchange, family in expanded, onToggle = {
                    expanded = if (family in expanded) expanded - family else expanded + family
                }) { contract ->
                    scope.launch {
                        if (model.addWatchlist(contract, exchange)) {
                            analytics.log(
                                AnalyticsEvent.INSTRUMENT_ADDED,
                                mapOf(
                                    AnalyticsProperty.EXCHANGE to exchange.rawValue,
                                    AnalyticsProperty.FAMILY to contract.family,
                                    AnalyticsProperty.SYMBOL to contract.symbol,
                                    AnalyticsProperty.SOURCE to AnalyticsSource.SEARCH.rawValue,
                                ),
                            )
                            onAdded()
                            focus.clearFocus()
                        }
                    }
                }
            }
        }
    }
}

private fun LazyListScope.searchGroup(
    family: String,
    contracts: List<InstrumentSummary>,
    exchange: ExchangeID,
    isExpanded: Boolean,
    onToggle: () -> Unit,
    onAdd: (InstrumentSummary) -> Unit,
) {
    item(key = "header-$family") {
        val hidden = contracts.size - COLLAPSED_LIMIT
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            InstrumentIcon(family)
            Spacer(Modifier.width(12.dp))
            Text(familyDisplayName(family), style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
            if (hidden > 0) {
                TextButton(onClick = onToggle) {
                    Text(if (isExpanded) stringResource(R.string.action_collapse) else stringResource(R.string.action_show_more, hidden))
                    Icon(if (isExpanded) Icons.Filled.ExpandLess else Icons.Filled.ExpandMore, null)
                }
            }
        }
    }
    items(if (isExpanded) contracts else contracts.take(COLLAPSED_LIMIT), key = { it.symbol }) { contract ->
        Row(
            Modifier
                .fillMaxWidth()
                .clickable { onAdd(contract) }
                .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Text(contract.displayName, style = MaterialTheme.typography.bodyLarge)
                contract.expiration?.let {
                    Text(formatDate(it, exchange.zone), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            Icon(Icons.Filled.AddCircle, stringResource(R.string.action_add), tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(28.dp))
        }
    }
    item(key = "divider-$family") { HorizontalDivider() }
}

/** The card's pinned action pair: the two calculators, side by side. */
@Composable
fun CalculatorButtons(detail: InstrumentDetail, nav: NavController, modifier: Modifier = Modifier) {
    Row(modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        FilledTonalButton(onClick = { nav.openAveraging(detail) }, modifier = Modifier.weight(1f)) {
            Icon(Icons.AutoMirrored.Filled.CallMerge, null, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(6.dp))
            Text(stringResource(R.string.action_averaging), fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        androidx.compose.material3.Button(onClick = { nav.openLotCalc(detail) }, modifier = Modifier.weight(1f)) {
            Icon(Icons.Filled.Calculate, null, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(6.dp))
            Text(stringResource(R.string.action_position_sizing), fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}
