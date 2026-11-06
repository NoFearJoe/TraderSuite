package com.mesterra.tradersuite.features

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import com.mesterra.tradersuite.core.bonds.BondCashFlow
import com.mesterra.tradersuite.core.bonds.BondHolding
import com.mesterra.tradersuite.core.bonds.BondLadder
import com.mesterra.tradersuite.core.bonds.LadderPayment
import com.mesterra.tradersuite.core.over
import com.mesterra.tradersuite.core.toDecimal
import com.mesterra.tradersuite.exchange.BondSummary
import com.mesterra.tradersuite.exchange.ExchangeError
import com.mesterra.tradersuite.exchange.ExchangeID
import com.mesterra.tradersuite.exchange.ExchangeRegistry
import com.mesterra.tradersuite.persistence.BondEntity
import com.mesterra.tradersuite.persistence.BondLadderEntity
import com.mesterra.tradersuite.persistence.BondPortfolioEntity
import com.mesterra.tradersuite.persistence.BondPositionEntity
import com.mesterra.tradersuite.persistence.BondStore
import com.mesterra.tradersuite.persistence.BondStrategyEntity
import com.mesterra.tradersuite.persistence.BondStrategyStore
import com.mesterra.tradersuite.persistence.LadderStore
import com.mesterra.tradersuite.persistence.PortfolioStore
import com.mesterra.tradersuite.persistence.cashFlows
import java.math.BigDecimal
import java.text.Collator
import java.time.DayOfWeek
import java.time.Duration
import java.time.Instant
import java.time.YearMonth
import java.time.ZoneId
import java.time.format.TextStyle
import java.util.Locale
import java.util.UUID

private val MOSCOW: ZoneId = ZoneId.of("Europe/Moscow")

/** Drives the portfolio list of one exchange. */
class PortfolioListViewModel(
    private val store: PortfolioStore,
    val exchange: ExchangeID = ExchangeID.MOEX,
    private val ladderStore: LadderStore? = null,
    private val strategyStore: BondStrategyStore? = null,
) : ViewModel() {
    /** One row of the list: the portfolio plus what its subtitle shows. */
    data class Row(
        val portfolio: BondPortfolioEntity,
        val positionCount: Int,
        val totalCost: BigDecimal,
        /** The managing strategy's name; null for manual portfolios. */
        val strategyName: String?,
    )

    var rows by mutableStateOf(emptyList<Row>())
        private set
    var errorMessage by mutableStateOf<UiText?>(null)

    val portfolios: List<BondPortfolioEntity> get() = rows.map { it.portfolio }

    suspend fun reload() {
        rows = store.portfolios(exchange.rawValue).map { portfolio ->
            val positions = store.positions(portfolio.id)
            Row(
                portfolio = portfolio,
                positionCount = positions.size,
                totalCost = positions.fold(BigDecimal.ZERO) { sum, p -> sum + p.quantity.toDecimal() * p.purchasePricePerBond },
                strategyName = strategyName(portfolio),
            )
        }
    }

    private suspend fun strategyName(portfolio: BondPortfolioEntity): String? {
        if (!portfolio.isStrategyManaged) return null
        return ladderStore?.ladder(portfolio.id)?.name ?: strategyStore?.strategies(portfolio.id)?.firstOrNull()?.name
    }

    /** A blank name falls back to [defaultName]. */
    suspend fun create(
        name: String,
        defaultName: String,
        isStrategyManaged: Boolean = false,
        now: Instant = Instant.now(),
    ): BondPortfolioEntity {
        val portfolio = store.createPortfolio(name.trim().ifEmpty { defaultName }, exchange.rawValue, isStrategyManaged, now)
        reload()
        return portfolio
    }

    suspend fun delete(portfolio: BondPortfolioEntity) {
        store.deletePortfolio(portfolio)
        reload()
    }

    /** Copy with the positions under a chosen name; blank falls back to [suggestedName]. */
    suspend fun duplicate(
        portfolio: BondPortfolioEntity,
        name: String,
        suggestedName: String,
        now: Instant = Instant.now(),
    ): BondPortfolioEntity {
        val copy = store.duplicatePortfolio(portfolio, name.trim().ifEmpty { suggestedName }, now)
        reload()
        return copy
    }
}

/**
 * Drives one portfolio: its positions and their combined payment calendar, built from the bonds'
 * cached coupon schedules through `BondLadder`.
 */
class BondPortfolioViewModel(
    private val portfolioID: UUID,
    private val store: PortfolioStore,
    private val bondStore: BondStore,
    private val ladderStore: LadderStore,
    private val strategyStore: BondStrategyStore,
    private val registry: ExchangeRegistry,
) : ViewModel() {
    var portfolio by mutableStateOf<BondPortfolioEntity?>(null)
        private set

    /** A strategy-created portfolio changes only through its strategy. */
    val isManaged: Boolean get() = portfolio?.isStrategyManaged == true
    val exchange: ExchangeID get() = portfolio?.exchangeIDRaw?.let(ExchangeID::fromRawValue) ?: ExchangeID.MOEX

    var ladder by mutableStateOf<BondLadderEntity?>(null)
        private set
    var strategies by mutableStateOf(emptyList<BondStrategyEntity>())
        private set
    var positions by mutableStateOf(emptyList<BondPositionEntity>())
        private set

    /** Reference rows by symbol: icon, category, schedule. */
    var cachedBonds by mutableStateOf(emptyMap<String, BondEntity>())
        private set

    /** Portfolios on this exchange: the free-tier cap counts these. */
    var portfolioCount by mutableStateOf(0)
        private set
    val quantityTexts = mutableStateMapOf<String, String>()
    val priceTexts = mutableStateMapOf<String, String>()
    var isLoading by mutableStateOf(false)
        private set
    var errorMessage by mutableStateOf<UiText?>(null)

    /** Reload everything. Positions cleared to zero leave now, and cache rows nobody references. */
    suspend fun reload() {
        val current = store.portfolio(portfolioID) ?: return
        portfolio = current
        val raw = current.exchangeIDRaw
        ladder = ladderStore.ladder(portfolioID)
        strategies = strategyStore.strategies(portfolioID)
        portfolioCount = store.portfolios(raw).size
        store.positions(portfolioID).filter { it.quantity == 0 }.forEach { store.deletePosition(it) }
        val latest = store.positions(portfolioID)
        // Keep rows referenced by positions AND by any strategy draft: drafts hold bonds before
        // they are applied.
        val keep = store.positionSymbols(raw).toMutableSet()
        ladderStore.all(raw).forEach { keep += it.rungSymbols }
        strategyStore.all(raw).forEach { keep += it.bucketSymbols }
        bondStore.purgeOrphans(raw, keep)
        refreshCachedBonds()
        for (position in latest) {
            quantityTexts[position.symbol] = if (position.quantity > 0) position.quantity.toString() else ""
            priceTexts[position.symbol] =
                if (position.purchasePricePerBond.signum() > 0) position.purchasePricePerBond.plainText() else ""
        }
        // Last: whoever observes positions must find their bonds and texts already in place.
        positions = latest
    }

    private suspend fun refreshCachedBonds() {
        val raw = portfolio?.exchangeIDRaw ?: return
        cachedBonds = bondStore.bonds(raw).associateBy { it.symbol }
    }

    /** Rename; blank input is ignored. */
    suspend fun rename(name: String) {
        val current = portfolio ?: return
        val trimmed = name.trim()
        if (trimmed.isNotEmpty()) portfolio = store.rename(current, trimmed)
    }

    /** Copy under a chosen name (blank falls back to [suggestedName]); returns the final name. */
    suspend fun duplicate(name: String, suggestedName: String, now: Instant = Instant.now()): String? {
        val current = portfolio ?: return null
        val finalName = name.trim().ifEmpty { suggestedName }
        store.duplicatePortfolio(current, finalName, now)
        portfolioCount += 1
        return finalName
    }

    /** Delete with its positions and strategy drafts. The host pops the screen. */
    suspend fun deletePortfolio(): Boolean {
        store.deletePortfolio(portfolio ?: return false)
        return true
    }

    suspend fun setQuantityText(text: String, symbol: String) {
        quantityTexts[symbol] = text
        val position = positions.firstOrNull { it.symbol == symbol } ?: return
        val updated = store.setQuantity(position, parseDecimal(text)?.toInt()?.coerceAtLeast(0) ?: 0)
        positions = positions.map { if (it.id == updated.id) updated else it }
    }

    suspend fun setPriceText(text: String, symbol: String) {
        priceTexts[symbol] = text
        val position = positions.firstOrNull { it.symbol == symbol } ?: return
        val updated = store.setPrice(position, parseDecimal(text)?.max(BigDecimal.ZERO) ?: BigDecimal.ZERO)
        positions = positions.map { if (it.id == updated.id) updated else it }
    }

    /** quantity × purchase price; 0 while the price is not entered. */
    fun positionCost(position: BondPositionEntity): BigDecimal = position.quantity.toDecimal() * position.purchasePricePerBond

    fun totalCost(): BigDecimal = positions.fold(BigDecimal.ZERO) { sum, p -> sum + positionCost(p) }

    fun isHeld(symbol: String): Boolean = positions.any { it.symbol == symbol }

    /** Add from search. The cache row is created holding-only when unknown (NOT a favorite). */
    suspend fun addPosition(summary: BondSummary, quantity: Int, price: BigDecimal? = null, now: Instant = Instant.now()): Boolean {
        if (quantity <= 0) return false
        val raw = exchange.rawValue
        if (bondStore.bond(summary.symbol, raw) == null) bondStore.addSummary(summary, exchange, isFavorite = false, now = now)
        store.upsertPosition(portfolioID, raw, summary.symbol, summary.displayName, quantity, price, now)
        errorMessage = null
        reload()
        return true
    }

    suspend fun removePosition(position: BondPositionEntity) {
        store.deletePosition(position)
        reload()
    }

    suspend fun removePosition(symbol: String) {
        positions.firstOrNull { it.symbol == symbol }?.let { removePosition(it) }
    }

    var searchResults by mutableStateOf(emptyList<BondSummary>())
        private set
    var isSearchingList by mutableStateOf(false)
        private set
    private var marketList: BondMarketList? = null

    /** Filter the exchange's bonds by a free-text query. An empty query clears the results. */
    suspend fun search(rawQuery: String) {
        val query = rawQuery.trim().lowercase()
        if (query.isEmpty()) {
            searchResults = emptyList()
            return
        }
        val list = (marketList ?: BondMarketList(registry, exchange).also { marketList = it })
            .load({ isSearchingList = it }, { errorMessage = it })
        val collator = Collator.getInstance()
        searchResults = list.filter { it.matches(query) }.sortedWith { a, b -> collator.compare(a.displayName, b.displayName) }
    }

    /**
     * A schedule needs (re)fetching when never cached, or when the cache ran DRY: every cached
     * payment is in the past. That happens to living bonds whose coupons are set in batches (offer
     * resets, floaters): the schedule ends at the reset date and, once it passes, the summary shows
     * 0 while the bond still pays. A dry cache refetches at most once a day, so matured bonds don't
     * refetch on every open.
     */
    private fun needsScheduleFetch(position: BondPositionEntity, now: Instant): Boolean {
        val bond = cachedBonds[position.symbol] ?: return true
        val flows = bond.cashFlows()
        if (flows.isEmpty()) return true
        if (flows.any { it.date > now }) return false
        val fetchedAt = bond.flowsUpdatedAt ?: return true
        return Duration.between(fetchedAt, now) > Duration.ofDays(1)
    }

    /** The calendar needs every position's schedule; fetch the missing ones. */
    suspend fun loadMissingSchedules(now: Instant = Instant.now()) {
        val missing = positions.filter { needsScheduleFetch(it, now) }
        if (missing.isEmpty()) return
        val provider = registry.bondProvider(exchange)
        if (provider == null) {
            errorMessage = UiText(R.string.error_bonds_unavailable)
            return
        }
        isLoading = true
        try {
            for (position in missing) {
                val bond = cachedBonds[position.symbol] ?: continue
                try {
                    val schedule = provider.fetchBondSchedule(position.symbol)
                    bondStore.saveCashFlows(bond, schedule.flows, schedule.hasUndeterminedCoupons, now)
                } catch (_: ExchangeError) {
                    // One bond without a schedule shouldn't block the others.
                    errorMessage = UiText(R.string.error_load_schedule)
                }
            }
            refreshCachedBonds()
        } finally {
            isLoading = false
        }
    }

    /** Positions with a quantity and a cached schedule. */
    private val holdings: List<BondHolding>
        get() = positions.mapNotNull { position ->
            val flows = cachedBonds[position.symbol]?.cashFlows().orEmpty()
            if (position.quantity <= 0 || flows.isEmpty()) null else BondHolding(position.displayName, position.quantity, flows)
        }

    /** One month of the payment calendar. */
    data class PortfolioMonth(val month: YearMonth, val payments: List<LadderPayment>) {
        val total: BigDecimal get() = payments.fold(BigDecimal.ZERO) { sum, p -> sum + p.amount }
        val isEstimated: Boolean get() = payments.any { it.isEstimated }
    }

    /** Merged calendar; weekend payouts shift to the next business day, how exchanges actually pay. */
    private fun payments(now: Instant): List<LadderPayment> = BondLadder.calendar(holdings, now, MOSCOW)

    /** Upcoming payments by date (`core`) and then by month for display. */
    fun monthSections(now: Instant = Instant.now()): List<PortfolioMonth> =
        payments(now)
            .groupBy { YearMonth.from(it.date.atZone(MOSCOW)) }
            .map { (month, payments) -> PortfolioMonth(month, payments) }
            .sortedBy { it.month }

    /** Everything the portfolio pays out over the whole horizon. */
    fun totalIncome(now: Instant = Instant.now()): BigDecimal =
        payments(now).fold(BigDecimal.ZERO) { sum, p -> sum + p.amount }

    fun totalIncomeIsEstimated(now: Instant = Instant.now()): Boolean = payments(now).any { it.isEstimated }

    fun nextPayment(now: Instant = Instant.now()): LadderPayment? = payments(now).firstOrNull()

    /**
     * Rough annual yield in percent: coupons of the next 365 days over the cost basis (purchase
     * price, else face). Positions without a schedule or a basis are skipped from BOTH sides. An
     * estimate by construction: the UI shows it with "≈".
     */
    fun approximateAnnualYieldPercent(now: Instant = Instant.now()): BigDecimal? {
        val horizon = now + Duration.ofDays(365)
        var income = BigDecimal.ZERO
        var cost = BigDecimal.ZERO
        for (position in positions.filter { it.quantity > 0 }) {
            val bond = cachedBonds[position.symbol] ?: continue
            val flows = bond.cashFlows()
            if (flows.isEmpty()) continue
            val basis = position.purchasePricePerBond.takeIf { it.signum() > 0 } ?: bond.faceValue
            if (basis.signum() <= 0) continue
            val quantity = position.quantity.toDecimal()
            flows.filter { it.kind == BondCashFlow.Kind.COUPON && it.date > now && it.date <= horizon }
                .forEach { income += it.amount * quantity }
            cost += basis * quantity
        }
        if (cost.signum() <= 0 || income.signum() <= 0) return null
        return (income * BigDecimal(100)) over cost
    }
}

/** A month as a weekday-aligned grid. Pure, so the alignment is tested. */
object MonthGrid {
    /** Leading nulls pad the first week so day 1 lands on its weekday column. */
    fun monthCells(month: YearMonth, firstDayOfWeek: DayOfWeek): List<Int?> {
        val leading = (month.atDay(1).dayOfWeek.value - firstDayOfWeek.value + 7) % 7
        return List(leading) { null } + (1..month.lengthOfMonth())
    }

    /** Weekday symbols starting from [firstDayOfWeek]. */
    fun weekdaySymbols(firstDayOfWeek: DayOfWeek, locale: Locale = Locale.getDefault()): List<String> =
        (0L until 7L).map { firstDayOfWeek.plus(it).getDisplayName(TextStyle.NARROW_STANDALONE, locale) }
}
