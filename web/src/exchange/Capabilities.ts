import type { Temporal } from 'temporal-polyfill'
import type { BondCashFlow } from '../core/bonds/BondCashFlow'
import type { YieldCompounding } from '../core/bonds/BondMath'
import type { Decimal } from '../core/decimal'
import type { OptionType } from '../core/options/OptionInstrument'

/**
 * Issuer category of a bond, for iconography and (later) filtering. Coarse on purpose — exchanges
 * classify differently; adapters map their native codes onto these three.
 * `GOVERNMENT`: sovereign debt (MOEX: ОФЗ). `REGIONAL`: regional and municipal issues.
 * `CORPORATE`: corporate issues, including exchange-listed programs.
 */
export const BOND_CATEGORIES = ['GOVERNMENT', 'REGIONAL', 'CORPORATE'] as const
export type BondCategory = (typeof BOND_CATEGORIES)[number]

/**
 * Lightweight description of a listed bond, returned when listing the market.
 * The full payment schedule is fetched separately as a `BondSchedule`.
 */
export interface BondSummary {
  /** Exchange id, e.g. MOEX SECID. */
  readonly symbol: string
  readonly isin: string | null
  readonly displayName: string
  /** Current face value per bond (amortized bonds shrink it over time). */
  readonly faceValue: Decimal
  readonly currencyCode: string
  /** Money per coupon payment; null when not published (e.g. an unknown future floater coupon). */
  readonly couponValue: Decimal | null
  /** Annual coupon rate in percent (e.g. 8.15). */
  readonly couponPercent: Decimal | null
  readonly couponPeriodDays: number | null
  readonly nextCouponDate: Temporal.Instant | null
  readonly maturityDate: Temporal.Instant | null
  /** Offer (put) date and its buyback price, when the issue has one. */
  readonly offerDate: Temporal.Instant | null
  readonly buybackPrice: Decimal | null
  /** Accrued coupon (НКД) per bond, when known. */
  readonly accruedInterest: Decimal | null
  /** Listing level (MOEX: 1 = highest reliability tier, 3 = lowest); null when not applicable. */
  readonly listingLevel?: number | null
  /** Issuer category; null when the exchange code didn't map. */
  readonly category?: BondCategory | null
  /** Market price in percent of face (last trade, else weighted average); null when untraded. */
  readonly lastPricePercent?: Decimal | null
  /** Day change of the price in percent; null when unknown. */
  readonly priceChangePercent?: Decimal | null
  /**
   * The yield the exchange quotes at the market price, in percent, to the offer when the bond has one
   * ([yieldToOffer]) else to maturity (MOEX `marketdata_yields.EFFECTIVEYIELD`); null when not quoted.
   */
  readonly yieldPercent?: Decimal | null
  readonly yieldToOffer?: boolean
  /** Macaulay duration in days as the exchange quotes it (MOEX `DURATION`); null when not quoted. */
  readonly durationDays?: number | null
  /** Spread to the government zero-coupon curve in basis points (MOEX `GSPREADBP`); null when not quoted. */
  readonly spreadBp?: number | null
  /** How the coupon is set; null when the exchange doesn't say. */
  readonly couponType?: BondCouponType | null
  /** True when the face is repaid in parts before maturity; null when the exchange doesn't say. */
  readonly isAmortizing?: boolean | null
}

/**
 * `FIXED`: known or fixed-rate coupons. `FLOATING`: tied to a rate (key rate, RUONIA). `INDEXED`: an
 * inflation linker (coupon or face indexed to CPI).
 */
export const BOND_COUPON_TYPES = ['FIXED', 'FLOATING', 'INDEXED'] as const
export type BondCouponType = (typeof BOND_COUPON_TYPES)[number]

/** Who owes a bond: the exchange's own issuer id and the name it publishes. */
export interface BondIssuer {
  readonly id: string
  readonly name: string
}

/**
 * A government zero-coupon yield curve: (term in years, yield in percent) points, ascending by term
 * (MOEX: the ОФЗ G-curve, `engines/stock/zcyc` `yearyields`).
 */
export interface YieldCurve {
  readonly points: readonly { readonly years: number; readonly yieldPercent: number }[]
  /** The trading day the curve is for. */
  readonly date: Temporal.PlainDate | null
}

/**
 * A bond's payment schedule plus what the exchange could NOT tell us: whether some future coupons
 * are still undetermined (floaters/linkers). Yield math over such a schedule is an estimate — the
 * UI must say so.
 */
export interface BondSchedule {
  /** Dated, valued payments per bond (past and future), ready for `BondMath`. */
  readonly flows: BondCashFlow[]
  /** True when the exchange lists coupons whose value is not set yet. */
  readonly hasUndeterminedCoupons: boolean
}

/** A bond's market quote: price in percent of face + day change in percent. */
export interface BondPrice {
  readonly percent: Decimal
  readonly changePercent: Decimal | null
}

/**
 * Optional adapter capability: exchanges with a bond market. Check with `isBondProviding(adapter)`
 * — exchanges without one simply don't implement it, and the feature stays hidden.
 */
export interface BondProviding {
  /** List bonds tradable on this exchange. */
  fetchBonds(): Promise<BondSummary[]>

  /**
   * Current quotes for SPECIFIC bonds — a targeted request (the full market list is orders of
   * magnitude heavier), for watch-list rows and pull-to-refresh.
   */
  fetchBondPrices(symbols: readonly string[]): Promise<Map<string, BondPrice>>

  /**
   * Fresh reference data for one bond (НКД, next coupon, offer) — used to refresh a stale
   * snapshot without refetching the whole market list. Null when no longer listed.
   */
  fetchBond(symbol: string): Promise<BondSummary | null>

  /** Full payment schedule (coupons + amortizations + redemption) per bond. */
  fetchBondSchedule(symbol: string): Promise<BondSchedule>

  /**
   * The yield convention this market quotes in — the card's YTM must match the numbers the
   * trader sees in their terminal (MOEX: effective annual; US Treasuries: semiannual).
   * Kotlin's default is `ANNUAL`.
   */
  readonly yieldCompounding: YieldCompounding

  /**
   * The issuer of each of [symbols] (web only), for the portfolio's concentration. Symbols the
   * exchange doesn't know are absent. Optional: a market without it shows no issuer split.
   */
  fetchBondIssuers?(symbols: readonly string[]): Promise<Map<string, BondIssuer>>

  /** The market's government zero-coupon curve (web only); null when it publishes none. */
  fetchYieldCurve?(): Promise<YieldCurve | null>
}

/** Kotlin `adapter as? BondProviding`. */
export function isBondProviding(value: unknown): value is BondProviding {
  return typeof (value as Partial<BondProviding> | null)?.fetchBondSchedule === 'function'
}

/** Lightweight description of a listed option, returned when listing a chain. */
export interface OptionSummary {
  /** Exchange id, e.g. MOEX SECID. */
  readonly symbol: string
  readonly displayName: string
  readonly type: OptionType
  readonly strike: Decimal
  /** The specific underlying contract, e.g. futures SECID "SiU6". */
  readonly underlyingSymbol: string
  /** The underlying's family (MOEX ASSETCODE, e.g. "Si") — what a chain is keyed by. */
  readonly underlyingFamily: string
  readonly expiration: Temporal.Instant | null
  readonly minStep: Decimal
  readonly stepPrice: Decimal
  /** Buyer's initial margin per contract (margined options; MOEX IMBUY). */
  readonly marginBuy: Decimal | null
  /** Seller's (uncovered) initial margin per contract (MOEX IMNP). */
  readonly marginSell: Decimal | null
  readonly exchangeFeePerSide: Decimal
  readonly exerciseFee: Decimal
  /**
   * Reference premium in points, when the feed carries one (Cboe delayed bid/ask mid).
   * Informational — the card's premium stays typed manually.
   */
  readonly referencePremium?: Decimal | null
}

/** One underlying that has listed options — a row of the options board. */
export interface OptionUnderlying {
  /** The adapter's chain key (MOEX ASSETCODE "Si", Cboe symbol "_SPX"). */
  readonly family: string
  readonly displayName: string
  /** Board metrics when cheap to compute; null = no counts, the chain loads on demand. */
  readonly optionCount?: number | null
  readonly expirationCount?: number | null
  readonly nearestExpiration?: Temporal.Instant | null
}

/**
 * Optional adapter capability: exchanges that list options. Check with
 * `isOptionChainProviding(adapter)`.
 *
 * The board is UNDERLYING-first (list the underlyings, then fetch one chain on demand): MOEX can
 * only fetch its whole board at once (the adapter caches it), while Cboe can only fetch per
 * underlying — this shape serves both.
 */
export interface OptionChainProviding {
  /** Underlyings with listed options — the board's rows. */
  fetchOptionUnderlyings(): Promise<OptionUnderlying[]>

  /** All listed options on one underlying (strikes × types × expirations). */
  fetchOptionChain(underlyingAsset: string): Promise<OptionSummary[]>

  /**
   * The current price of an option's underlying (live trade, else the settlement/close), in
   * price points. Null when the exchange has no quote. Used to prefill — never overwrite — the
   * manually-editable price field on the option card.
   */
  fetchUnderlyingPrice(symbol: string): Promise<Decimal | null>
}

/** Kotlin `adapter as? OptionChainProviding`. */
export function isOptionChainProviding(value: unknown): value is OptionChainProviding {
  return typeof (value as Partial<OptionChainProviding> | null)?.fetchOptionChain === 'function'
}
