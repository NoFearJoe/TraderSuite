package com.mesterra.tradersuite.persistence

import androidx.room.Entity
import androidx.room.Index
import androidx.room.PrimaryKey
import com.mesterra.tradersuite.core.ContractSpec
import java.math.BigDecimal
import java.time.Instant
import java.util.UUID

/*
 * Exchange identity is a raw string (`ExchangeID.rawValue`): this module does not depend on
 * `:exchange`, so callers in features do the bridging. Links between entities are by id, not
 * foreign keys: a journal entry outlives a deleted deposit, and deletes cascade in the stores.
 *
 * BigDecimal columns are TEXT (see Converters), so unlike SwiftData they round-trip exactly.
 * Data-class equality on these entities is scale-sensitive: compare money with `sameValueAs`.
 */

/** The instrument class a deposit serves: futures and options each get their own money. */
enum class DepositAssetClass(val rawValue: String) {
    FUTURES("futures"),
    OPTIONS("options"),
}

/** A trading deposit, tied to one exchange and one instrument class. The user may have several. */
@Entity(tableName = "deposits", indices = [Index("exchangeIDRaw", "assetClassRaw")])
data class DepositEntity(
    @PrimaryKey val id: UUID = UUID.randomUUID(),
    val name: String = "",
    val exchangeIDRaw: String = "",
    val assetClassRaw: String = DepositAssetClass.FUTURES.rawValue,
    val balance: BigDecimal = BigDecimal.ZERO,
    val currencyCode: String = "",
    val createdAt: Instant = Instant.now(),
)

/**
 * A watchlist entry tracks an instrument *family* (e.g. "Si") and the currently active front
 * contract, so it can be rolled forward automatically after expiration.
 */
@Entity(tableName = "watchlist", indices = [Index("exchangeIDRaw", "activeSymbol")])
data class WatchlistEntity(
    @PrimaryKey val id: UUID = UUID.randomUUID(),
    val exchangeIDRaw: String = "",
    val family: String = "",
    val activeSymbol: String = "",
    val displayName: String = "",
    /** Expiration of the active contract; drives "expiring soon" + auto-rollover. */
    val activeExpiration: Instant? = null,
    /** Artwork supplied by the exchange, if any; the UI shows none otherwise. */
    val iconUrl: String? = null,
    val createdAt: Instant = Instant.now(),
    /** Whether the user wants a local notification for this instrument's expiration. */
    val notificationEnabled: Boolean = false,
    /** Days before expiration to fire the reminder (0 = day of, max 7). */
    val notificationLeadDays: Int = 1,
    /** User-defined position (drag-to-reorder). Lower sorts first; ties: newest first. */
    val sortOrder: Int = 0,
)

/**
 * A saved draft of a calculator's input fields for one instrument. [payload] is an opaque JSON
 * blob owned by the features layer — this module stays agnostic of its shape.
 */
@Entity(tableName = "calc_drafts", primaryKeys = ["exchangeIDRaw", "symbol", "kindRaw"])
data class CalcDraftEntity(
    val exchangeIDRaw: String,
    val symbol: String,
    /** Discriminates the calculator the draft belongs to (e.g. "lot", "averaging"). */
    val kindRaw: String,
    val payload: String = "",
    val updatedAt: Instant = Instant.now(),
)

/** Lifecycle of a journaled trade. */
enum class TradeStatus(val rawValue: String) {
    OPEN("open"),
    CLOSED("closed"),
}

/**
 * One journal entry: the trade plan captured from the lot calculator plus the outcome once closed.
 * The contract's math parameters are snapshotted at save time so closing works offline and is
 * unaffected by later spec changes or contract rollover.
 */
@Entity(tableName = "trades", indices = [Index("exchangeIDRaw", "statusRaw", "planKey")])
data class TradeEntity(
    @PrimaryKey val id: UUID = UUID.randomUUID(),
    val exchangeIDRaw: String = "",
    val family: String = "",
    val symbol: String = "",
    val depositID: UUID? = null,
    val currencyCode: String = "",
    /** `TradeDirection` as "long" / "short". */
    val directionRaw: String = "long",
    val entryPrice: BigDecimal = BigDecimal.ZERO,
    val stopPrice: BigDecimal = BigDecimal.ZERO,
    val lots: Int = 0,
    /** Risk fraction used for sizing (0.02 = 2%). */
    val riskPercent: BigDecimal = BigDecimal.ZERO,
    /** Money at risk at the stop for the whole position, commission included. */
    val plannedRisk: BigDecimal = BigDecimal.ZERO,
    val minStep: BigDecimal = BigDecimal.ZERO,
    val stepPrice: BigDecimal = BigDecimal.ZERO,
    val commissionRoundTripPerLot: BigDecimal = BigDecimal.ZERO,
    val statusRaw: String = TradeStatus.OPEN.rawValue,
    val openedAt: Instant = Instant.now(),
    val closedAt: Instant? = null,
    val exitPrice: BigDecimal? = null,
    /** Signed money result, commission included. Set when the trade is closed. */
    val profit: BigDecimal? = null,
    val notes: String = "",
    /** Canonical identity of the plan, used for duplicate detection: see [planKey]. */
    val planKey: String = "",
) {
    val status: TradeStatus get() = TradeStatus.entries.firstOrNull { it.rawValue == statusRaw } ?: TradeStatus.OPEN
    val isOpen: Boolean get() = status == TradeStatus.OPEN

    companion object {
        /**
         * The [planKey] value for a trade plan (symbol|direction|entry|stop). Prices are normalized,
         * so 85000 and 85000.0 are the same plan even though BigDecimal keeps their scale apart.
         */
        fun planKey(symbol: String, directionRaw: String, entryPrice: BigDecimal, stopPrice: BigDecimal): String =
            "$symbol|$directionRaw|${entryPrice.canonicalText()}|${stopPrice.canonicalText()}"

        private fun BigDecimal.canonicalText(): String = stripTrailingZeros().toPlainString()
    }
}

/**
 * A bond the user tracks: one row, two independent roles (see [BondStore]). [isFavorite] puts it on
 * the watch list of the bonds tab; a `BondPositionEntity` with its symbol makes it a portfolio
 * position, with this row as the reference/schedule cache. A row with neither role gets purged.
 */
@Entity(tableName = "bonds", indices = [Index("exchangeIDRaw", "symbol", unique = true)])
data class BondEntity(
    @PrimaryKey val id: UUID = UUID.randomUUID(),
    val exchangeIDRaw: String = "",
    /** Exchange id, e.g. MOEX SECID. */
    val symbol: String = "",
    val isin: String = "",
    val displayName: String = "",
    val currencyCode: String = "",
    val faceValue: BigDecimal = BigDecimal.ZERO,
    /** Money per coupon payment; null when the exchange doesn't publish it. */
    val couponValue: BigDecimal? = null,
    /** Annual coupon rate in percent (e.g. 8.15). */
    val couponPercent: BigDecimal? = null,
    /** Coupon period in days; 0 = unknown. */
    val couponPeriodDays: Int = 0,
    val nextCouponDate: Instant? = null,
    val maturityDate: Instant? = null,
    val offerDate: Instant? = null,
    val buybackPrice: BigDecimal? = null,
    /** Accrued coupon (НКД) per bond as published at add/refresh time. */
    val accruedInterest: BigDecimal? = null,
    /** Exchange listing level (MOEX: 1 = top reliability tier); 0 = unknown. */
    val listingLevel: Int = 0,
    /** `BondCategory` as a raw string; "" = unknown. */
    val categoryRaw: String = "",
    val isFavorite: Boolean = true,
    /** JSON-encoded payment schedule; see `cashFlows()` / `withCashFlows()`. */
    val cashFlowsJSON: String = "",
    /** When the cached schedule was last fetched; null = never. */
    val flowsUpdatedAt: Instant? = null,
    /** True when the schedule has future coupons not set yet (floaters): yields are estimates. */
    val hasUndeterminedCoupons: Boolean = false,
    /** When the snapshot fields were fetched: НКД grows daily, stale ones must be recomputed. */
    val snapshotUpdatedAt: Instant = Instant.now(),
    val createdAt: Instant = Instant.now(),
    /** User-defined position (drag-to-reorder), matching [WatchlistEntity]. */
    val sortOrder: Int = 0,
)

/** A named bond portfolio. Positions reference it by [id]. */
@Entity(tableName = "bond_portfolios", indices = [Index("exchangeIDRaw")])
data class BondPortfolioEntity(
    @PrimaryKey val id: UUID = UUID.randomUUID(),
    val exchangeIDRaw: String = "",
    val name: String = "",
    /** True for a portfolio created by strategy: its positions change ONLY through the strategy. */
    val isStrategyManaged: Boolean = false,
    val createdAt: Instant = Instant.now(),
)

/**
 * One position inside a portfolio: a bond by symbol (the schedule/snapshot cache lives on
 * [BondEntity]) with a quantity and an optional purchase price.
 */
@Entity(
    tableName = "bond_positions",
    indices = [Index("portfolioID", "symbol", unique = true), Index("exchangeIDRaw", "symbol")],
)
data class BondPositionEntity(
    @PrimaryKey val id: UUID = UUID.randomUUID(),
    val portfolioID: UUID = UUID.randomUUID(),
    val exchangeIDRaw: String = "",
    val symbol: String = "",
    /** Snapshot for display; the full reference data is on [BondEntity]. */
    val displayName: String = "",
    val quantity: Int = 0,
    /** What the user paid per bond; 0 = not entered. */
    val purchasePricePerBond: BigDecimal = BigDecimal.ZERO,
    val createdAt: Instant = Instant.now(),
)

/**
 * A saved bond ladder: a budget spread over rungs spaced [stepMonths] apart from [startDate]. Which
 * bonds sit on which rung is a feature-owned JSON payload ([rungsJSON]) never decoded here.
 */
@Entity(tableName = "bond_ladders", indices = [Index("exchangeIDRaw"), Index("portfolioID")])
data class BondLadderEntity(
    @PrimaryKey val id: UUID = UUID.randomUUID(),
    val exchangeIDRaw: String = "",
    /** The portfolio this ladder belongs to (one ladder per portfolio). */
    val portfolioID: UUID? = null,
    val name: String = "",
    val budget: BigDecimal = BigDecimal.ZERO,
    /** Anchor of the rung grid; rung i matures near startDate + stepMonths·(i+1). */
    val startDate: Instant = Instant.now(),
    val stepMonths: Int = 6,
    val rungCount: Int = 10,
    val rungsJSON: String = "",
    val createdAt: Instant = Instant.now(),
)

/**
 * A saved bond-portfolio strategy other than the ladder (bullet, barbell, monthly coupon income —
 * discriminated by [kindRaw]), one per kind per portfolio. [payloadJSON] is feature-owned.
 */
@Entity(tableName = "bond_strategies", indices = [Index("exchangeIDRaw"), Index("portfolioID", "kindRaw")])
data class BondStrategyEntity(
    @PrimaryKey val id: UUID = UUID.randomUUID(),
    val exchangeIDRaw: String = "",
    val portfolioID: UUID? = null,
    val kindRaw: String = "",
    val name: String = "",
    val budget: BigDecimal = BigDecimal.ZERO,
    val payloadJSON: String = "",
    val createdAt: Instant = Instant.now(),
    val updatedAt: Instant = Instant.now(),
)

/** A saved multi-leg option strategy on one underlying family. [legsJSON] is feature-owned. */
@Entity(tableName = "option_strategies", indices = [Index("exchangeIDRaw")])
data class OptionStrategyEntity(
    @PrimaryKey val id: UUID = UUID.randomUUID(),
    val exchangeIDRaw: String = "",
    /** The underlying family the strategy is built on (MOEX ASSETCODE, e.g. "Si"). */
    val underlyingFamily: String = "",
    val name: String = "",
    val legsJSON: String = "",
    val createdAt: Instant = Instant.now(),
    val updatedAt: Instant = Instant.now(),
)

/** Cached contract specification fetched from an exchange adapter. */
@Entity(tableName = "cached_specs", primaryKeys = ["exchangeIDRaw", "symbol"])
data class CachedSpecEntity(
    val symbol: String,
    val exchangeIDRaw: String,
    val minStep: BigDecimal = BigDecimal.ZERO,
    val stepPrice: BigDecimal = BigDecimal.ZERO,
    val initialMargin: BigDecimal = BigDecimal.ZERO,
    val exchangeFeePerSide: BigDecimal = BigDecimal.ZERO,
    val isPerpetual: Boolean = false,
    /** Null for perpetual contracts. */
    val expiration: Instant? = null,
    val updatedAt: Instant = Instant.now(),
) {
    /** Map a cached entity to the calculation-layer value type. */
    fun asContractSpec(): ContractSpec =
        ContractSpec(symbol, minStep, stepPrice, initialMargin, exchangeFeePerSide)
}
