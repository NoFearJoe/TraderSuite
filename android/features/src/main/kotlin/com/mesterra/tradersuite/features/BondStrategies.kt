package com.mesterra.tradersuite.features

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import com.mesterra.tradersuite.core.CalculationError
import com.mesterra.tradersuite.core.bonds.BondIncome
import com.mesterra.tradersuite.core.bonds.BondLadder
import com.mesterra.tradersuite.core.over
import com.mesterra.tradersuite.core.toDecimal
import com.mesterra.tradersuite.exchange.BondSummary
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
import java.math.BigDecimal
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import java.util.UUID
import kotlinx.serialization.SerializationException
import kotlinx.serialization.Serializable

private val HUNDRED = BigDecimal(100)

/** One bond placed on a ladder rung or in a strategy bucket. */
@Serializable
data class RungBond(
    val symbol: String,
    val displayName: String,
    @Serializable(InstantAsMillis::class) val maturityDate: Instant? = null,
    /** Dirty price per bond as the user's text. */
    val priceString: String,
    /**
     * The market price failed to load and [priceString] holds the FACE VALUE: the editors mark such
     * rows. Cleared once the user types a price.
     */
    val isPriceFallback: Boolean? = null,
) {
    val price: BigDecimal? get() = parseDecimal(priceString)
}

/**
 * The current market price a strategy pre-fills (percent of face to money, plus the published НКД:
 * what a buyer actually pays); null when the price didn't load or the bond hasn't traded.
 */
val BondSummary.strategyMarketPrice: BigDecimal?
    get() {
        val percent = lastPricePercent?.takeIf { it.signum() > 0 } ?: return null
        return ((faceValue * percent) over HUNDRED) + (accruedInterest ?: BigDecimal.ZERO)
    }

/** A picked bond's seat: the market price, else the face value and the fallback mark. */
internal fun BondSummary.toRungBond(): RungBond {
    val market = strategyMarketPrice
    return RungBond(symbol, displayName, maturityDate, (market ?: faceValue).plainText(), if (market == null) true else null)
}

private fun decodeRungs(json: String): List<List<RungBond>> = try {
    if (json.isEmpty()) emptyList() else DraftJson.decodeFromString(json)
} catch (_: SerializationException) {
    emptyList()
}

/** Decoded rung payload, padded/trimmed to the grid size. */
fun BondLadderEntity.decodedRungs(): List<List<RungBond>> {
    val decoded = decodeRungs(rungsJSON)
    return List(rungCount) { decoded.getOrElse(it) { emptyList() } }
}

/** Every symbol on a rung: these cache rows must survive purges even before the plan is applied. */
val BondLadderEntity.rungSymbols: Set<String>
    get() = decodedRungs().flatten().mapTo(HashSet()) { it.symbol }

/** Rung-grid date math shared by creation and the editor, in Moscow time like ISS maturity dates. */
object LadderGrid {
    val zone: ZoneId = ZoneId.of("Europe/Moscow")

    /** Rung target dates: start + step·(i+1) months. */
    fun targetDates(start: Instant, stepMonths: Int, rungCount: Int): List<Instant> {
        val from = start.atZone(zone)
        return (1..maxOf(1, rungCount)).map { from.plusMonths((stepMonths * it).toLong()).toInstant() }
    }

    /** The rung closest to [date], if within [tolerance]: seeds a ladder from positions. */
    fun nearestRung(date: Instant, targets: List<Instant>, tolerance: Duration): Int? {
        val best = targets.indices.minByOrNull { Duration.between(targets[it], date).abs() } ?: return null
        return best.takeIf { Duration.between(targets[it], date).abs() <= tolerance }
    }
}

/** The ladder strategy: a plan derived from the portfolio's positions. */
object LadderStrategy {
    /**
     * Each position lands on the rung nearest its maturity (within half a step); positions maturing
     * outside the grid stay unassigned. Prices seed from the purchase price, else the face value.
     */
    suspend fun seededRungs(
        positions: List<BondPositionEntity>,
        bondStore: BondStore,
        exchange: ExchangeID,
        start: Instant,
        stepMonths: Int,
        rungCount: Int,
    ): List<List<RungBond>> {
        val rungs = List(rungCount) { mutableListOf<RungBond>() }
        val targets = LadderGrid.targetDates(start, stepMonths, rungCount)
        val tolerance = Duration.ofDays(stepMonths * 30L).dividedBy(2)
        val seen = HashSet<String>()
        for (position in positions.filter { it.quantity > 0 }) {
            if (!seen.add(position.symbol)) continue
            val bond = bondStore.bond(position.symbol, exchange.rawValue) ?: continue
            val maturity = bond.maturityDate ?: continue
            val rung = LadderGrid.nearestRung(maturity, targets, tolerance) ?: continue
            rungs[rung] += RungBond(position.symbol, position.displayName, maturity, seedPrice(position, bond).plainText())
        }
        return rungs
    }

    /** Create THE ladder of a portfolio (one per portfolio), seeded from its positions. */
    suspend fun createLadder(
        portfolio: BondPortfolioEntity,
        termYears: Int,
        stepMonths: Int,
        name: String,
        ladderStore: LadderStore,
        portfolioStore: PortfolioStore,
        bondStore: BondStore,
        now: Instant = Instant.now(),
    ): BondLadderEntity {
        val exchange = ExchangeID.fromRawValue(portfolio.exchangeIDRaw) ?: ExchangeID.MOEX
        val rungCount = maxOf(1, termYears * 12 / maxOf(1, stepMonths))
        val rungs = seededRungs(portfolioStore.positions(portfolio.id), bondStore, exchange, now, stepMonths, rungCount)
        return ladderStore.create(
            exchangeIDRaw = portfolio.exchangeIDRaw,
            portfolioID = portfolio.id,
            name = name,
            startDate = now,
            stepMonths = stepMonths,
            rungCount = rungCount,
            rungsJSON = DraftJson.encodeToString(rungs),
            now = now,
        )
    }
}

private fun seedPrice(position: BondPositionEntity, bond: BondEntity): BigDecimal =
    position.purchasePricePerBond.takeIf { it.signum() > 0 } ?: bond.faceValue

/** What both strategy editors do to the portfolio. */
internal class StrategyPortfolio(
    private val portfolioStore: PortfolioStore,
    private val bondStore: BondStore,
    private val exchange: ExchangeID,
) {
    /** The cache row makes the schedule fetchable once applied (holding-only: NOT a favorite). */
    suspend fun ensureCacheRow(summary: BondSummary): BondEntity =
        bondStore.bond(summary.symbol, exchange.rawValue) ?: bondStore.addSummary(summary, exchange, isFavorite = false)

    /**
     * Replace the positions with the allocation: every seated bond gets its quantity and price, a
     * zero quantity clears its position. Positions absent from the plan go unless [keepingUnassigned]:
     * the user chooses in the confirmation.
     */
    suspend fun apply(
        portfolioID: UUID,
        entries: List<Pair<RungBond, Int>>,
        keepingUnassigned: Boolean,
        now: Instant,
    ) {
        val seated = HashSet<String>()
        for ((bond, quantity) in entries) {
            seated += bond.symbol
            if (quantity > 0) {
                portfolioStore.upsertPosition(portfolioID, exchange.rawValue, bond.symbol, bond.displayName, quantity, bond.price, now)
            } else {
                portfolioStore.position(bond.symbol, portfolioID)?.let { portfolioStore.deletePosition(it) }
            }
        }
        if (!keepingUnassigned) {
            portfolioStore.positions(portfolioID).filter { it.symbol !in seated }.forEach { portfolioStore.deletePosition(it) }
        }
    }

    /** Without its strategy a managed portfolio has no way to change: it converts to manual. */
    suspend fun convertToManual(portfolioID: UUID) {
        portfolioStore.portfolio(portfolioID)?.takeIf { it.isStrategyManaged }?.let { portfolioStore.setStrategyManaged(it, false) }
    }
}

/**
 * Drives a portfolio's ladder: the budget, the rung grid with its bonds, the rung picker and the
 * allocation. The ladder is a DRAFT: editing never touches the portfolio until "apply". Every
 * mutation persists at once.
 */
class LadderEditorViewModel(
    private val portfolioID: UUID,
    private val store: LadderStore,
    private val portfolioStore: PortfolioStore,
    private val bondStore: BondStore,
    private val registry: ExchangeRegistry,
) : ViewModel() {
    var ladder by mutableStateOf<BondLadderEntity?>(null)
        private set
    val exchange: ExchangeID get() = ladder?.exchangeIDRaw?.let(ExchangeID::fromRawValue) ?: ExchangeID.MOEX
    var budgetText by mutableStateOf("")
        private set
    var rungs by mutableStateOf(emptyList<List<RungBond>>())
        private set
    private var positions by mutableStateOf(emptyList<BondPositionEntity>())
    var errorMessage by mutableStateOf<UiText?>(null)
    var isLoadingMarket by mutableStateOf(false)
        private set
    private var marketList: BondMarketList? = null
    private var loaded = false

    suspend fun load() {
        if (loaded) return
        val current = store.ladder(portfolioID) ?: return
        ladder = current
        budgetText = if (current.budget.signum() > 0) current.budget.plainText() else ""
        rungs = current.decodedRungs()
        positions = portfolioStore.positions(portfolioID)
        loaded = true
    }

    val targetDates: List<Instant>
        get() = ladder?.let { LadderGrid.targetDates(it.startDate, it.stepMonths, it.rungCount) }.orEmpty()

    fun bonds(rung: Int): List<RungBond> = rungs.getOrElse(rung) { emptyList() }

    /** Positions on no rung: the user must SEE what the plan leaves out. */
    val unassignedPositions: List<BondPositionEntity>
        get() {
            val seated = rungs.flatten().mapTo(HashSet()) { it.symbol }
            return positions.filter { it.quantity > 0 && it.symbol !in seated }
        }

    suspend fun setBudget(text: String) {
        budgetText = text
        ladder = ladder?.copy(budget = parseDecimal(text)?.max(BigDecimal.ZERO) ?: BigDecimal.ZERO)
        persist()
    }

    suspend fun addBond(summary: BondSummary, rung: Int) {
        if (rung !in rungs.indices || rungs[rung].any { it.symbol == summary.symbol }) return
        rungs = rungs.mapIndexed { index, bonds -> if (index == rung) bonds + summary.toRungBond() else bonds }
        StrategyPortfolio(portfolioStore, bondStore, exchange).ensureCacheRow(summary)
        persist()
    }

    suspend fun removeBond(bondIndex: Int, rung: Int) {
        if (bondIndex !in bonds(rung).indices) return
        rungs = rungs.mapIndexed { index, bonds -> if (index == rung) bonds.filterIndexed { i, _ -> i != bondIndex } else bonds }
        persist()
    }

    suspend fun setPrice(text: String, bondIndex: Int, rung: Int) {
        if (bondIndex !in bonds(rung).indices) return
        rungs = rungs.mapIndexed { index, bonds ->
            if (index != rung) {
                bonds
            } else {
                // The user typed their own price: the fallback warning is stale.
                bonds.mapIndexed { i, bond -> if (i == bondIndex) bond.copy(priceString = text, isPriceFallback = null) else bond }
            }
        }
        persist()
    }

    /** A seated bond still carries the face-value fallback: the rungs section warns. */
    val hasFallbackPrices: Boolean get() = rungs.flatten().any { it.isPriceFallback == true }

    /** Re-seed the rungs from the portfolio's CURRENT positions, discarding the draft's edits. */
    suspend fun resetToPortfolio() {
        val current = ladder ?: return
        positions = portfolioStore.positions(portfolioID)
        rungs = LadderStrategy.seededRungs(positions, bondStore, exchange, current.startDate, current.stepMonths, current.rungCount)
        persist()
    }

    /** Rungs with no bonds: their budget slice stays uninvested, which the apply must warn about. */
    val emptyRungCount: Int get() = rungs.count { it.isEmpty() }

    /** Replace the portfolio's positions with the allocation. False without a valid allocation. */
    suspend fun applyToPortfolio(keepingUnassigned: Boolean = false, now: Instant = Instant.now()): Boolean {
        val output = output ?: return false
        val entries = output.rungAllocations.flatMap { rung -> rung.entries.map { it.bond to it.quantity } }
        StrategyPortfolio(portfolioStore, bondStore, exchange).apply(portfolioID, entries, keepingUnassigned, now)
        positions = portfolioStore.positions(portfolioID)
        return true
    }

    /** Remove the strategy. The positions stay. */
    suspend fun deleteStrategy(): Boolean {
        store.delete(ladder ?: return false)
        StrategyPortfolio(portfolioStore, bondStore, exchange).convertToManual(portfolioID)
        return true
    }

    private suspend fun persist() {
        val updated = ladder?.copy(rungsJSON = DraftJson.encodeToString(rungs)) ?: return
        ladder = updated
        store.update(updated)
    }

    /** Candidates for a rung: maturity within ±1 week of its target, nearest first. */
    suspend fun candidates(rung: Int, query: String): List<BondSummary> {
        val list = (marketList ?: BondMarketList(registry, exchange).also { marketList = it })
            .load({ isLoadingMarket = it }, { errorMessage = it })
        val target = targetDates.getOrNull(rung) ?: return emptyList()
        return candidates(list, target, query)
    }

    /** One seated bond of the allocation. */
    data class Entry(val bond: RungBond, val quantity: Int, val cost: BigDecimal)

    data class RungAllocation(val index: Int, val targetDate: Instant, val entries: List<Entry>, val cost: BigDecimal)

    data class Output(
        val rungAllocations: List<RungAllocation>,
        /** budget / rungCount: every rung's slice, including empty rungs. */
        val perRungBudget: BigDecimal,
        val totalCost: BigDecimal,
        val remainder: BigDecimal,
    )

    /**
     * Null until the budget parses, a rung holds a bond, and every placed bond has a valid price. The
     * budget splits evenly across ALL rungs (an empty rung is an unfilled part of the plan, not a
     * bonus for the others); within a rung its slice splits across the rung's bonds.
     */
    val output: Output?
        get() {
            val current = ladder ?: return null
            val budget = parseDecimal(budgetText)?.takeIf { it.signum() > 0 } ?: return null
            if (rungs.all { it.isEmpty() }) return null
            val perRung = budget over current.rungCount.toDecimal()
            val targets = targetDates
            var total = BigDecimal.ZERO
            val allocations = rungs.mapIndexedNotNull { index, bonds ->
                if (bonds.isEmpty()) return@mapIndexedNotNull null
                val entries = allocate(perRung, bonds) ?: return null
                val cost = entries.fold(BigDecimal.ZERO) { sum, e -> sum + e.cost }
                total += cost
                RungAllocation(index, targets.getOrElse(index) { current.startDate }, entries, cost)
            }
            return Output(allocations, perRung, total, budget - total)
        }

    companion object {
        /** The strategy wants a bond maturing AT the rung. */
        val PICKER_WINDOW: Duration = Duration.ofDays(7)

        fun candidates(bonds: List<BondSummary>, target: Instant, query: String): List<BondSummary> {
            val trimmed = query.trim().lowercase()
            fun distance(bond: BondSummary) = Duration.between(target, bond.maturityDate ?: Instant.EPOCH).abs()
            return bonds
                .filter { it.maturityDate != null && distance(it) <= PICKER_WINDOW && (trimmed.isEmpty() || it.matches(trimmed)) }
                .sortedWith(compareBy<BondSummary> { distance(it) }.thenBy { it.displayName })
        }

        /** Split a budget evenly across bonds; null when a price is invalid. */
        internal fun allocate(budget: BigDecimal, bonds: List<RungBond>): List<Entry>? {
            val costs = bonds.map { bond -> bond.price?.takeIf { it.signum() > 0 } ?: return null }
            val quantities = try {
                BondLadder.evenAllocation(budget, costs)
            } catch (_: CalculationError) {
                return null
            }
            return bonds.indices.map { Entry(bonds[it], quantities[it], quantities[it].toDecimal() * costs[it]) }
        }
    }
}

/**
 * Bucket strategies for a bond portfolio (the ladder has its own entity and editor). Each kind
 * arranges bonds into BUCKETS with a budget share and a maturity filter.
 */
enum class BondStrategyKind(val rawValue: String) {
    /** ONE bucket around a target date (saving toward a goal). */
    BULLET("bullet"),

    /** A short bucket + a long bucket, the middle skipped. */
    BARBELL("barbell"),

    /** ONE unconstrained bucket picked so coupons land every month. */
    INCOME("income");

    companion object {
        fun of(raw: String): BondStrategyKind? = entries.firstOrNull { it.rawValue == raw }
    }
}

/** `BondStrategyEntity.payloadJSON`: the buckets plus kind-specific parameters. */
@Serializable
data class BondStrategyPayload(
    val buckets: List<List<RungBond>> = emptyList(),
    @Serializable(InstantAsMillis::class) val targetDate: Instant? = null,
    val windowMonths: Int? = null,
    val shortSharePercent: Int? = null,
    val shortMaxYears: Int? = null,
    val longMinYears: Int? = null,
)

fun BondStrategyEntity.decodedPayload(): BondStrategyPayload = try {
    if (payloadJSON.isEmpty()) BondStrategyPayload() else DraftJson.decodeFromString(payloadJSON)
} catch (_: SerializationException) {
    BondStrategyPayload()
}

/** Every symbol seated in a bucket: these cache rows must survive purges. */
val BondStrategyEntity.bucketSymbols: Set<String>
    get() = decodedPayload().buckets.flatten().mapTo(HashSet()) { it.symbol }

/** The maturity window a bucket accepts. A null bound = unbounded. */
data class BucketWindow(val from: Instant? = null, val to: Instant? = null) {
    fun contains(date: Instant?): Boolean {
        if (date == null) return false
        return (from == null || date >= from) && (to == null || date <= to)
    }
}

private fun ZonedDateTime.months(count: Int): Instant = plusMonths(count.toLong()).toInstant()

/** Defaults for missing parameters and the right bucket count. */
private fun normalized(payload: BondStrategyPayload, kind: BondStrategyKind, now: Instant): BondStrategyPayload {
    fun sized(count: Int) = List(count) { payload.buckets.getOrElse(it) { emptyList() } }
    return when (kind) {
        BondStrategyKind.BULLET -> payload.copy(
            targetDate = payload.targetDate ?: now.atZone(LadderGrid.zone).plusYears(3).toInstant(),
            windowMonths = payload.windowMonths ?: 6,
            buckets = sized(1),
        )
        BondStrategyKind.BARBELL -> payload.copy(
            shortSharePercent = payload.shortSharePercent ?: 50,
            shortMaxYears = payload.shortMaxYears ?: 3,
            longMinYears = payload.longMinYears ?: 10,
            buckets = sized(2),
        )
        BondStrategyKind.INCOME -> payload.copy(buckets = sized(1))
    }
}

private fun windows(payload: BondStrategyPayload, kind: BondStrategyKind, now: Instant): List<BucketWindow> {
    val reference = now.atZone(LadderGrid.zone)
    return when (kind) {
        BondStrategyKind.BULLET -> {
            val target = (payload.targetDate ?: now).atZone(LadderGrid.zone)
            val months = payload.windowMonths ?: 6
            listOf(BucketWindow(target.months(-months), target.months(months)))
        }
        BondStrategyKind.BARBELL -> listOf(
            BucketWindow(to = reference.plusYears((payload.shortMaxYears ?: 3).toLong()).toInstant()),
            BucketWindow(from = reference.plusYears((payload.longMinYears ?: 10).toLong()).toInstant()),
        )
        BondStrategyKind.INCOME -> listOf(BucketWindow())
    }
}

/** Seed buckets from positions: each lands in the first bucket whose window accepts it. */
private suspend fun seededBuckets(
    kind: BondStrategyKind,
    windows: List<BucketWindow>,
    positions: List<BondPositionEntity>,
    bondStore: BondStore,
    exchange: ExchangeID,
): List<List<RungBond>> {
    val buckets = List(windows.size) { mutableListOf<RungBond>() }
    val seen = HashSet<String>()
    for (position in positions.filter { it.quantity > 0 }) {
        if (!seen.add(position.symbol)) continue
        val bond = bondStore.bond(position.symbol, exchange.rawValue) ?: continue
        // The income strategy takes everything; the others filter.
        val bucket = windows.indexOfFirst { kind == BondStrategyKind.INCOME || it.contains(bond.maturityDate) }
        if (bucket < 0) continue
        buckets[bucket] += RungBond(position.symbol, position.displayName, bond.maturityDate, seedPrice(position, bond).plainText())
    }
    return buckets
}

/** Creates a portfolio's bucket strategy (one per kind), seeded from its positions. */
object BondBucketStrategyFactory {
    suspend fun create(
        kind: BondStrategyKind,
        portfolio: BondPortfolioEntity,
        name: String,
        strategyStore: BondStrategyStore,
        portfolioStore: PortfolioStore,
        bondStore: BondStore,
        now: Instant = Instant.now(),
    ): BondStrategyEntity {
        val exchange = ExchangeID.fromRawValue(portfolio.exchangeIDRaw) ?: ExchangeID.MOEX
        val payload = normalized(BondStrategyPayload(), kind, now)
        val seeded = payload.copy(
            buckets = seededBuckets(kind, windows(payload, kind, now), portfolioStore.positions(portfolio.id), bondStore, exchange),
        )
        return strategyStore.create(
            exchangeIDRaw = portfolio.exchangeIDRaw,
            portfolioID = portfolio.id,
            kindRaw = kind.rawValue,
            name = name,
            payloadJSON = DraftJson.encodeToString(seeded),
            now = now,
        )
    }
}

/**
 * Drives one bucket strategy of a portfolio: parameters, buckets, the picker's filter and the
 * allocation. Like the ladder it is a DRAFT until "apply", and every mutation persists at once.
 */
class BondStrategyEditorViewModel(
    private val portfolioID: UUID,
    private val kindRaw: String,
    private val store: BondStrategyStore,
    private val portfolioStore: PortfolioStore,
    private val bondStore: BondStore,
    private val registry: ExchangeRegistry,
    private val now: () -> Instant = Instant::now,
) : ViewModel() {
    var entity by mutableStateOf<BondStrategyEntity?>(null)
        private set
    val exchange: ExchangeID get() = entity?.exchangeIDRaw?.let(ExchangeID::fromRawValue) ?: ExchangeID.MOEX
    val kind: BondStrategyKind get() = BondStrategyKind.of(kindRaw) ?: BondStrategyKind.BULLET
    var budgetText by mutableStateOf("")
        private set
    var payload by mutableStateOf(BondStrategyPayload())
        private set
    private var positions by mutableStateOf(emptyList<BondPositionEntity>())

    /** Reference rows of the seated bonds: coupon months come from these, no schedules needed. */
    private var cachedBonds by mutableStateOf(emptyMap<String, BondEntity>())
    var errorMessage by mutableStateOf<UiText?>(null)
    var isLoadingMarket by mutableStateOf(false)
        private set
    private var marketList: BondMarketList? = null
    private var loaded = false

    suspend fun load() {
        if (loaded) return
        val current = store.strategy(portfolioID, kindRaw) ?: return
        entity = current
        budgetText = if (current.budget.signum() > 0) current.budget.plainText() else ""
        payload = normalized(current.decodedPayload(), kind, now())
        positions = portfolioStore.positions(portfolioID)
        cachedBonds = bondStore.bonds(current.exchangeIDRaw).associateBy { it.symbol }
        loaded = true
    }

    val bucketCount: Int get() = payload.buckets.size

    fun bonds(bucket: Int): List<RungBond> = payload.buckets.getOrElse(bucket) { emptyList() }

    /** Budget share of a bucket (fractions summing to 1). */
    fun share(bucket: Int): BigDecimal {
        if (kind != BondStrategyKind.BARBELL) return BigDecimal.ONE
        val short = (payload.shortSharePercent ?: 50).toDecimal() over HUNDRED
        return if (bucket == 0) short else BigDecimal.ONE - short
    }

    fun window(bucket: Int): BucketWindow = windows(payload, kind, now()).getOrElse(bucket) { BucketWindow() }

    suspend fun setBudget(text: String) {
        budgetText = text
        entity = entity?.copy(budget = parseDecimal(text)?.max(BigDecimal.ZERO) ?: BigDecimal.ZERO)
        persist()
    }

    suspend fun setTargetDate(date: Instant) = update { it.copy(targetDate = date) }

    suspend fun setWindowMonths(months: Int) = update { it.copy(windowMonths = months.coerceIn(1, 24)) }

    suspend fun setShortShare(percent: Int) = update { it.copy(shortSharePercent = percent.coerceIn(10, 90)) }

    suspend fun setShortMaxYears(years: Int) = update { it.copy(shortMaxYears = years.coerceIn(1, 10)) }

    suspend fun setLongMinYears(years: Int) = update {
        it.copy(longMinYears = maxOf(it.shortMaxYears ?: 3, minOf(30, years)))
    }

    private suspend fun update(change: (BondStrategyPayload) -> BondStrategyPayload) {
        payload = change(payload)
        persist()
    }

    private fun withBucket(bucket: Int, change: (List<RungBond>) -> List<RungBond>) {
        payload = payload.copy(buckets = payload.buckets.mapIndexed { index, bonds -> if (index == bucket) change(bonds) else bonds })
    }

    suspend fun addBond(summary: BondSummary, bucket: Int) {
        if (bucket !in payload.buckets.indices || bonds(bucket).any { it.symbol == summary.symbol }) return
        withBucket(bucket) { it + summary.toRungBond() }
        val row = StrategyPortfolio(portfolioStore, bondStore, exchange).ensureCacheRow(summary)
        cachedBonds = cachedBonds + (row.symbol to row)
        persist()
    }

    suspend fun removeBond(bondIndex: Int, bucket: Int) {
        if (bondIndex !in bonds(bucket).indices) return
        withBucket(bucket) { bonds -> bonds.filterIndexed { i, _ -> i != bondIndex } }
        persist()
    }

    suspend fun setPrice(text: String, bondIndex: Int, bucket: Int) {
        if (bondIndex !in bonds(bucket).indices) return
        withBucket(bucket) { bonds ->
            // The user typed their own price: the fallback warning is stale.
            bonds.mapIndexed { i, bond -> if (i == bondIndex) bond.copy(priceString = text, isPriceFallback = null) else bond }
        }
        persist()
    }

    fun hasFallbackPrices(bucket: Int): Boolean = bonds(bucket).any { it.isPriceFallback == true }

    /** Re-seed from the portfolio's CURRENT positions, discarding the draft's edits. Parameters stay. */
    suspend fun resetToPortfolio() {
        positions = portfolioStore.positions(portfolioID)
        payload = payload.copy(buckets = seededBuckets(kind, windows(payload, kind, now()), positions, bondStore, exchange))
        persist()
    }

    /** Positions seated in no bucket: the user must SEE what the plan leaves out. */
    val unassignedPositions: List<BondPositionEntity>
        get() {
            val seated = payload.buckets.flatten().mapTo(HashSet()) { it.symbol }
            return positions.filter { it.quantity > 0 && it.symbol !in seated }
        }

    val emptyBucketCount: Int get() = payload.buckets.count { it.isEmpty() }

    private fun candidate(symbol: String, next: Instant?, period: Int?): BondIncome.Candidate? {
        if (next == null || period == null || period <= 0) return null
        return BondIncome.Candidate(symbol, BondIncome.couponMonths(next, period, LadderGrid.zone))
    }

    /** Months (1...12) the seated bonds pay coupons in: the income strategy's core readout. */
    val coveredMonths: Set<Int>
        get() = BondIncome.coverage(
            payload.buckets.flatten().mapNotNull { bond ->
                cachedBonds[bond.symbol]?.let { candidate(bond.symbol, it.nextCouponDate, it.couponPeriodDays) }
            },
        )

    /** Greedily add market bonds until every month is covered. False when no market list. */
    suspend fun autoFillIncome(): Boolean {
        if (kind != BondStrategyKind.INCOME) return false
        val list = market()
        if (list.isEmpty()) return false
        val seated = payload.buckets.flatten().mapTo(HashSet()) { it.symbol }
        val open = list.filter { it.symbol !in seated }
        val bySymbol = open.associateBy { it.symbol }
        val already = coveredMonths
        // Cover only what the current picks leave open.
        val candidates = open.mapNotNull { candidate(it.symbol, it.nextCouponDate, it.couponPeriodDays) }
            .map { BondIncome.Candidate(it.symbol, it.months - already) }
        BondIncome.greedyCover(candidates).forEach { pick -> bySymbol[pick.symbol]?.let { addBond(it, 0) } }
        return true
    }

    /** Replace the portfolio's positions with the allocation. False without a valid allocation. */
    suspend fun applyToPortfolio(keepingUnassigned: Boolean = false): Boolean {
        val output = output ?: return false
        val entries = output.bucketAllocations.flatMap { bucket -> bucket.entries.map { it.bond to it.quantity } }
        StrategyPortfolio(portfolioStore, bondStore, exchange).apply(portfolioID, entries, keepingUnassigned, now())
        positions = portfolioStore.positions(portfolioID)
        return true
    }

    /** Remove the strategy. The positions stay. */
    suspend fun deleteStrategy(): Boolean {
        store.delete(entity ?: return false)
        StrategyPortfolio(portfolioStore, bondStore, exchange).convertToManual(portfolioID)
        return true
    }

    private suspend fun persist() {
        val updated = entity?.copy(payloadJSON = DraftJson.encodeToString(payload), updatedAt = now()) ?: return
        entity = updated
        store.update(updated)
    }

    private suspend fun market(): List<BondSummary> =
        (marketList ?: BondMarketList(registry, exchange).also { marketList = it })
            .load({ isLoadingMarket = it }, { errorMessage = it })

    /** Candidates for a bucket: maturity inside its window, earliest first. */
    suspend fun candidates(bucket: Int, query: String): List<BondSummary> {
        val list = market()
        val window = window(bucket)
        val trimmed = query.trim().lowercase()
        val seated = bonds(bucket).mapTo(HashSet()) { it.symbol }
        return list
            .filter { bond ->
                bond.symbol !in seated &&
                    (kind == BondStrategyKind.INCOME || window.contains(bond.maturityDate)) &&
                    (trimmed.isEmpty() || bond.matches(trimmed))
            }
            .sortedBy { it.maturityDate ?: Instant.MAX }
    }

    data class BucketAllocation(
        val index: Int,
        val budget: BigDecimal,
        val entries: List<LadderEditorViewModel.Entry>,
        val cost: BigDecimal,
    )

    data class Output(val bucketAllocations: List<BucketAllocation>, val totalCost: BigDecimal, val remainder: BigDecimal)

    /**
     * Null until the budget parses, a bucket holds a bond, and every seated bond has a valid price.
     * Each bucket gets its share (an empty bucket's stays uninvested), split evenly across its bonds.
     */
    val output: Output?
        get() {
            val budget = parseDecimal(budgetText)?.takeIf { it.signum() > 0 } ?: return null
            if (payload.buckets.all { it.isEmpty() }) return null
            var total = BigDecimal.ZERO
            val allocations = payload.buckets.mapIndexedNotNull { index, bonds ->
                if (bonds.isEmpty()) return@mapIndexedNotNull null
                val bucketBudget = budget * share(index)
                val entries = LadderEditorViewModel.allocate(bucketBudget, bonds) ?: return null
                val cost = entries.fold(BigDecimal.ZERO) { sum, e -> sum + e.cost }
                total += cost
                BucketAllocation(index, bucketBudget, entries, cost)
            }
            return Output(allocations, total, budget - total)
        }
}
