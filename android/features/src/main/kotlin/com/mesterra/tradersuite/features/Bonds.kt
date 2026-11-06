package com.mesterra.tradersuite.features

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import com.mesterra.tradersuite.core.CalculationError
import com.mesterra.tradersuite.core.bonds.BondCashFlow
import com.mesterra.tradersuite.core.bonds.BondMath
import com.mesterra.tradersuite.core.bonds.BondReinvestment
import com.mesterra.tradersuite.core.bonds.BondReinvestmentResult
import com.mesterra.tradersuite.core.bonds.BondTax
import com.mesterra.tradersuite.core.bonds.YieldCompounding
import com.mesterra.tradersuite.core.over
import com.mesterra.tradersuite.core.toDecimal
import com.mesterra.tradersuite.exchange.BondCategory
import com.mesterra.tradersuite.exchange.BondPrice
import com.mesterra.tradersuite.exchange.BondProviding
import com.mesterra.tradersuite.exchange.BondSummary
import com.mesterra.tradersuite.exchange.ExchangeError
import com.mesterra.tradersuite.exchange.ExchangeID
import com.mesterra.tradersuite.exchange.ExchangeRegistry
import com.mesterra.tradersuite.persistence.BondEntity
import com.mesterra.tradersuite.persistence.BondPortfolioEntity
import com.mesterra.tradersuite.persistence.BondStore
import com.mesterra.tradersuite.persistence.CalcDraftStore
import com.mesterra.tradersuite.persistence.PortfolioStore
import com.mesterra.tradersuite.persistence.cashFlows
import java.math.BigDecimal
import java.text.Collator
import java.time.Duration
import java.time.Instant
import java.util.UUID
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder

private val HUNDRED = BigDecimal(100)

internal fun BigDecimal.plainText(): String =
    if (signum() == 0) "0" else stripTrailingZeros().toPlainString()

internal object DecimalAsText : KSerializer<BigDecimal> {
    override val descriptor = PrimitiveSerialDescriptor("DecimalAsText", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: BigDecimal) = encoder.encodeString(value.toString())
    override fun deserialize(decoder: Decoder) = BigDecimal(decoder.decodeString())
}

internal object InstantAsMillis : KSerializer<Instant> {
    override val descriptor = PrimitiveSerialDescriptor("InstantAsMillis", PrimitiveKind.LONG)
    override fun serialize(encoder: Encoder, value: Instant) = encoder.encodeLong(value.toEpochMilli())
    override fun deserialize(decoder: Decoder): Instant = Instant.ofEpochMilli(decoder.decodeLong())
}

/**
 * Which bond market the tab opens on for a first-time visitor: Russia gets MOEX, the euro area German
 * federal bonds (Eurex context), everyone else US Treasuries (CME context). Regions with no home bond
 * market additionally get a one-time "not supported yet" notice.
 */
object BondsRegionPolicy {
    fun defaultExchange(region: String): ExchangeID = when (region) {
        "RU" -> ExchangeID.MOEX
        in ExchangeAvailabilityPolicy.EURO_AREA_REGIONS -> ExchangeID.EUREX
        else -> ExchangeID.CME
    }

    fun showsUnsupportedRegionNotice(region: String): Boolean =
        region != "RU" && region != "US" && region !in ExchangeAvailabilityPolicy.EURO_AREA_REGIONS
}

/** `BondEntity.categoryRaw`; the same strings iOS stores. */
val BondCategory.rawValue: String get() = name.lowercase()

fun bondCategory(raw: String): BondCategory? = BondCategory.entries.firstOrNull { it.rawValue == raw }

/** Reliability from the exchange listing level: MOEX's 1 is the top tier, so 3 stars. */
object BondReliability {
    const val MAX_STARS = 3

    /** Star count for a listing level; null = unknown level, show nothing. */
    fun stars(listingLevel: Int?): Int? =
        listingLevel?.takeIf { it in 1..MAX_STARS }?.let { MAX_STARS + 1 - it }
}

/**
 * A value snapshot of a bond, for navigation. Built either from a tracked row or straight from a
 * search hit: the card opens the same way for both.
 */
@Serializable
data class BondDetail(
    val exchange: ExchangeID,
    val symbol: String,
    val isin: String,
    val displayName: String,
    val currencyCode: String,
    @Serializable(DecimalAsText::class) val faceValue: BigDecimal,
    @Serializable(DecimalAsText::class) val couponValue: BigDecimal? = null,
    @Serializable(DecimalAsText::class) val couponPercent: BigDecimal? = null,
    val couponPeriodDays: Int? = null,
    @Serializable(InstantAsMillis::class) val nextCouponDate: Instant? = null,
    @Serializable(InstantAsMillis::class) val maturityDate: Instant? = null,
    @Serializable(InstantAsMillis::class) val offerDate: Instant? = null,
    @Serializable(DecimalAsText::class) val buybackPrice: BigDecimal? = null,
    @Serializable(DecimalAsText::class) val accruedInterest: BigDecimal? = null,
    /** When [accruedInterest] was fetched: НКД grows daily, so a stale one must be recomputed. */
    @Serializable(InstantAsMillis::class) val accruedAsOf: Instant? = null,
    /** Exchange listing level (1 = top tier); null = unknown. */
    val listingLevel: Int? = null,
    /** Issuer category (drives the icon); null = unknown. */
    val category: BondCategory? = null,
) {
    companion object {
        /** Null if the row's stored exchange id is unknown. */
        fun of(entity: BondEntity): BondDetail? {
            val exchange = ExchangeID.fromRawValue(entity.exchangeIDRaw) ?: return null
            return BondDetail(
                exchange = exchange,
                symbol = entity.symbol,
                isin = entity.isin,
                displayName = entity.displayName,
                currencyCode = entity.currencyCode,
                faceValue = entity.faceValue,
                couponValue = entity.couponValue,
                couponPercent = entity.couponPercent,
                couponPeriodDays = entity.couponPeriodDays.takeIf { it > 0 },
                nextCouponDate = entity.nextCouponDate,
                maturityDate = entity.maturityDate,
                offerDate = entity.offerDate,
                buybackPrice = entity.buybackPrice,
                accruedInterest = entity.accruedInterest,
                accruedAsOf = entity.snapshotUpdatedAt,
                listingLevel = entity.listingLevel.takeIf { it > 0 },
                category = bondCategory(entity.categoryRaw),
            )
        }

        /** Snapshot a search hit: "as of now", since hits come from a live or minutes-old list. */
        fun of(summary: BondSummary, exchange: ExchangeID, accruedAsOf: Instant = Instant.now()) = BondDetail(
            exchange = exchange,
            symbol = summary.symbol,
            isin = summary.isin.orEmpty(),
            displayName = summary.displayName,
            currencyCode = summary.currencyCode,
            faceValue = summary.faceValue,
            couponValue = summary.couponValue,
            couponPercent = summary.couponPercent,
            couponPeriodDays = summary.couponPeriodDays,
            nextCouponDate = summary.nextCouponDate,
            maturityDate = summary.maturityDate,
            offerDate = summary.offerDate,
            buybackPrice = summary.buybackPrice,
            accruedInterest = summary.accruedInterest,
            accruedAsOf = accruedAsOf,
            listingLevel = summary.listingLevel,
            category = summary.category,
        )
    }
}

/** Add or refresh a row from a market listing. An existing row keeps its roles. */
internal suspend fun BondStore.addSummary(
    summary: BondSummary,
    exchange: ExchangeID,
    isFavorite: Boolean = true,
    now: Instant = Instant.now(),
): BondEntity = add(
    exchangeIDRaw = exchange.rawValue,
    symbol = summary.symbol,
    isin = summary.isin.orEmpty(),
    displayName = summary.displayName,
    currencyCode = summary.currencyCode,
    faceValue = summary.faceValue,
    couponValue = summary.couponValue,
    couponPercent = summary.couponPercent,
    couponPeriodDays = summary.couponPeriodDays ?: 0,
    nextCouponDate = summary.nextCouponDate,
    maturityDate = summary.maturityDate,
    offerDate = summary.offerDate,
    buybackPrice = summary.buybackPrice,
    accruedInterest = summary.accruedInterest,
    listingLevel = summary.listingLevel ?: 0,
    categoryRaw = summary.category?.rawValue.orEmpty(),
    isFavorite = isFavorite,
    now = now,
)

private suspend fun BondStore.addDetail(detail: BondDetail, isFavorite: Boolean, now: Instant): BondEntity = add(
    exchangeIDRaw = detail.exchange.rawValue,
    symbol = detail.symbol,
    isin = detail.isin,
    displayName = detail.displayName,
    currencyCode = detail.currencyCode,
    faceValue = detail.faceValue,
    couponValue = detail.couponValue,
    couponPercent = detail.couponPercent,
    couponPeriodDays = detail.couponPeriodDays ?: 0,
    nextCouponDate = detail.nextCouponDate,
    maturityDate = detail.maturityDate,
    offerDate = detail.offerDate,
    buybackPrice = detail.buybackPrice,
    accruedInterest = detail.accruedInterest,
    listingLevel = detail.listingLevel ?: 0,
    categoryRaw = detail.category?.rawValue.orEmpty(),
    isFavorite = isFavorite,
    now = now,
)

/** Free-text match over name, symbol or ISIN; [query] is already trimmed and lowercased. */
internal fun BondSummary.matches(query: String): Boolean =
    query in displayName.lowercase() || query in symbol.lowercase() || isin?.lowercase()?.contains(query) == true

/** One exchange's market list, fetched once: the full list takes ~12 s on MOEX. */
internal class BondMarketList(private val registry: ExchangeRegistry, private val exchange: ExchangeID) {
    private var cached: List<BondSummary>? = null

    suspend fun load(onLoading: (Boolean) -> Unit, onError: (UiText) -> Unit): List<BondSummary> {
        cached?.let { return it }
        val provider = registry.bondProvider(exchange)
        if (provider == null) {
            onError(UiText(R.string.error_bonds_unavailable))
            return emptyList()
        }
        onLoading(true)
        return try {
            provider.fetchBonds().also { cached = it }
        } catch (_: ExchangeError) {
            onError(UiText(R.string.error_load_bonds))
            emptyList()
        } finally {
            onLoading(false)
        }
    }
}

/**
 * How bond search results are ordered. Bonds missing the field's value always sink to the bottom, in
 * either direction: "unknown" is never an interesting extreme.
 */
data class BondSortOrder(val field: Field, val ascending: Boolean) {
    enum class Field { NAME, COUPON, MATURITY }

    companion object {
        val DEFAULT = BondSortOrder(Field.NAME, true)

        /** Names read ascending; coupons are interesting highest-first; maturities nearest-first. */
        fun initialDirection(field: Field): Boolean = field != Field.COUPON
    }
}

/** Drives the bonds tab's favorites and the search-to-add flow. */
class BondsViewModel(
    private val store: BondStore,
    private val portfolioStore: PortfolioStore,
    private val registry: ExchangeRegistry,
) : ViewModel() {
    /** The tab shows FAVORITES; portfolio positions live on their own screen. */
    var bonds by mutableStateOf(emptyList<BondEntity>())
        private set
    var errorMessage by mutableStateOf<UiText?>(null)

    /** Current market prices for the favorites rows, by symbol. */
    var prices by mutableStateOf(emptyMap<String, BondPrice>())
        private set
    var searchResults by mutableStateOf(emptyList<BondSummary>())
        private set

    /** Ordering of the search results; change it through [changeSort]. */
    var sortOrder by mutableStateOf(BondSortOrder.DEFAULT)
        private set
    var isSearching by mutableStateOf(false)
        private set
    private val lists = HashMap<ExchangeID, BondMarketList>()

    suspend fun reload() {
        bonds = store.all().filter { it.isFavorite }
    }

    fun bonds(exchange: ExchangeID): List<BondEntity> = bonds.filter { it.exchangeIDRaw == exchange.rawValue }

    fun count(exchange: ExchangeID): Int = bonds(exchange).size

    /** Whether the bond is a favorite (drives the star in search results). */
    fun isTracked(symbol: String, exchange: ExchangeID): Boolean =
        bonds.any { it.symbol == symbol && it.exchangeIDRaw == exchange.rawValue }

    /** Filter the exchange's bonds by a free-text query. An empty query clears the results. */
    suspend fun search(rawQuery: String, exchange: ExchangeID) {
        val query = rawQuery.trim().lowercase()
        if (query.isEmpty()) {
            searchResults = emptyList()
            return
        }
        val list = lists.getOrPut(exchange) { BondMarketList(registry, exchange) }
            .load({ isSearching = it }, { errorMessage = it })
        searchResults = sorted(list.filter { it.matches(query) })
    }

    fun changeSort(order: BondSortOrder) {
        sortOrder = order
        searchResults = sorted(searchResults)
    }

    /** Picking a new field applies its natural direction; the active one again flips it. */
    fun selectSortField(field: BondSortOrder.Field) = changeSort(
        if (sortOrder.field == field) {
            sortOrder.copy(ascending = !sortOrder.ascending)
        } else {
            BondSortOrder(field, BondSortOrder.initialDirection(field))
        },
    )

    private fun sorted(list: List<BondSummary>): List<BondSummary> {
        val order = sortOrder
        val collator = Collator.getInstance()
        val byName = Comparator<BondSummary> { a, b -> collator.compare(a.displayName, b.displayName) }
        fun <V : Comparable<V>> byOptional(key: (BondSummary) -> V?) = Comparator<BondSummary> { a, b ->
            val l = key(a)
            val r = key(b)
            when {
                l != null && r != null -> if (order.ascending) l.compareTo(r) else r.compareTo(l)
                l != null -> -1
                r != null -> 1
                else -> 0
            }
        }.then(byName)
        return when (order.field) {
            BondSortOrder.Field.NAME ->
                list.sortedWith((if (order.ascending) byName else byName.reversed()).thenBy { it.symbol })
            BondSortOrder.Field.COUPON -> list.sortedWith(byOptional { it.couponPercent })
            BondSortOrder.Field.MATURITY -> list.sortedWith(byOptional { it.maturityDate })
        }
    }

    /** Star a bond picked from search. A bond already known as a position just gains the flag. */
    suspend fun add(summary: BondSummary, exchange: ExchangeID, now: Instant = Instant.now()): Boolean {
        val entity = store.addSummary(summary, exchange, now = now)
        if (!entity.isFavorite) store.setFavorite(entity, true)
        errorMessage = null
        reload()
        return true
    }

    /** Remove the favorite with a symbol, if present. True when something was removed. */
    suspend fun removeTracked(symbol: String, exchange: ExchangeID): Boolean {
        val bond = bonds.firstOrNull { it.symbol == symbol && it.exchangeIDRaw == exchange.rawValue } ?: return false
        remove(bond)
        return true
    }

    /** Un-star: a bond held by any portfolio stays as a cache row and just leaves the favorites. */
    suspend fun remove(bond: BondEntity) {
        store.removeFromFavorites(bond, portfolioStore.hasPosition(bond.symbol, bond.exchangeIDRaw))
        reload()
    }

    /** Persist a displayed (per-exchange) slice in its dragged order. */
    suspend fun reorder(displayed: List<BondEntity>) {
        store.reorder(displayed)
        reload()
    }

    /**
     * Quotes for the tracked favorites with a TARGETED request (the full market list takes ~12 s,
     * quotes for a handful of symbols are sub-second). Quotes are decoration: a failure keeps the
     * last known ones.
     */
    suspend fun loadPrices(exchange: ExchangeID) {
        val symbols = bonds(exchange).map { it.symbol }
        if (symbols.isEmpty()) return
        val provider = registry.bondProvider(exchange) ?: return
        try {
            prices = provider.fetchBondPrices(symbols)
        } catch (_: ExchangeError) {
            // Keep what's on screen.
        }
    }
}

/** A snapshot of the bond card's input fields, persisted between visits. */
@Serializable
data class BondCalcDraft(
    val isMoneyPrice: Boolean = true,
    val priceText: String = "",
    val commissionText: String = "",
    val taxRateText: String = DEFAULT_TAX_TEXT,
    val depositRateText: String = "",
    val reinvestQuantityText: String = "",
) {
    /** Nothing worth restoring: every field is blank or at its default. */
    val isEmpty: Boolean
        get() = priceText.isBlank() && commissionText.isBlank() && depositRateText.isBlank() &&
            reinvestQuantityText.isBlank() && taxRateText == DEFAULT_TAX_TEXT

    companion object {
        /** The common RU retail rate, which a fresh card starts with. */
        const val DEFAULT_TAX_TEXT = "13"
    }
}

/**
 * Drives the bond card: loads the payment schedule (cache-first), parses the user's inputs and
 * computes yields, duration, tax and reinvestment through `core`.
 */
class BondDetailViewModel(
    detail: BondDetail,
    private val store: BondStore,
    private val portfolioStore: PortfolioStore,
    private val registry: ExchangeRegistry,
    private val drafts: CalcDraftStore? = null,
) : ViewModel() {
    /** Reference snapshot shown by the card; replaced by [refresh]. */
    var detail by mutableStateOf(detail)
        private set

    /** Brokers' apps show money, terminals quote percent of face. Money is the default. */
    enum class PriceInputMode { MONEY, PERCENT }

    var priceMode by mutableStateOf(PriceInputMode.MONEY)

    /** Clean price, interpreted per [priceMode]. */
    var priceText by mutableStateOf("")

    /** Broker commission in percent of trade value (bond fees are percentage). */
    var commissionText by mutableStateOf("")
    var taxRateText by mutableStateOf(BondCalcDraft.DEFAULT_TAX_TEXT)
    var depositRateText by mutableStateOf("")
    var reinvestQuantityText by mutableStateOf("")

    val draft: BondCalcDraft
        get() = BondCalcDraft(
            priceMode == PriceInputMode.MONEY, priceText, commissionText, taxRateText, depositRateText, reinvestQuantityText,
        )

    fun apply(draft: BondCalcDraft) {
        priceMode = if (draft.isMoneyPrice) PriceInputMode.MONEY else PriceInputMode.PERCENT
        priceText = draft.priceText
        commissionText = draft.commissionText
        taxRateText = draft.taxRateText
        depositRateText = draft.depositRateText
        reinvestQuantityText = draft.reinvestQuantityText
    }

    var flows by mutableStateOf(emptyList<BondCashFlow>())
        private set

    /** Future coupons not set yet (floaters): every yield is an estimate and the UI warns. */
    var hasUndeterminedCoupons by mutableStateOf(false)
        private set
    var isLoadingFlows by mutableStateOf(false)
        private set
    var errorMessage by mutableStateOf<UiText?>(null)

    /** Whether the bond is a FAVORITE. Independent of the portfolio positions below. */
    var isTracked by mutableStateOf(false)
        private set
    var trackedCount by mutableStateOf(0)
        private set

    /** Manual portfolios of the exchange: a strategy-managed one changes only through its strategy. */
    var portfolios by mutableStateOf(emptyList<BondPortfolioEntity>())
        private set
    var selectedPortfolioID by mutableStateOf<UUID?>(null)
        private set

    /** Position size in the selected portfolio. */
    var portfolioQuantityText by mutableStateOf("")
        private set

    /** The convention the market quotes in: the card's YTM must match the terminal. */
    var yieldCompounding by mutableStateOf(YieldCompounding.ANNUAL)
        private set
    private var loaded = false

    private val symbol get() = detail.symbol
    private val exchangeRaw get() = detail.exchange.rawValue

    /** Once per screen: the saved draft, the roles, the schedule. */
    suspend fun load(now: Instant = Instant.now()) {
        if (!loaded) {
            drafts?.draft(exchangeRaw, symbol, DRAFT_KIND)?.let { saved ->
                try {
                    apply(DraftJson.decodeFromString<BondCalcDraft>(saved.payload))
                } catch (_: SerializationException) {
                    // An unreadable draft is just no draft.
                }
            }
            loaded = true
        }
        refreshTrackedState()
        loadFlows(now)
    }

    /** Persist the draft; the screen calls it on every edit. */
    suspend fun onInputsChanged() {
        val drafts = drafts ?: return
        if (!loaded) return // the blank initial state must not overwrite the saved draft
        val current = draft
        if (current.isEmpty) {
            drafts.delete(exchangeRaw, symbol, DRAFT_KIND)
        } else {
            drafts.save(exchangeRaw, symbol, DRAFT_KIND, DraftJson.encodeToString(current))
        }
    }

    suspend fun refreshTrackedState() {
        isTracked = store.bond(symbol, exchangeRaw)?.isFavorite ?: false
        trackedCount = store.favorites(exchangeRaw).size
        portfolios = portfolioStore.portfolios(exchangeRaw).filter { !it.isStrategyManaged }
        if (portfolios.none { it.id == selectedPortfolioID }) selectedPortfolioID = portfolios.firstOrNull()?.id
        refreshPortfolioQuantity()
    }

    suspend fun selectPortfolio(id: UUID) {
        selectedPortfolioID = id
        refreshPortfolioQuantity()
    }

    private suspend fun refreshPortfolioQuantity() {
        val quantity = selectedPortfolioID?.let { portfolioStore.position(symbol, it) }?.quantity ?: 0
        portfolioQuantityText = if (quantity > 0) quantity.toString() else ""
    }

    /**
     * Star button: toggle the favorite role. A row held by any portfolio survives un-starring.
     * Returns the new state.
     */
    suspend fun toggleTracked(now: Instant = Instant.now()): Boolean {
        val entity = store.bond(symbol, exchangeRaw)
        when {
            entity == null -> ensureEntity(isFavorite = true, now)
            entity.isFavorite -> store.removeFromFavorites(entity, portfolioStore.hasPosition(symbol, exchangeRaw))
            else -> store.setFavorite(entity, true)
        }
        refreshTrackedState()
        return isTracked
    }

    /**
     * Portfolio field: persist the typed position size in the SELECTED portfolio. With no portfolio
     * yet, typing a quantity creates one named [defaultPortfolioName]. The cache row is created
     * holding-only when missing (NOT a favorite): the roles stay independent.
     */
    suspend fun setPortfolioQuantity(text: String, defaultPortfolioName: String, now: Instant = Instant.now()) {
        portfolioQuantityText = text
        val quantity = parseDecimal(text)?.toInt()?.coerceAtLeast(0) ?: 0
        if (selectedPortfolioID == null && quantity > 0) {
            val created = portfolioStore.createPortfolio(defaultPortfolioName, exchangeRaw, now = now)
            portfolios = portfolioStore.portfolios(exchangeRaw).filter { !it.isStrategyManaged }
            selectedPortfolioID = created.id
        }
        val portfolioID = selectedPortfolioID ?: return
        if (store.bond(symbol, exchangeRaw) == null && quantity > 0) ensureEntity(isFavorite = false, now)
        portfolioStore.upsertPosition(portfolioID, exchangeRaw, symbol, detail.displayName, quantity, now = now)
    }

    /** Create the row from the snapshot, caching the loaded schedule so it works offline right away. */
    private suspend fun ensureEntity(isFavorite: Boolean, now: Instant) {
        val entity = store.addDetail(detail, isFavorite, now)
        if (flows.isNotEmpty()) store.saveCashFlows(entity, flows, hasUndeterminedCoupons, now)
    }

    /**
     * Cache-first schedule load: a fresh cached schedule wins; otherwise the exchange is queried and
     * the result cached; a stale cache is the fallback when the network fails.
     */
    suspend fun loadFlows(now: Instant = Instant.now()) {
        // First: it must be right even when the schedule comes from the cache.
        val provider: BondProviding? = registry.bondProvider(detail.exchange)
        provider?.let { yieldCompounding = it.yieldCompounding }
        if (flows.isNotEmpty()) return
        val entity = store.bond(symbol, exchangeRaw)
        val updatedAt = entity?.flowsUpdatedAt
        if (entity != null && updatedAt != null && Duration.between(updatedAt, now) < FLOWS_MAX_AGE) {
            val cached = entity.cashFlows()
            if (cached.isNotEmpty()) {
                flows = cached
                hasUndeterminedCoupons = entity.hasUndeterminedCoupons
                return
            }
        }
        if (provider == null) {
            errorMessage = UiText(R.string.error_bonds_unavailable)
            return
        }
        isLoadingFlows = true
        try {
            val schedule = provider.fetchBondSchedule(symbol)
            flows = schedule.flows
            hasUndeterminedCoupons = schedule.hasUndeterminedCoupons
            if (entity != null) store.saveCashFlows(entity, schedule.flows, schedule.hasUndeterminedCoupons, now)
            if (schedule.flows.isEmpty()) errorMessage = UiText(R.string.error_load_schedule)
        } catch (_: ExchangeError) {
            if (entity != null) {
                flows = entity.cashFlows()
                hasUndeterminedCoupons = entity.hasUndeterminedCoupons
            }
            if (flows.isEmpty()) errorMessage = UiText(R.string.error_load_schedule)
        } finally {
            isLoadingFlows = false
        }
    }

    /** Pull-to-refresh: refetch the snapshot and the schedule, bypassing both caches. */
    suspend fun refresh(now: Instant = Instant.now()) {
        val provider = registry.bondProvider(detail.exchange)
        if (provider == null) {
            errorMessage = UiText(R.string.error_bonds_unavailable)
            return
        }
        try {
            provider.fetchBond(symbol)?.let { summary ->
                detail = BondDetail.of(summary, detail.exchange, now)
                if (store.bond(symbol, exchangeRaw) != null) store.addDetail(detail, isFavorite = true, now)
            }
            val schedule = provider.fetchBondSchedule(symbol)
            flows = schedule.flows
            hasUndeterminedCoupons = schedule.hasUndeterminedCoupons
            store.bond(symbol, exchangeRaw)?.let {
                store.saveCashFlows(it, schedule.flows, schedule.hasUndeterminedCoupons, now)
            }
            errorMessage = null
        } catch (_: ExchangeError) {
            errorMessage = UiText(R.string.error_refresh_bond)
        }
    }

    /** Parsed clean price in percent of face, the unit `BondMath` expects; null until valid. */
    val cleanPricePercent: BigDecimal?
        get() {
            val value = parseDecimal(priceText)?.takeIf { it.signum() > 0 } ?: return null
            if (priceMode == PriceInputMode.PERCENT) return value
            if (detail.faceValue.signum() <= 0) return null
            return (value * HUNDRED) over detail.faceValue
        }

    private val commissionRate: BigDecimal
        get() = (parseDecimal(commissionText) ?: BigDecimal.ZERO).max(BigDecimal.ZERO) over HUNDRED

    /** Tax as a fraction, clamped to a sane [0, 1) range. */
    private val taxRate: BigDecimal
        get() = ((parseDecimal(taxRateText) ?: BigDecimal.ZERO) over HUNDRED).max(BigDecimal.ZERO).min(BigDecimal("0.99"))

    /**
     * Accrued coupon (НКД). The published value is trusted only while fresh: it grows daily, so a
     * stale snapshot is recomputed from the schedule, falling back to the coupon fields, and only
     * then to the stale published value.
     */
    fun accruedInterest(now: Instant = Instant.now()): BigDecimal {
        val published = detail.accruedInterest
        val asOf = detail.accruedAsOf
        if (published != null && asOf != null && now >= asOf && Duration.between(asOf, now) < ACCRUED_MAX_AGE) return published
        return accruedFromSchedule(now) ?: accruedFromCouponFields(now) ?: published ?: BigDecimal.ZERO
    }

    private fun accruedFromSchedule(now: Instant): BigDecimal? {
        val coupons = flows.filter { it.kind == BondCashFlow.Kind.COUPON }
        val previous = coupons.lastOrNull { it.date <= now } ?: return null
        val next = coupons.firstOrNull { it.date > now }?.takeIf { it.amount.signum() > 0 } ?: return null
        val period = Duration.between(previous.date, next.date).toDays().toInt()
        val elapsed = Duration.between(previous.date, now).toDays().toInt()
        return model { BondMath.accruedInterest(next.amount, period, elapsed.coerceIn(0, period)) }
    }

    private fun accruedFromCouponFields(now: Instant): BigDecimal? {
        val couponValue = detail.couponValue ?: return null
        val period = detail.couponPeriodDays?.takeIf { it > 0 } ?: return null
        val nextCoupon = detail.nextCouponDate?.takeIf { it > now } ?: return null
        val daysToNext = Duration.between(now, nextCoupon).toDays().toInt()
        return model { BondMath.accruedInterest(couponValue, period, (period - daysToNext).coerceIn(0, period)) }
    }

    /** Coupon money per year: the published annual rate, else the annualized per-period coupon. */
    private val annualCoupon: BigDecimal?
        get() {
            detail.couponPercent?.takeIf { it.signum() > 0 }?.let { return (detail.faceValue * it) over HUNDRED }
            val value = detail.couponValue ?: return null
            val period = detail.couponPeriodDays?.takeIf { it > 0 } ?: return null
            return (value * BigDecimal(365)) over period.toDecimal()
        }

    /** Everything the card shows. A metric is null when its inputs don't apply. */
    data class Output(
        val accrued: BigDecimal,
        val dirtyPrice: BigDecimal,
        val yieldToMaturity: BigDecimal?,
        val yieldToOffer: BigDecimal?,
        val currentYield: BigDecimal?,
        val macaulayYears: BigDecimal?,
        val modifiedDuration: BigDecimal?,
        /** Estimated price change (money per bond) if rates rise 1 п.п. */
        val priceChangePlus1pp: BigDecimal?,
        val taxAmount: BigDecimal?,
        val netAnnualYield: BigDecimal?,
        val advantageOverDeposit: BigDecimal?,
        /** Coupon reinvestment for the typed quantity, walked through this bond's schedule. */
        val reinvestment: BondReinvestmentResult?,
    )

    /** Null until the price is typed and the schedule is loaded. */
    fun output(now: Instant = Instant.now()): Output? {
        val clean = cleanPricePercent ?: return null
        if (flows.isEmpty()) return null
        val face = detail.faceValue
        val flows = flows
        val accrued = accruedInterest(now)
        val dirty = BondMath.dirtyPrice(clean, face, accrued)
        val compounding = yieldCompounding

        val ytm = model { BondMath.yieldToMaturity(dirty, flows, now, compounding) }
        val toOffer = detail.offerDate?.takeIf { it > now }?.let { offerDate ->
            val offerFlows = BondMath.flowsToOffer(flows, offerDate, detail.buybackPrice ?: face)
            model { BondMath.yieldToMaturity(dirty, offerFlows, now, compounding) }
        }
        val current = annualCoupon?.let { coupon ->
            model { BondMath.currentYield(coupon, (face * clean) over HUNDRED) }
        }
        val macaulay = ytm?.let { y -> model { BondMath.macaulayDuration(y, flows, now, compounding) } }
        val modified = if (ytm != null && macaulay != null) BondMath.modifiedDuration(macaulay, ytm, compounding) else null
        val priceChange = if (ytm != null && modified != null) {
            model { BondMath.convexity(ytm, flows, now, compounding) }?.let { convexity ->
                BondMath.priceChangeEstimate(dirty, modified, convexity, BigDecimal("0.01"))
            }
        } else {
            null
        }
        val holding = model { BondTax.holdingResult(dirty, dirty * commissionRate, flows, now, taxRate) }
        val advantage = holding?.let { result ->
            parseDecimal(depositRateText)?.let { BondTax.advantageOverDeposit(result.netAnnualYield, it over HUNDRED) }
        }
        val reinvestment = parseDecimal(reinvestQuantityText)?.takeIf { it >= BigDecimal.ONE }?.let { quantity ->
            model { BondReinvestment.simulate(quantity.toInt(), dirty, flows, now) }
        }
        return Output(
            accrued, dirty, ytm, toOffer, current, macaulay, modified, priceChange,
            holding?.tax, holding?.netAnnualYield, advantage, reinvestment,
        )
    }

    /** A model that can't answer (no solution, bad input) leaves that metric empty. */
    private inline fun <T> model(block: () -> T): T? = try {
        block()
    } catch (_: CalculationError) {
        null
    }

    private companion object {
        const val DRAFT_KIND = "bond"

        /** Coupon schedules change rarely (new floater coupons, offers): a day is plenty. */
        val FLOWS_MAX_AGE: Duration = Duration.ofDays(1)
        val ACCRUED_MAX_AGE: Duration = Duration.ofDays(1)
    }
}
