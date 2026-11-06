package com.mesterra.tradersuite.features.ui

import androidx.activity.compose.BackHandler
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Layers
import androidx.compose.material.icons.filled.ScatterPlot
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.SearchOff
import androidx.compose.material.icons.filled.UnfoldMore
import androidx.compose.material.icons.filled.WifiOff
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
import androidx.compose.material3.ModalBottomSheet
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
import androidx.compose.material3.rememberModalBottomSheetState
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
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavBackStackEntry
import androidx.navigation.NavController
import com.mesterra.tradersuite.exchange.ExchangeID
import com.mesterra.tradersuite.exchange.OptionSummary
import com.mesterra.tradersuite.exchange.OptionUnderlying
import com.mesterra.tradersuite.features.blocked
import com.mesterra.tradersuite.features.logExchange
import com.mesterra.tradersuite.features.log
import com.mesterra.tradersuite.features.TrackScreen
import com.mesterra.tradersuite.features.AnalyticsFeature
import com.mesterra.tradersuite.features.AnalyticsSource
import com.mesterra.tradersuite.features.AnalyticsScreen
import com.mesterra.tradersuite.features.AnalyticsProperty
import com.mesterra.tradersuite.features.AnalyticsEvent
import com.mesterra.tradersuite.features.InstrumentArtwork
import com.mesterra.tradersuite.features.LocalAppEnvironment
import com.mesterra.tradersuite.features.OptionCardInput
import com.mesterra.tradersuite.features.OptionChainViewModel
import com.mesterra.tradersuite.features.OptionStrategyListViewModel
import com.mesterra.tradersuite.features.OptionsRegionPolicy
import com.mesterra.tradersuite.features.OptionsViewModel
import com.mesterra.tradersuite.features.R
import com.mesterra.tradersuite.features.StrikeRow
import com.mesterra.tradersuite.features.displayCode
import com.mesterra.tradersuite.features.formatDate
import com.mesterra.tradersuite.features.formatDecimal
import com.mesterra.tradersuite.features.formatMoney
import com.mesterra.tradersuite.features.formatStrike
import com.mesterra.tradersuite.persistence.OptionStrategyEntity
import java.util.Locale
import kotlinx.coroutines.launch

private const val EXCHANGE_KEY = "options.exchange"
private const val SEGMENT_KEY = "options.segment"
private const val REGION_NOTICE_KEY = "options.regionNoticeShown"
private const val SEGMENT_BOARD = "board"
private const val SEGMENT_STRATEGIES = "strategies"

/** The board and its chain cache live as long as the tab's graph: a chain can be 13 MB to refetch. */
@Composable
fun optionsBoard(nav: NavController, entry: NavBackStackEntry): OptionsViewModel {
    val env = LocalAppEnvironment.current
    val owner = remember(entry) { nav.getBackStackEntry<OptionsGraph>() }
    return viewModel(viewModelStoreOwner = owner) { OptionsViewModel(env.registry) }
}

/** The underlying's name: the friendly one when the app knows it, else the feed's. */
@Composable
private fun underlyingTitle(underlying: OptionUnderlying): String =
    InstrumentArtwork.forFamily(underlying.family).title?.let { stringResource(it) } ?: underlying.displayName

/**
 * The options tab. "Board": the market's underlyings -> chain -> card, and it comes first since
 * strategies start empty for a newcomer. "Strategies": saved multi-leg constructions. While search is
 * active the board results show regardless of the segment.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OptionsScreen(nav: NavController, entry: NavBackStackEntry) {
    val env = LocalAppEnvironment.current
    val board = optionsBoard(nav, entry)
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    val region = remember { Locale.getDefault().country }
    val exchanges = remember { env.availableExchanges.filter { env.registry.optionChainProvider(it) != null } }

    // Same reasoning as the bonds tab: no "first visit" flag written during composition.
    var showRegionNotice by remember {
        mutableStateOf(OptionsRegionPolicy.showsUnsupportedRegionNotice(region) && env.preferences.getString(REGION_NOTICE_KEY) == null)
    }
    var exchange by remember {
        val preferred = OptionsRegionPolicy.defaultExchange(region)
        val fallback = if (preferred in exchanges) preferred else exchanges.firstOrNull() ?: ExchangeID.CME
        mutableStateOf(ExchangeID.fromRawValue(env.preferences.getString(EXCHANGE_KEY).orEmpty())?.takeIf { it in exchanges } ?: fallback)
    }
    LaunchedEffect(Unit) {
        if (env.preferences.getString(EXCHANGE_KEY) == null) env.preferences.putString(EXCHANGE_KEY, exchange.rawValue)
    }
    val strategies = viewModel { OptionStrategyListViewModel(env.optionStrategies, exchange) }

    var segment by remember { mutableStateOf(env.preferences.getString(SEGMENT_KEY) ?: SEGMENT_BOARD) }
    var query by rememberSaveable { mutableStateOf("") }
    var searchFocused by remember { mutableStateOf(false) }
    val isSearchActive = searchFocused || query.isNotEmpty()
    var showCreate by remember { mutableStateOf(false) }
    var showPaywall by remember { mutableStateOf(false) }
    var refreshing by remember { mutableStateOf(false) }
    val isSubscribed = env.subscriptions.isSubscribed()
    val requestCreate = {
        if (isSubscribed) {
            showCreate = true
        } else {
            env.analytics.blocked(AnalyticsFeature.OPTION_STRATEGIES)
            showPaywall = true
        }
    }
    TrackScreen(AnalyticsScreen.OPTIONS)

    LaunchedEffect(exchange) {
        strategies.reload(exchange)
        board.load(exchange)
    }
    BackHandler(isSearchActive) {
        query = ""
        focus.clearFocus()
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { DepositsBarTitle(stringResource(R.string.tab_options)) },
                navigationIcon = {
                    if (exchanges.size > 1) {
                        ExchangeMenu(exchange, exchanges) {
                            exchange = it
                            env.preferences.putString(EXCHANGE_KEY, it.rawValue)
                        }
                    }
                },
                actions = {
                    DepositsAction { nav.navigate(OptionDepositsRoute(exchange.rawValue)) }
                    if (segment == SEGMENT_STRATEGIES) {
                        IconButton(onClick = requestCreate) {
                            Icon(Icons.Filled.Add, stringResource(R.string.option_strategy_create), tint = if (isSubscribed) Color.Unspecified else ProGold)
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
                placeholder = { Text(stringResource(R.string.options_search_prompt), maxLines = 1, overflow = TextOverflow.Ellipsis) },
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
            if (!isSearchActive) {
                SingleChoiceSegmentedButtonRow(FormModifier) {
                    listOf(SEGMENT_BOARD to R.string.options_segment_board, SEGMENT_STRATEGIES to R.string.options_segment_strategies)
                        .forEachIndexed { index, (value, title) ->
                            SegmentedButton(
                                selected = segment == value,
                                onClick = {
                                    segment = value
                                    env.preferences.putString(SEGMENT_KEY, value)
                                },
                                shape = SegmentedButtonDefaults.itemShape(index, 2),
                                modifier = Modifier.testTag("options.segment.$value"),
                            ) { Text(stringResource(title)) }
                        }
                }
                Spacer(Modifier.height(8.dp))
            }
            PullToRefreshBox(
                isRefreshing = refreshing,
                onRefresh = {
                    scope.launch {
                        refreshing = true
                        board.load(exchange, force = true)
                        strategies.reload()
                        refreshing = false
                    }
                },
                modifier = Modifier.fillMaxSize(),
            ) {
                if (isSearchActive || segment == SEGMENT_BOARD) {
                    BoardList(board, exchange, query, nav)
                } else {
                    StrategiesList(strategies, isSubscribed, nav, requestCreate)
                }
            }
        }
    }

    if (showCreate) {
        StrategyCreateSheet(board, onDismiss = { showCreate = false }) { name, family, fallback ->
            showCreate = false
            scope.launch {
                val created = strategies.create(name, family, fallback)
                nav.navigate(OptionStrategyEditorRoute(created.id.toString(), exchange.rawValue))
            }
        }
    }
    if (showPaywall) PaywallSheet { showPaywall = false }
    if (showRegionNotice) {
        val dismiss = {
            showRegionNotice = false
            env.preferences.putString(REGION_NOTICE_KEY, "1")
        }
        AlertDialog(
            onDismissRequest = dismiss,
            title = { Text(stringResource(R.string.options_region_notice_title)) },
            text = { Text(stringResource(R.string.options_region_notice_message)) },
            confirmButton = { TextButton(onClick = dismiss) { Text(stringResource(R.string.options_region_notice_ok)) } },
        )
    }
}

@Composable
private fun BoardList(board: OptionsViewModel, exchange: ExchangeID, query: String, nav: NavController) {
    val scope = rememberCoroutineScope()
    val resources = LocalResources.current
    val families = board.families(query) { family ->
        InstrumentArtwork.forFamily(family).title?.let(resources::getString) ?: family
    }
    LazyColumn(Modifier.fillMaxSize()) {
        when {
            board.isLoading && board.underlyings.isEmpty() -> item {
                Column(Modifier.fillMaxWidth().padding(48.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    CircularProgressIndicator()
                    Spacer(Modifier.height(12.dp))
                    Text(stringResource(R.string.options_loading), color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            board.errorMessage != null && board.underlyings.isEmpty() -> item {
                Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                    EmptyState(Icons.Filled.WifiOff, stringResource(R.string.options_error_title), description = board.errorMessage!!.resolve())
                    Button(onClick = { scope.launch { board.load(exchange, force = true) } }) { Text(stringResource(R.string.action_retry)) }
                }
            }
            families.isEmpty() && query.isBlank() -> item {
                EmptyState(Icons.Filled.ScatterPlot, stringResource(R.string.options_empty_title), description = stringResource(R.string.options_empty_description))
            }
            families.isEmpty() -> item { EmptyState(Icons.Filled.SearchOff, stringResource(R.string.android_search_no_results, query)) }
            else -> {
                items(families, key = { it.family }) { underlying ->
                    UnderlyingRow(underlying, exchange) {
                        nav.navigate(OptionChainRoute(underlying.family, underlying.displayName, exchange.rawValue))
                    }
                    HorizontalDivider()
                }
                item {
                    FooterText(
                        stringResource(if (exchange == ExchangeID.MOEX) R.string.options_board_footer else R.string.options_board_footer_cboe),
                        Modifier.padding(16.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun UnderlyingRow(underlying: OptionUnderlying, exchange: ExchangeID, onOpen: () -> Unit) {
    val code = displayCode(underlying.family)
    Row(Modifier.fillMaxWidth().testTag("optionFamily.${underlying.family}").clickable(onClick = onOpen).padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        InstrumentIcon(code)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(underlyingTitle(underlying), style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                underlying.expirationCount?.let { stringResource(R.string.option_family_subtitle, code, it) } ?: code,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        underlying.nearestExpiration?.let { nearest ->
            Column(horizontalAlignment = Alignment.End) {
                Text(formatDate(nearest, exchange.zone), style = MaterialTheme.typography.bodyMedium)
                Text(stringResource(R.string.option_family_nearest), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun StrategiesList(model: OptionStrategyListViewModel, isSubscribed: Boolean, nav: NavController, onCreate: () -> Unit) {
    val scope = rememberCoroutineScope()
    LazyColumn(Modifier.fillMaxSize()) {
        if (model.strategies.isEmpty()) {
            item {
                Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                    EmptyState(Icons.Filled.Layers, stringResource(R.string.option_strategies_empty_title), description = stringResource(R.string.option_strategies_empty_description))
                    Button(onClick = onCreate) {
                        Text(stringResource(R.string.option_strategy_create))
                        if (!isSubscribed) {
                            Spacer(Modifier.width(6.dp))
                            ProBadge()
                        }
                    }
                }
            }
        }
        items(model.strategies, key = { it.id.toString() }) { strategy ->
            val dismiss = rememberSwipeToDismissBoxState()
            SwipeToDismissBox(
                state = dismiss,
                enableDismissFromStartToEnd = false,
                backgroundContent = { DeleteBackground(dismiss.targetValue != SwipeToDismissBoxValue.Settled) },
                onDismiss = { scope.launch { model.delete(strategy) } },
            ) {
                // Existing strategies stay viewable and editable without a subscription.
                Surface(Modifier.fillMaxWidth()) { StrategyRow(strategy, model, nav) }
            }
            HorizontalDivider()
        }
    }
}

@Composable
private fun StrategyRow(strategy: OptionStrategyEntity, model: OptionStrategyListViewModel, nav: NavController) {
    val code = displayCode(strategy.underlyingFamily)
    Row(
        Modifier
            .fillMaxWidth()
            .testTag("strategyRow.${strategy.id}")
            .clickable { nav.navigate(OptionStrategyEditorRoute(strategy.id.toString(), strategy.exchangeIDRaw)) }
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        InstrumentIcon(code)
        Spacer(Modifier.width(12.dp))
        Column {
            Text(strategy.name, style = MaterialTheme.typography.titleMedium)
            Text(
                stringResource(R.string.option_strategy_row_subtitle, code, model.legCount(strategy)),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

/** An optional name plus the underlying, picked from the board. Creating opens the editor. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun StrategyCreateSheet(board: OptionsViewModel, onDismiss: () -> Unit, onCreate: (name: String, family: String, fallbackName: String) -> Unit) {
    val resources = LocalResources.current
    var name by remember { mutableStateOf("") }
    var filter by remember { mutableStateOf("") }
    val friendly = { family: String -> InstrumentArtwork.forFamily(family).title?.let(resources::getString) ?: family }
    val families = board.families(filter, friendly)
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxSize().imePadding()) {
            Text(stringResource(R.string.option_strategy_create), style = MaterialTheme.typography.titleLarge, modifier = FormModifier)
            OutlinedTextField(
                value = name,
                onValueChange = { name = it },
                label = { Text(stringResource(R.string.option_strategy_name_placeholder)) },
                singleLine = true,
                modifier = FormModifier.padding(top = 8.dp),
            )
            FooterText(stringResource(R.string.option_strategy_name_footer), FormModifier)
            SectionTitle(stringResource(R.string.option_strategy_pick_family), FormModifier)
            OutlinedTextField(
                value = filter,
                onValueChange = { filter = it },
                placeholder = { Text(stringResource(R.string.options_search_prompt), maxLines = 1) },
                leadingIcon = { Icon(Icons.Filled.Search, null) },
                singleLine = true,
                modifier = FormModifier,
            )
            when {
                board.underlyings.isEmpty() && board.isLoading -> Box(Modifier.fillMaxWidth().padding(48.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
                board.underlyings.isEmpty() -> FooterText(stringResource(R.string.options_error_load), FormModifier)
                else -> LazyColumn(Modifier.fillMaxSize()) {
                    items(families, key = { it.family }) { underlying ->
                        val code = displayCode(underlying.family)
                        val title = underlyingTitle(underlying)
                        Row(
                            Modifier.fillMaxWidth().clickable { onCreate(name, underlying.family, title) }.padding(horizontal = 16.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            InstrumentIcon(code, size = 32.dp)
                            Spacer(Modifier.width(12.dp))
                            Text(title, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(code, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        HorizontalDivider()
                    }
                }
            }
        }
    }
}

/**
 * One underlying's chain: series picker, the price that centers it, and the strike table. Loads on
 * demand (Cboe serves one heavy document per underlying; MOEX slices its cached board).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OptionChainScreen(family: String, displayName: String, exchange: ExchangeID, nav: NavController, entry: NavBackStackEntry) {
    TrackScreen(AnalyticsScreen.OPTION_CHAIN)
    val board = optionsBoard(nav, entry)
    var chain by remember { mutableStateOf(board.cachedChain(family)) }
    LaunchedEffect(family) { if (chain == null) chain = board.loadChain(family, exchange) }
    val title = InstrumentArtwork.forFamily(family).title?.let { stringResource(it) } ?: displayName

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                navigationIcon = {
                    IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.android_back)) }
                },
            )
        },
    ) { padding ->
        val loaded = chain
        if (loaded == null) {
            Box(Modifier.padding(padding).fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
        } else {
            val model = viewModel(key = "chain-$exchange-$family") { OptionChainViewModel(family, exchange, loaded) }
            ChainContent(model, Modifier.padding(padding), nav)
        }
    }
}

@Composable
private fun ChainContent(model: OptionChainViewModel, modifier: Modifier, nav: NavController) {
    val env = LocalAppEnvironment.current
    val exchange = model.exchange
    // Another series may sit on another contract: refill, if still empty.
    LaunchedEffect(model.selectedExpiration) {
        env.registry.optionChainProvider(exchange)?.let { model.autoFillFuturesPrice(it) }
    }
    val rows = model.rows
    val atm = model.atmStrike
    LazyColumn(modifier.fillMaxSize().imePadding()) {
        item {
            Column(FormModifier) {
                SeriesRow(model.selectedExpiration?.let { formatDate(it, exchange.zone) } ?: "—", model.expirations.map { it to formatDate(it, exchange.zone) }) {
                    model.selectedExpiration = it
                }
                NumberField(stringResource(R.string.option_chain_futures_price), model.futuresPriceText) { model.futuresPriceText = it }
                model.underlyingSymbol?.let { FooterText(stringResource(R.string.option_chain_underlying_format, displayCode(it))) }
                FooterText(stringResource(R.string.option_chain_futures_footer))
                Spacer(Modifier.height(8.dp))
            }
        }
        if (rows.isEmpty()) {
            item { FooterText(stringResource(R.string.option_chain_empty), FormModifier) }
        } else {
            stickyHeader {
                Row(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface).padding(horizontal = 16.dp, vertical = 6.dp)) {
                    listOf(R.string.option_chain_call, R.string.option_chain_strike, R.string.option_chain_put).forEach {
                        Text(stringResource(it), Modifier.weight(1f), textAlign = TextAlign.Center, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                HorizontalDivider()
            }
            items(rows, key = { it.strike.toPlainString() }) { row ->
                StrikeRowView(row, atm != null && row.strike.compareTo(atm) == 0, exchange) { option ->
                    nav.navigate(OptionCardRoute(cardRouteJson(option, model.typedFuturesPriceText), exchange.rawValue))
                }
            }
            item {
                FooterText(
                    stringResource(if (exchange == ExchangeID.MOEX) R.string.option_chain_margin_footer else R.string.option_chain_premium_footer),
                    Modifier.padding(16.dp),
                )
            }
        }
    }
}

private fun cardRouteJson(option: OptionSummary, futuresPriceText: String): String =
    kotlinx.serialization.json.Json.encodeToString(OptionCardInput.serializer(), OptionCardInput.of(option, futuresPriceText))

/** The label + a menu of expirations; a disabled menu when there's nothing else to pick. */
@Composable
fun <T> SeriesRow(selectedText: String, options: List<Pair<T, String>>, onSelect: (T) -> Unit) {
    var menu by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(R.string.option_chain_series), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
        Box {
            TextButton(onClick = { menu = true }, enabled = options.size > 1) {
                Text(selectedText, fontWeight = FontWeight.SemiBold)
                Icon(Icons.Filled.UnfoldMore, null, modifier = Modifier.size(16.dp))
            }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                options.forEach { (value, title) ->
                    DropdownMenuItem(text = { Text(title) }, onClick = {
                        menu = false
                        onSelect(value)
                    })
                }
            }
        }
    }
}

/** call | strike | put. MOEX cells show the buyer's margin, Cboe cells the delayed premium. */
@Composable
private fun StrikeRowView(row: StrikeRow, isAtm: Boolean, exchange: ExchangeID, onOpen: (OptionSummary) -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .background(if (isAtm) MaterialTheme.colorScheme.primary.copy(alpha = 0.12f) else Color.Transparent)
            .padding(horizontal = 16.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        SideCell(row.call, ProfitGreen, exchange, Modifier.weight(1f), onOpen)
        Text(formatStrike(row.strike), Modifier.weight(1f), textAlign = TextAlign.Center, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, maxLines = 1)
        SideCell(row.put, LossRed, exchange, Modifier.weight(1f), onOpen)
    }
}

@Composable
private fun SideCell(option: OptionSummary?, tint: Color, exchange: ExchangeID, modifier: Modifier, onOpen: (OptionSummary) -> Unit) {
    if (option == null) {
        Text("—", modifier, textAlign = TextAlign.Center, color = MaterialTheme.colorScheme.onSurfaceVariant)
        return
    }
    val text = option.marginBuy?.let { formatMoney(it, exchange.currencyCode) } ?: option.referencePremium?.let { formatDecimal(it) } ?: "—"
    Text(
        text,
        modifier
            .background(tint.copy(alpha = 0.12f), RoundedCornerShape(8.dp))
            .testTag("optionCell.${option.symbol}")
            .clickable { onOpen(option) }
            .padding(horizontal = 4.dp, vertical = 8.dp),
        textAlign = TextAlign.Center,
        color = tint,
        style = MaterialTheme.typography.bodySmall,
        fontWeight = FontWeight.Medium,
        maxLines = 1,
    )
}
