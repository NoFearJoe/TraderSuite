package com.mesterra.tradersuite.exchange

import com.mesterra.tradersuite.core.bonds.BondCashFlow
import com.mesterra.tradersuite.core.bonds.YieldCompounding
import com.mesterra.tradersuite.core.options.OptionType
import java.math.BigDecimal
import java.time.Instant

/**
 * Issuer category of a bond, for iconography and (later) filtering. Coarse on purpose — exchanges
 * classify differently; adapters map their native codes onto these three.
 */
enum class BondCategory {
    /** Sovereign debt (MOEX: ОФЗ). */
    GOVERNMENT,

    /** Regional and municipal issues. */
    REGIONAL,

    /** Corporate issues, including exchange-listed programs. */
    CORPORATE,
}

/**
 * Lightweight description of a listed bond, returned when listing the market.
 * The full payment schedule is fetched separately as a [BondSchedule].
 */
data class BondSummary(
    /** Exchange id, e.g. MOEX SECID. */
    val symbol: String,
    val isin: String?,
    val displayName: String,
    /** Current face value per bond (amortized bonds shrink it over time). */
    val faceValue: BigDecimal,
    val currencyCode: String,
    /** Money per coupon payment; null when not published (e.g. an unknown future floater coupon). */
    val couponValue: BigDecimal?,
    /** Annual coupon rate in percent (e.g. 8.15). */
    val couponPercent: BigDecimal?,
    val couponPeriodDays: Int?,
    val nextCouponDate: Instant?,
    val maturityDate: Instant?,
    /** Offer (put) date and its buyback price, when the issue has one. */
    val offerDate: Instant?,
    val buybackPrice: BigDecimal?,
    /** Accrued coupon (НКД) per bond, when known. */
    val accruedInterest: BigDecimal?,
    /** Listing level (MOEX: 1 = highest reliability tier, 3 = lowest); null when not applicable. */
    val listingLevel: Int? = null,
    /** Issuer category; null when the exchange code didn't map. */
    val category: BondCategory? = null,
    /** Market price in percent of face (last trade, else weighted average); null when untraded. */
    val lastPricePercent: BigDecimal? = null,
    /** Day change of the price in percent; null when unknown. */
    val priceChangePercent: BigDecimal? = null,
)

/**
 * A bond's payment schedule plus what the exchange could NOT tell us: whether some future coupons
 * are still undetermined (floaters/linkers). Yield math over such a schedule is an estimate — the
 * UI must say so.
 */
data class BondSchedule(
    /** Dated, valued payments per bond (past and future), ready for `BondMath`. */
    val flows: List<BondCashFlow>,
    /** True when the exchange lists coupons whose value is not set yet. */
    val hasUndeterminedCoupons: Boolean,
)

/** A bond's market quote: price in percent of face + day change in percent. */
data class BondPrice(val percent: BigDecimal, val changePercent: BigDecimal?)

/**
 * Optional adapter capability: exchanges with a bond market. Check with `adapter as? BondProviding`
 * — exchanges without one simply don't implement it, and the feature stays hidden.
 */
interface BondProviding {
    /** List bonds tradable on this exchange. */
    suspend fun fetchBonds(): List<BondSummary>

    /**
     * Current quotes for SPECIFIC bonds — a targeted request (the full market list is orders of
     * magnitude heavier), for watch-list rows and pull-to-refresh.
     */
    suspend fun fetchBondPrices(symbols: List<String>): Map<String, BondPrice>

    /**
     * Fresh reference data for one bond (НКД, next coupon, offer) — used to refresh a stale
     * snapshot without refetching the whole market list. Null when no longer listed.
     */
    suspend fun fetchBond(symbol: String): BondSummary?

    /** Full payment schedule (coupons + amortizations + redemption) per bond. */
    suspend fun fetchBondSchedule(symbol: String): BondSchedule

    /**
     * The yield convention this market quotes in — the card's YTM must match the numbers the
     * trader sees in their terminal (MOEX: effective annual; US Treasuries: semiannual).
     */
    val yieldCompounding: YieldCompounding get() = YieldCompounding.ANNUAL
}

/** Lightweight description of a listed option, returned when listing a chain. */
data class OptionSummary(
    /** Exchange id, e.g. MOEX SECID. */
    val symbol: String,
    val displayName: String,
    val type: OptionType,
    val strike: BigDecimal,
    /** The specific underlying contract, e.g. futures SECID "SiU6". */
    val underlyingSymbol: String,
    /** The underlying's family (MOEX ASSETCODE, e.g. "Si") — what a chain is keyed by. */
    val underlyingFamily: String,
    val expiration: Instant?,
    val minStep: BigDecimal,
    val stepPrice: BigDecimal,
    /** Buyer's initial margin per contract (margined options; MOEX IMBUY). */
    val marginBuy: BigDecimal?,
    /** Seller's (uncovered) initial margin per contract (MOEX IMNP). */
    val marginSell: BigDecimal?,
    val exchangeFeePerSide: BigDecimal,
    val exerciseFee: BigDecimal,
    /**
     * Reference premium in points, when the feed carries one (Cboe delayed bid/ask mid).
     * Informational — the card's premium stays typed manually.
     */
    val referencePremium: BigDecimal? = null,
)

/** One underlying that has listed options — a row of the options board. */
data class OptionUnderlying(
    /** The adapter's chain key (MOEX ASSETCODE "Si", Cboe symbol "_SPX"). */
    val family: String,
    val displayName: String,
    /** Board metrics when cheap to compute; null = no counts, the chain loads on demand. */
    val optionCount: Int? = null,
    val expirationCount: Int? = null,
    val nearestExpiration: Instant? = null,
)

/**
 * Optional adapter capability: exchanges that list options. Check with
 * `adapter as? OptionChainProviding`.
 *
 * The board is UNDERLYING-first (list the underlyings, then fetch one chain on demand): MOEX can
 * only fetch its whole board at once (the adapter caches it), while Cboe can only fetch per
 * underlying — this shape serves both.
 */
interface OptionChainProviding {
    /** Underlyings with listed options — the board's rows. */
    suspend fun fetchOptionUnderlyings(): List<OptionUnderlying>

    /** All listed options on one underlying (strikes × types × expirations). */
    suspend fun fetchOptionChain(underlyingAsset: String): List<OptionSummary>

    /**
     * The current price of an option's underlying (live trade, else the settlement/close), in
     * price points. Null when the exchange has no quote. Used to prefill — never overwrite — the
     * manually-editable price field on the option card.
     */
    suspend fun fetchUnderlyingPrice(symbol: String): BigDecimal?
}
