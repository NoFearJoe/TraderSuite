package com.mesterra.tradersuite.features

import androidx.annotation.StringRes
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import com.mesterra.tradersuite.core.CommissionModel
import com.mesterra.tradersuite.core.ContractSpec
import com.mesterra.tradersuite.core.TradeDirection
import com.mesterra.tradersuite.core.TradePerformance
import com.mesterra.tradersuite.core.over
import com.mesterra.tradersuite.core.toDecimal
import com.mesterra.tradersuite.exchange.ExchangeError
import com.mesterra.tradersuite.exchange.ExchangeID
import com.mesterra.tradersuite.exchange.ExchangeRegistry
import com.mesterra.tradersuite.exchange.InstrumentSummary
import com.mesterra.tradersuite.exchange.frontInstrument
import com.mesterra.tradersuite.persistence.DepositAssetClass
import com.mesterra.tradersuite.persistence.DepositEntity
import com.mesterra.tradersuite.persistence.DepositStore
import com.mesterra.tradersuite.persistence.TradeEntity
import com.mesterra.tradersuite.persistence.TradeJournalStore
import com.mesterra.tradersuite.persistence.WatchlistEntity
import com.mesterra.tradersuite.persistence.WatchlistStore
import java.math.BigDecimal
import java.time.Instant
import java.time.ZoneId
import java.util.UUID
import kotlinx.serialization.SerializationException

/*
 * View models hold UI state in Compose snapshot state and do their work in suspend functions the
 * screens launch, so tests just call them. Store failures reach the screen as a message.
 */

/** A message for the screen, resolved against resources there. */
data class UiText(@param:StringRes val id: Int, val args: List<Any> = emptyList())

/** A value snapshot of an instrument, for navigation: a watchlist row can vanish while viewed. */
data class InstrumentDetail(
    val exchange: ExchangeID,
    val family: String,
    val symbol: String,
    val expiration: Instant?,
    val iconUrl: String?,
) {
    /** Rebuild an [InstrumentSummary] (e.g. to re-add to the watchlist). */
    val asSummary: InstrumentSummary
        get() = InstrumentSummary(symbol, family, symbol, expiration == null, expiration, iconUrl)

    companion object {
        /** Null if the row's stored exchange id is unknown. */
        fun of(entry: WatchlistEntity): InstrumentDetail? =
            ExchangeID.fromRawValue(entry.exchangeIDRaw)?.let {
                InstrumentDetail(it, entry.family, entry.activeSymbol, entry.activeExpiration, entry.iconUrl)
            }
    }
}

/**
 * Drives the watchlist: tracks instrument families, resolves their current front contract, surfaces
 * expiration status, and rolls expired contracts forward.
 */
class WatchlistViewModel(
    private val store: WatchlistStore,
    private val registry: ExchangeRegistry,
    private val scheduler: NotificationScheduling? = null,
) : ViewModel() {
    var watchlist by mutableStateOf(emptyList<WatchlistEntity>())
        private set
    var errorMessage by mutableStateOf<UiText?>(null)
    var isWorking by mutableStateOf(false)
        private set

    /** Instruments matching the current search query (for adding to the watchlist). */
    var searchResults by mutableStateOf(emptyList<InstrumentSummary>())
        private set

    /** True while the instrument list for an exchange is being fetched. */
    var isSearching by mutableStateOf(false)
        private set

    /** Per exchange, so typing doesn't refetch on each keystroke. */
    private val instrumentCache = HashMap<ExchangeID, List<InstrumentSummary>>()
    private var started = false

    suspend fun reload() {
        watchlist = store.all()
    }

    /** Once per view model: load, roll what expired, rebuild reminders. Returns how many contracts rolled. */
    suspend fun start(now: Instant = Instant.now()): Int {
        if (started) {
            reload()
            return 0
        }
        started = true
        reload()
        val rolled = rolloverExpired(now)
        syncReminders(now)
        return rolled
    }

    /** Rebuild expiration reminders, respecting per-instrument preferences. */
    suspend fun syncReminders(now: Instant = Instant.now()) {
        val scheduler = scheduler ?: return
        val reminders = watchlist.flatMap { entry ->
            val expiration = entry.activeExpiration
            if (!entry.notificationEnabled || expiration == null) return@flatMap emptyList()
            ExpirationNotificationBuilder.build(
                listOf(WatchlistExpiry(entry.family, entry.activeSymbol, expiration, exchangeZone(entry))),
                now,
                leadDays = listOf(entry.notificationLeadDays),
            )
        }
        scheduler.replaceExpirationReminders(reminders)
    }

    suspend fun notificationAuthorizationStatus(): NotificationAuthorization =
        scheduler?.authorizationStatus() ?: NotificationAuthorization.NOT_DETERMINED

    suspend fun requestNotificationAuthorization(): Boolean = scheduler?.requestAuthorization() ?: false

    /** Save a notification preference and reschedule all reminders. */
    suspend fun setNotification(entry: WatchlistEntity, enabled: Boolean, leadDays: Int, now: Instant = Instant.now()) {
        store.saveNotification(entry, enabled, leadDays)
        reload()
        syncReminders(now)
    }

    fun status(entry: WatchlistEntity, now: Instant = Instant.now()): ExpirationStatus =
        ExpirationPolicy.status(entry.activeExpiration, now, zone = exchangeZone(entry))

    private fun exchangeZone(entry: WatchlistEntity): ZoneId =
        (ExchangeID.fromRawValue(entry.exchangeIDRaw) ?: ExchangeID.MOEX).zone

    /**
     * Filter the exchange's instruments by a free-text query (symbol, family or display name),
     * nearest expiration first. An empty query clears the results.
     */
    suspend fun search(rawQuery: String, exchange: ExchangeID) {
        val query = rawQuery.trim().lowercase()
        if (query.isEmpty()) {
            searchResults = emptyList()
            return
        }
        searchResults = instruments(exchange)
            .filter {
                query in it.symbol.lowercase() || query in it.family.lowercase() || query in it.displayName.lowercase()
            }
            .sortedWith(compareBy<InstrumentSummary> { it.expiration ?: Instant.MAX }.thenBy { it.symbol })
    }

    private suspend fun instruments(exchange: ExchangeID): List<InstrumentSummary> {
        instrumentCache[exchange]?.let { return it }
        val adapter = registry.adapter(exchange) ?: return emptyList()
        isSearching = true
        return try {
            adapter.fetchInstruments().also { instrumentCache[exchange] = it }
        } catch (_: ExchangeError) {
            errorMessage = UiText(R.string.error_load_instruments)
            emptyList()
        } finally {
            isSearching = false
        }
    }

    /**
     * Add a specific contract picked from search: stored directly, without re-resolving the front
     * (we already have the symbol + expiration). Expiration roll-over still applies later.
     */
    suspend fun addWatchlist(contract: InstrumentSummary, exchange: ExchangeID, now: Instant = Instant.now()): Boolean {
        isWorking = true
        try {
            store.add(
                exchangeIDRaw = exchange.rawValue,
                family = contract.family,
                activeSymbol = contract.symbol,
                displayName = contract.displayName,
                activeExpiration = contract.expiration,
                iconUrl = contract.iconUrl,
            )
            errorMessage = null
            reload()
            syncReminders(now)
            return true
        } finally {
            isWorking = false
        }
    }

    /** Whether a specific contract is already tracked on an exchange. */
    fun isWatchlist(symbol: String, exchange: ExchangeID): Boolean =
        watchlist.any { it.activeSymbol == symbol && it.exchangeIDRaw == exchange.rawValue }

    /** Number of tracked instruments on a given exchange. */
    fun count(exchange: ExchangeID): Int = watchlist.count { it.exchangeIDRaw == exchange.rawValue }

    /** Track a new family: resolve its current front contract and store it. */
    suspend fun addWatchlist(
        family: String,
        displayName: String? = null,
        exchange: ExchangeID,
        now: Instant = Instant.now(),
    ): Boolean {
        val trimmed = family.trim()
        if (trimmed.isEmpty()) {
            errorMessage = UiText(R.string.error_empty_instrument_code)
            return false
        }
        val adapter = registry.adapter(exchange)
        if (adapter == null) {
            errorMessage = UiText(R.string.error_exchange_unavailable)
            return false
        }
        isWorking = true
        try {
            val front = adapter.frontInstrument(trimmed, now)
            store.add(exchange.rawValue, trimmed, front.symbol, displayName ?: trimmed, front.expiration, front.iconUrl)
            errorMessage = null
            reload()
            syncReminders(now)
            return true
        } catch (_: ExchangeError.InstrumentNotFound) {
            errorMessage = UiText(R.string.error_contract_not_found, listOf(trimmed))
            return false
        } catch (_: ExchangeError) {
            errorMessage = UiText(R.string.error_load_contract)
            return false
        } finally {
            isWorking = false
        }
    }

    /**
     * Roll one entry to the current front contract. [quiet] suppresses [errorMessage]: BACKGROUND
     * rolls must not surface a banner for a load the user never started.
     */
    suspend fun roll(entry: WatchlistEntity, quiet: Boolean = false, now: Instant = Instant.now()): Boolean {
        val adapter = ExchangeID.fromRawValue(entry.exchangeIDRaw)?.let(registry::adapter)
        if (adapter == null) {
            if (!quiet) errorMessage = UiText(R.string.error_exchange_unavailable)
            return false
        }
        isWorking = true
        try {
            val front = adapter.frontInstrument(entry.family, now)
            // Contracts are tracked individually, so the front may already be tracked by another
            // entry. Rolling onto it would duplicate the contract: drop the expired entry instead.
            val alreadyTracked = front.symbol != entry.activeSymbol && watchlist.any {
                it.id != entry.id && it.exchangeIDRaw == entry.exchangeIDRaw && it.activeSymbol == front.symbol
            }
            if (alreadyTracked) {
                store.delete(entry)
            } else {
                store.roll(entry, front.symbol, front.expiration, front.iconUrl)
            }
            if (!quiet) errorMessage = null
            reload()
            syncReminders(now)
            return true
        } catch (_: ExchangeError) {
            if (!quiet) errorMessage = UiText(R.string.error_update_contract)
            return false
        } finally {
            isWorking = false
        }
    }

    /** Auto-rollover: per-entry failures are skipped silently so one family doesn't block the rest. */
    suspend fun rolloverExpired(now: Instant = Instant.now()): Int =
        watchlist.filter { status(it, now) == ExpirationStatus.Expired }.count { roll(it, quiet = true, now = now) }

    /** Remove the entry tracking a specific contract on an exchange, if present. */
    suspend fun removeWatchlist(symbol: String, exchange: ExchangeID) {
        watchlist.firstOrNull { it.activeSymbol == symbol && it.exchangeIDRaw == exchange.rawValue }?.let { remove(it) }
    }

    suspend fun remove(entry: WatchlistEntity) {
        store.delete(entry)
        reload()
    }

    /** Persist a displayed (per-exchange) slice of the list in its dragged order. */
    suspend fun reorder(displayed: List<WatchlistEntity>) {
        store.reorder(displayed)
        reload()
    }
}

/** Drives deposit management. Deposits are scoped per (exchange, instrument class). */
class DepositsViewModel(
    private val store: DepositStore,
    exchangeFilter: ExchangeID,
    val assetClass: DepositAssetClass = DepositAssetClass.FUTURES,
) : ViewModel() {
    /** The exchange whose deposits are shown; change it through [selectExchange]. */
    var exchangeFilter by mutableStateOf(exchangeFilter)
        private set
    var deposits by mutableStateOf(emptyList<DepositEntity>())
        private set
    var errorMessage by mutableStateOf<UiText?>(null)

    suspend fun reload() {
        deposits = store.deposits(exchangeFilter.rawValue, assetClass)
    }

    suspend fun selectExchange(exchange: ExchangeID) {
        exchangeFilter = exchange
        reload()
    }

    /** Validate and create a deposit. Null on invalid input, with [errorMessage] set. */
    suspend fun addDeposit(name: String, exchange: ExchangeID, balanceText: String): DepositEntity? {
        val balance = validate(balanceText) ?: return null
        val deposit = store.add(
            name = name.trim().ifEmpty { exchange.displayName },
            exchangeIDRaw = exchange.rawValue,
            assetClass = assetClass,
            balance = balance,
            currencyCode = exchange.currencyCode,
        )
        errorMessage = null
        reload()
        return deposit
    }

    /** Apply edits to an existing deposit. False on invalid input. */
    suspend fun updateDeposit(deposit: DepositEntity, name: String, balanceText: String): Boolean {
        val balance = validate(balanceText) ?: return false
        store.update(deposit.copy(name = name.trim().ifEmpty { deposit.name }, balance = balance))
        errorMessage = null
        reload()
        return true
    }

    suspend fun delete(deposit: DepositEntity) {
        store.delete(deposit)
        reload()
    }

    private fun validate(balanceText: String): BigDecimal? {
        val balance = parseDecimal(balanceText)?.takeIf { it.signum() > 0 }
        if (balance == null) errorMessage = UiText(R.string.error_balance_positive)
        return balance
    }
}

/** Aggregate performance over the closed trades of one exchange. */
data class JournalStats(
    val closedCount: Int,
    val winCount: Int,
    /** Sum of the signed money results, commission included. */
    val totalProfit: BigDecimal,
    /** Mean R-multiple over trades with a positive planned risk; null when none. */
    val averageR: BigDecimal?,
) {
    /** Share of profitable trades, in whole percent (0–100). */
    val winRatePercent: BigDecimal
        get() = if (closedCount == 0) BigDecimal.ZERO else (winCount.toDecimal() * BigDecimal(100)) over closedCount.toDecimal()
}

/** Time window for browsing the journal. Rolling windows anchor to now; TODAY starts at midnight. */
enum class JournalPeriod {
    ALL,
    MONTH,
    WEEK,
    TODAY;

    /** Trades at or after this instant fall inside the period; null = unbounded. */
    fun startDate(now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault()): Instant? {
        val local = now.atZone(zone)
        return when (this) {
            ALL -> null
            MONTH -> local.minusMonths(1).toInstant()
            WEEK -> local.minusDays(7).toInstant()
            TODAY -> local.toLocalDate().atStartOfDay(zone).toInstant()
        }
    }
}

/** One step of the cumulative P&L curve: a closed trade in close order and the running total. */
data class EquityPoint(
    /** 1-based position in close order. */
    val index: Int,
    val date: Instant,
    val profit: BigDecimal,
    val cumulative: BigDecimal,
)

/** Bridge the persisted raw direction to the calculation-layer type. */
val TradeEntity.tradeDirection: TradeDirection
    get() = if (directionRaw == "short") TradeDirection.SHORT else TradeDirection.LONG

/** The raw value persisted in `TradeEntity.directionRaw`. */
val TradeDirection.journalRawValue: String
    get() = if (this == TradeDirection.SHORT) "short" else "long"

/**
 * Drives the trade journal: lists saved trades, closes them with an exit price (the result comes
 * from `TradePerformance` over the contract snapshot on the trade), and aggregates statistics.
 */
class TradeJournalViewModel(private val store: TradeJournalStore) : ViewModel() {
    var trades by mutableStateOf(emptyList<TradeEntity>())
        private set
    var errorMessage by mutableStateOf<UiText?>(null)

    suspend fun reload() {
        trades = store.all()
    }

    /** Open trades of an exchange, filtered by when they were OPENED. */
    fun openTrades(exchange: ExchangeID, period: JournalPeriod = JournalPeriod.ALL, now: Instant = Instant.now()): List<TradeEntity> {
        val start = period.startDate(now)
        return trades.filter { it.exchangeIDRaw == exchange.rawValue && it.isOpen && (start == null || it.openedAt >= start) }
    }

    /** Closed trades, filtered by when they were CLOSED: opened last month, closed today is "today". */
    fun closedTrades(exchange: ExchangeID, period: JournalPeriod = JournalPeriod.ALL, now: Instant = Instant.now()): List<TradeEntity> {
        val start = period.startDate(now)
        return trades.filter {
            it.exchangeIDRaw == exchange.rawValue && !it.isOpen && (start == null || (it.closedAt ?: it.openedAt) >= start)
        }
    }

    fun count(exchange: ExchangeID): Int = trades.count { it.exchangeIDRaw == exchange.rawValue }

    private fun profit(trade: TradeEntity, exit: BigDecimal): BigDecimal = TradePerformance.profit(
        direction = trade.tradeDirection,
        entry = trade.entryPrice,
        exit = exit,
        lots = trade.lots,
        minStep = trade.minStep,
        stepPrice = trade.stepPrice,
        commissionRoundTripPerLot = trade.commissionRoundTripPerLot,
    )

    /** The result a given exit price would produce, or null while the text doesn't parse. */
    fun previewProfit(trade: TradeEntity, exitPriceText: String): BigDecimal? {
        val exit = parseDecimal(exitPriceText) ?: return null
        return try {
            profit(trade, exit)
        } catch (_: com.mesterra.tradersuite.core.CalculationError) {
            null
        }
    }

    /** Close a trade at the exit price. False, with a message, when it can't be computed. */
    suspend fun close(trade: TradeEntity, exitPriceText: String, now: Instant = Instant.now()): Boolean {
        val exit = parseDecimal(exitPriceText)
        if (exit == null) {
            errorMessage = UiText(R.string.error_enter_exit_price)
            return false
        }
        val profit = try {
            profit(trade, exit)
        } catch (_: com.mesterra.tradersuite.core.CalculationError) {
            errorMessage = UiText(R.string.error_close_trade)
            return false
        }
        store.close(trade, exit, profit, now)
        errorMessage = null
        reload()
        return true
    }

    suspend fun delete(trade: TradeEntity) {
        store.delete(trade)
        reload()
    }

    /** The cumulative P&L curve over closed trades within a period, oldest close first. */
    fun equityCurve(exchange: ExchangeID, period: JournalPeriod = JournalPeriod.ALL, now: Instant = Instant.now()): List<EquityPoint> {
        var running = BigDecimal.ZERO
        return closedTrades(exchange, period, now)
            .sortedBy { it.closedAt ?: it.openedAt }
            .mapIndexed { index, trade ->
                val profit = trade.profit ?: BigDecimal.ZERO
                running += profit
                EquityPoint(index + 1, trade.closedAt ?: trade.openedAt, profit, running)
            }
    }

    /** Statistics over closed trades within a period; null when there are none. */
    fun stats(exchange: ExchangeID, period: JournalPeriod = JournalPeriod.ALL, now: Instant = Instant.now()): JournalStats? {
        val closed = closedTrades(exchange, period, now)
        if (closed.isEmpty()) return null
        val profits = closed.map { it.profit ?: BigDecimal.ZERO }
        val rs = closed.mapNotNull { TradePerformance.rMultiple(it.profit ?: BigDecimal.ZERO, it.plannedRisk) }
        return JournalStats(
            closedCount = closed.size,
            winCount = profits.count { it.signum() > 0 },
            totalProfit = profits.fold(BigDecimal.ZERO, BigDecimal::add),
            averageR = if (rs.isEmpty()) null else rs.fold(BigDecimal.ZERO, BigDecimal::add) over rs.size.toDecimal(),
        )
    }
}

/**
 * What the lot and averaging calculators share: the contract spec, the exchange's futures deposits
 * with the selected one, the draft, and the journal check for the current plan.
 */
class CalcSession(val detail: InstrumentDetail, private val env: AppEnvironment) {
    var spec by mutableStateOf<ContractSpec?>(null)
        private set
    var isLoadingSpec by mutableStateOf(false)
        private set
    var specError by mutableStateOf<UiText?>(null)
        private set
    var deposits by mutableStateOf(emptyList<DepositEntity>())
        private set
    private var selectedDepositID by mutableStateOf<UUID?>(null)
    var savedToJournal by mutableStateOf(false)
        private set
    var journalError by mutableStateOf<UiText?>(null)

    /** The selected deposit, falling back to the first one (the selected may have been deleted). */
    val selectedDeposit: DepositEntity?
        get() = deposits.firstOrNull { it.id == selectedDepositID } ?: deposits.firstOrNull()

    val currency: String get() = selectedDeposit?.currencyCode ?: detail.exchange.currencyCode

    suspend fun loadSpec() {
        isLoadingSpec = true
        specError = null
        try {
            spec = env.specProvider.spec(detail.symbol, detail.exchange)
        } catch (_: SpecProvider.ProviderError) {
            specError = UiText(R.string.error_load_contract_spec)
        } finally {
            isLoadingSpec = false
        }
    }

    suspend fun reloadDeposits() {
        deposits = env.futuresDeposits(detail.exchange)
        if (selectedDepositID == null) selectedDepositID = env.selectedDepositID(detail.exchange)
        selectedDeposit?.let { env.setSelectedDepositID(detail.exchange, it.id) }
    }

    fun selectDeposit(id: UUID) {
        selectedDepositID = id
        env.setSelectedDepositID(detail.exchange, id)
    }

    suspend fun loadDraftJson(kind: CalcKind): String? =
        env.calcDrafts.draft(detail.exchange.rawValue, detail.symbol, kind.rawValue)?.payload

    /** Persist on EVERY edit: a disappear-only save would lose inputs when the app is killed. */
    suspend fun saveDraftJson(kind: CalcKind, json: String?) {
        if (json == null) {
            env.calcDrafts.delete(detail.exchange.rawValue, detail.symbol, kind.rawValue)
        } else {
            env.calcDrafts.save(detail.exchange.rawValue, detail.symbol, kind.rawValue, json)
        }
    }

    private suspend fun journaledTrade(direction: TradeDirection, entry: BigDecimal?, stop: BigDecimal?): TradeEntity? {
        if (entry == null || stop == null) return null
        return env.trades.openTrade(detail.exchange.rawValue, detail.symbol, direction.journalRawValue, entry, stop)
    }

    suspend fun refreshSavedToJournal(direction: TradeDirection, entry: BigDecimal?, stop: BigDecimal?) {
        savedToJournal = journaledTrade(direction, entry, stop) != null
    }

    /** Save the plan as an open trade, unless the same plan is already open. */
    suspend fun saveTrade(
        direction: TradeDirection,
        entry: BigDecimal,
        stop: BigDecimal,
        lots: Int,
        riskWholePercent: BigDecimal,
        plannedRisk: BigDecimal,
    ) {
        val spec = spec ?: return
        val deposit = selectedDeposit ?: return
        if (journaledTrade(direction, entry, stop) == null) {
            env.trades.add(
                exchangeIDRaw = detail.exchange.rawValue,
                family = detail.family,
                symbol = detail.symbol,
                depositID = deposit.id,
                currencyCode = currency,
                directionRaw = direction.journalRawValue,
                entryPrice = entry,
                stopPrice = stop,
                lots = lots,
                riskPercent = riskWholePercent over BigDecimal(100),
                plannedRisk = plannedRisk,
                minStep = spec.minStep,
                stepPrice = spec.stepPrice,
                commissionRoundTripPerLot = CommissionModel(spec, BigDecimal.ZERO).roundTripPerLot,
            )
        }
        savedToJournal = true
    }

    /** Remove the open trade matching the inputs; the next save re-creates it. */
    suspend fun deleteTrade(direction: TradeDirection, entry: BigDecimal?, stop: BigDecimal?) {
        journaledTrade(direction, entry, stop)?.let { env.trades.delete(it) }
        refreshSavedToJournal(direction, entry, stop)
    }
}

/** The lot-sizing screen: its inputs, the shared session, and draft restore. */
class LotCalcViewModel(detail: InstrumentDetail, env: AppEnvironment) : ViewModel() {
    val inputs = LotCalcInputs()
    val session = CalcSession(detail, env)
    private var draftLoaded = false

    val outcome: CalcOutcome<LotCalcResult> get() = inputs.outcome(session.selectedDeposit?.balance, session.spec)
    val result: LotCalcResult? get() = (outcome as? CalcOutcome.Value)?.value

    suspend fun load() {
        if (!draftLoaded) {
            session.loadDraftJson(CalcKind.LOT)?.let { json ->
                try {
                    inputs.apply(DraftJson.decodeFromString<LotCalcDraft>(json))
                } catch (_: SerializationException) {
                    // An unreadable draft is just no draft.
                }
            }
            draftLoaded = true
        }
        session.reloadDeposits()
        onInputsChanged()
        session.loadSpec()
    }

    /** Persist the draft and recheck the journal; the screen calls it on every edit. */
    suspend fun onInputsChanged() {
        if (!draftLoaded) return // the blank initial state must not overwrite the saved draft
        val draft = inputs.draft
        session.saveDraftJson(CalcKind.LOT, if (draft.isEmpty) null else DraftJson.encodeToString(draft))
        session.refreshSavedToJournal(inputs.direction, parseDecimal(inputs.entryText), parseDecimal(inputs.stopText))
    }

    suspend fun saveTrade() {
        val result = result ?: return
        session.saveTrade(
            direction = inputs.direction,
            entry = parseDecimal(inputs.entryText) ?: return,
            stop = parseDecimal(inputs.stopText) ?: return,
            lots = result.lots,
            riskWholePercent = inputs.riskWholePercent ?: return,
            plannedRisk = result.lossAtStop,
        )
    }

    suspend fun deleteTrade() =
        session.deleteTrade(inputs.direction, parseDecimal(inputs.entryText), parseDecimal(inputs.stopText))
}

/** The averaging screen: its inputs, the shared session, and draft restore. */
class AveragingViewModel(detail: InstrumentDetail, env: AppEnvironment) : ViewModel() {
    val inputs = AveragingCalcInputs()
    val session = CalcSession(detail, env)
    private var draftLoaded = false

    val outcome: CalcOutcome<AveragingDisplay> get() = inputs.outcome(session.selectedDeposit?.balance, session.spec)
    val result: AveragingDisplay? get() = (outcome as? CalcOutcome.Value)?.value

    suspend fun load() {
        if (!draftLoaded) {
            session.loadDraftJson(CalcKind.AVERAGING)?.let { json ->
                try {
                    inputs.apply(DraftJson.decodeFromString<AveragingCalcDraft>(json))
                } catch (_: SerializationException) {
                    // An unreadable draft is just no draft.
                }
            }
            draftLoaded = true
        }
        session.reloadDeposits()
        session.loadSpec()
        onInputsChanged()
    }

    suspend fun onInputsChanged() {
        if (!draftLoaded) return
        val draft = inputs.draft
        session.saveDraftJson(CalcKind.AVERAGING, if (draft.isEmpty) null else DraftJson.encodeToString(draft))
        // The journaled plan's entry is the weighted average, which needs a result.
        session.refreshSavedToJournal(inputs.direction, result?.averagePrice, parseDecimal(inputs.stopText))
    }

    /** Save the averaged position as one open trade. */
    suspend fun saveTrade() {
        val result = result ?: return
        session.saveTrade(
            direction = inputs.direction,
            entry = result.averagePrice,
            stop = parseDecimal(inputs.stopText) ?: return,
            lots = result.totalLots,
            riskWholePercent = inputs.riskWholePercent ?: return,
            plannedRisk = result.lossAtStop,
        )
    }
}
