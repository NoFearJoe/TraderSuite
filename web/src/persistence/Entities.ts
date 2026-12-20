import { Temporal } from 'temporal-polyfill'
import { type Decimal, ZERO } from '../core/decimal'
import type { ContractSpec } from '../core/ContractSpec'

/*
 * Exchange identity is a raw string (`ExchangeID.rawValue`): this module does not depend on
 * `exchange`, so callers in features do the bridging. Links between entities are by id, not
 * foreign keys: a journal entry outlives a deleted deposit, and deletes cascade in the stores.
 *
 * Entities are readonly values (Kotlin data classes): edit with a spread copy and hand it back
 * through the store's `update`. In IndexedDB decimals are canonical STRINGS and instants epoch
 * milliseconds (see `TraderSuiteDatabase.ts`), so money round-trips exactly. Each entity name is
 * also a factory taking the Kotlin defaults: `BondEntity({ cashFlowsJSON: '…' })`.
 */

/** A UUID string, as Android's `UUID.toString()`. */
export type UUID = string

export function randomUUID(): UUID {
  return crypto.randomUUID()
}

/** Now, at the millisecond precision the database keeps (Room drops sub-millisecond digits too). */
export function nowInstant(): Temporal.Instant {
  return Temporal.Instant.fromEpochMilliseconds(Date.now())
}

/**
 * A watchlist entry tracks an instrument *family* (e.g. "Si") and the currently active front
 * contract, so it can be rolled forward automatically after expiration.
 */
export interface WatchlistEntity {
  readonly id: UUID
  readonly exchangeIDRaw: string
  readonly family: string
  readonly activeSymbol: string
  readonly displayName: string
  /** Expiration of the active contract; drives "expiring soon" + auto-rollover. */
  readonly activeExpiration: Temporal.Instant | null
  /** Artwork supplied by the exchange, if any; the UI shows none otherwise. */
  readonly iconUrl: string | null
  readonly createdAt: Temporal.Instant
  /** Whether the user wants a local notification for this instrument's expiration (unused on the web). */
  readonly notificationEnabled: boolean
  /** Days before expiration to fire the reminder (0 = day of, max 7). */
  readonly notificationLeadDays: number
  /** User-defined position (drag-to-reorder). Lower sorts first; ties: newest first. */
  readonly sortOrder: number
}

export function WatchlistEntity(init: Partial<WatchlistEntity> = {}): WatchlistEntity {
  return {
    id: randomUUID(),
    exchangeIDRaw: '',
    family: '',
    activeSymbol: '',
    displayName: '',
    activeExpiration: null,
    iconUrl: null,
    createdAt: nowInstant(),
    notificationEnabled: false,
    notificationLeadDays: 1,
    sortOrder: 0,
    ...init,
  }
}

/**
 * A saved draft of a calculator's input fields for one instrument. [payload] is an opaque JSON
 * blob owned by the features layer — this module stays agnostic of its shape.
 * Primary key: (exchangeIDRaw, symbol, kindRaw).
 */
export interface CalcDraftEntity {
  readonly exchangeIDRaw: string
  readonly symbol: string
  /** Discriminates the calculator the draft belongs to (e.g. "lot", "averaging"). */
  readonly kindRaw: string
  readonly payload: string
  readonly updatedAt: Temporal.Instant
}

export function CalcDraftEntity(
  init: Pick<CalcDraftEntity, 'exchangeIDRaw' | 'symbol' | 'kindRaw'> & Partial<CalcDraftEntity>,
): CalcDraftEntity {
  return { payload: '', updatedAt: nowInstant(), ...init }
}

/**
 * Lifecycle of a journaled trade. Web (product owner, 2026-11-21): a trade starts PLANNED (not entered
 * yet), goes OPEN ("in progress") and ends CLOSED. A planned trade may jump straight to closed; an
 * open one only closes; a closed one is final. "open" and "closed" keep the apps' raw values.
 */
export type TradeStatus = 'planned' | 'open' | 'closed'
export const TradeStatus = {
  PLANNED: 'planned',
  OPEN: 'open',
  CLOSED: 'closed',
  entries: ['planned', 'open', 'closed'],
  /** Not closed yet: counts on the planning screen and blocks a duplicate save. */
  active: ['planned', 'open'],
  /** The statuses a trade in [status] may move to. */
  next(status: TradeStatus): readonly TradeStatus[] {
    switch (status) {
      case 'planned': return ['open', 'closed']
      case 'open': return ['closed']
      case 'closed': return []
    }
  },
} as const

/**
 * A take-profit level: a price and the lots closed there. Null lots = "split the rest evenly" between
 * the levels without a number (see `TakeProfits.allocate`).
 */
export interface TakeProfitLevel {
  readonly price: Decimal
  readonly lots: number | null
}

/**
 * A part of a trade closed at once (web, product owner 2026-11-22): a trade may be completed in several
 * steps. [price] and [profit] are null when the exit price was left blank (no result booked).
 */
export interface TradeExit {
  readonly lots: number
  readonly price: Decimal | null
  /** Signed money result for these lots, commission included. */
  readonly profit: Decimal | null
  readonly closedAt: Temporal.Instant
}

/**
 * One journal entry: the trade plan captured from the lot calculator plus the outcome once closed.
 * The contract's math parameters are snapshotted at save time so closing works offline and is
 * unaffected by later spec changes or contract rollover.
 */
export interface TradeEntity {
  readonly id: UUID
  readonly exchangeIDRaw: string
  readonly family: string
  readonly symbol: string
  readonly depositID: UUID | null
  readonly currencyCode: string
  /** `TradeDirection` as "long" / "short". */
  readonly directionRaw: string
  readonly entryPrice: Decimal
  readonly stopPrice: Decimal
  readonly lots: number
  /** Risk fraction used for sizing (0.02 = 2%). */
  readonly riskPercent: Decimal
  /** Money at risk at the stop for the whole position, commission included. */
  readonly plannedRisk: Decimal
  readonly minStep: Decimal
  readonly stepPrice: Decimal
  readonly commissionRoundTripPerLot: Decimal
  readonly statusRaw: string
  readonly openedAt: Temporal.Instant
  readonly closedAt: Temporal.Instant | null
  readonly exitPrice: Decimal | null
  /** Signed money result, commission included. Set when the trade is closed. */
  readonly profit: Decimal | null
  readonly notes: string
  /** Canonical identity of the plan, used for duplicate detection: see `TradeEntity.planKey`. */
  readonly planKey: string
  /** Web: the take-profit levels, nearest first as typed. Empty = none. */
  readonly takeProfits: readonly TakeProfitLevel[]
  /** Web: initial margin (ГО) per lot, snapshotted at save time like the tick values. */
  readonly initialMargin: Decimal
  /** Web: hidden on the planning screen, so the trade is left out of its totals. */
  readonly isHidden: boolean
  /**
   * Web: the stop of a trade in progress was moved to the entry price (product owner, 2026-11-23), so
   * the lots held risk only the commission. [stopPrice] keeps the stop as planned, the unit of the R.
   * Counts only while the trade is OPEN (`TradeEntity.atBreakeven`).
   */
  readonly stopAtBreakeven: boolean
  /**
   * Web: the parts closed so far, oldest first. [lots] stays the whole position; what is still held is
   * `TradeEntity.remainingLots`. The trade is CLOSED once they cover every lot; then [exitPrice] is
   * their lots-weighted average and [profit] their sum (both null if any part has no result). A trade
   * closed before partial exits has none.
   */
  readonly exits: readonly TradeExit[]
}

export function TradeEntity(init: Partial<TradeEntity> = {}): TradeEntity {
  return {
    id: randomUUID(),
    exchangeIDRaw: '',
    family: '',
    symbol: '',
    depositID: null,
    currencyCode: '',
    directionRaw: 'long',
    entryPrice: ZERO,
    stopPrice: ZERO,
    lots: 0,
    riskPercent: ZERO,
    plannedRisk: ZERO,
    minStep: ZERO,
    stepPrice: ZERO,
    commissionRoundTripPerLot: ZERO,
    statusRaw: TradeStatus.OPEN,
    openedAt: nowInstant(),
    closedAt: null,
    exitPrice: null,
    profit: null,
    notes: '',
    planKey: '',
    takeProfits: [],
    initialMargin: ZERO,
    isHidden: false,
    stopAtBreakeven: false,
    exits: [],
    ...init,
  }
}

/**
 * The `planKey` value for a trade plan (symbol|direction|entry|stop). Prices are normalized, so
 * 85000 and 85000.0 are the same plan. decimal.js keeps no scale, so its plain `toString()` (no
 * exponent: see `decimal.ts`) already is Android's `stripTrailingZeros().toPlainString()`.
 */
TradeEntity.planKey = (args: {
  symbol: string
  directionRaw: string
  entryPrice: Decimal
  stopPrice: Decimal
}): string => `${args.symbol}|${args.directionRaw}|${canonicalText(args.entryPrice)}|${canonicalText(args.stopPrice)}`

TradeEntity.status = (trade: TradeEntity): TradeStatus =>
  TradeStatus.entries.find((s) => s === trade.statusRaw) ?? TradeStatus.OPEN

TradeEntity.isOpen = (trade: TradeEntity): boolean => TradeEntity.status(trade) === TradeStatus.OPEN

/** Lots closed by partial exits so far. */
TradeEntity.closedLots = (trade: TradeEntity): number => trade.exits.reduce((sum, it) => sum + it.lots, 0)

/** Lots still held: the position less its exits; 0 once closed. */
TradeEntity.remainingLots = (trade: TradeEntity): number =>
  TradeEntity.status(trade) === TradeStatus.CLOSED ? 0 : Math.max(0, trade.lots - TradeEntity.closedLots(trade))

/** In progress with the stop moved to the entry price: the lots held risk only the commission. */
TradeEntity.atBreakeven = (trade: TradeEntity): boolean => trade.stopAtBreakeven && TradeEntity.isOpen(trade)

/** Planned or open: not closed yet. */
TradeEntity.isActive = (trade: TradeEntity): boolean => TradeEntity.status(trade) !== TradeStatus.CLOSED

/** The canonical decimal text used in keys and in the database: plain digits, no trailing zeros. */
export function canonicalText(value: Decimal): string {
  return value.isZero() ? '0' : value.toString()
}

/**
 * A bond the user tracks: one row, two independent roles (see `BondStore`). [isFavorite] puts it on
 * the watch list of the bonds tab; a `BondPositionEntity` with its symbol makes it a portfolio
 * position, with this row as the reference/schedule cache. A row with neither role gets purged.
 */
export interface BondEntity {
  readonly id: UUID
  readonly exchangeIDRaw: string
  /** Exchange id, e.g. MOEX SECID. */
  readonly symbol: string
  readonly isin: string
  readonly displayName: string
  readonly currencyCode: string
  readonly faceValue: Decimal
  /** Money per coupon payment; null when the exchange doesn't publish it. */
  readonly couponValue: Decimal | null
  /** Annual coupon rate in percent (e.g. 8.15). */
  readonly couponPercent: Decimal | null
  /** Coupon period in days; 0 = unknown. */
  readonly couponPeriodDays: number
  readonly nextCouponDate: Temporal.Instant | null
  readonly maturityDate: Temporal.Instant | null
  readonly offerDate: Temporal.Instant | null
  readonly buybackPrice: Decimal | null
  /** Accrued coupon (НКД) per bond as published at add/refresh time. */
  readonly accruedInterest: Decimal | null
  /** Exchange listing level (MOEX: 1 = top reliability tier); 0 = unknown. */
  readonly listingLevel: number
  /** `BondCategory` as a raw string; "" = unknown. */
  readonly categoryRaw: string
  readonly isFavorite: boolean
  /** JSON-encoded payment schedule; see `cashFlows()` / `withCashFlows()` in `BondStore.ts`. */
  readonly cashFlowsJSON: string
  /** When the cached schedule was last fetched; null = never. */
  readonly flowsUpdatedAt: Temporal.Instant | null
  /** True when the schedule has future coupons not set yet (floaters): yields are estimates. */
  readonly hasUndeterminedCoupons: boolean
  /** When the snapshot fields were fetched: НКД grows daily, stale ones must be recomputed. */
  readonly snapshotUpdatedAt: Temporal.Instant
  readonly createdAt: Temporal.Instant
  /** User-defined position (drag-to-reorder), matching `WatchlistEntity`. */
  readonly sortOrder: number
  /** Web: the issuer's exchange id and published name; "" = not fetched yet. */
  readonly issuerID: string
  readonly issuerName: string
  /** Web: `BondCouponType` as a raw string; "" = unknown. */
  readonly couponTypeRaw: string
}

export function BondEntity(init: Partial<BondEntity> = {}): BondEntity {
  return {
    id: randomUUID(),
    exchangeIDRaw: '',
    symbol: '',
    isin: '',
    displayName: '',
    currencyCode: '',
    faceValue: ZERO,
    couponValue: null,
    couponPercent: null,
    couponPeriodDays: 0,
    nextCouponDate: null,
    maturityDate: null,
    offerDate: null,
    buybackPrice: null,
    accruedInterest: null,
    listingLevel: 0,
    categoryRaw: '',
    isFavorite: true,
    cashFlowsJSON: '',
    flowsUpdatedAt: null,
    hasUndeterminedCoupons: false,
    snapshotUpdatedAt: nowInstant(),
    createdAt: nowInstant(),
    sortOrder: 0,
    issuerID: '',
    issuerName: '',
    couponTypeRaw: '',
    ...init,
  }
}

/** A named bond portfolio. Positions reference it by [id]. */
export interface BondPortfolioEntity {
  readonly id: UUID
  readonly exchangeIDRaw: string
  readonly name: string
  /** True for a portfolio created by strategy: its positions change ONLY through the strategy. */
  readonly isStrategyManaged: boolean
  readonly createdAt: Temporal.Instant
}

export function BondPortfolioEntity(init: Partial<BondPortfolioEntity> = {}): BondPortfolioEntity {
  return { id: randomUUID(), exchangeIDRaw: '', name: '', isStrategyManaged: false, createdAt: nowInstant(), ...init }
}

/**
 * One position inside a portfolio: a bond by symbol (the schedule/snapshot cache lives on
 * `BondEntity`) with a quantity and an optional purchase price.
 */
export interface BondPositionEntity {
  readonly id: UUID
  readonly portfolioID: UUID
  readonly exchangeIDRaw: string
  readonly symbol: string
  /** Snapshot for display; the full reference data is on `BondEntity`. */
  readonly displayName: string
  readonly quantity: number
  /** What the user paid per bond; 0 = not entered. */
  readonly purchasePricePerBond: Decimal
  readonly createdAt: Temporal.Instant
  /** Web: when the bonds were bought (taxes: ЛДВ); null = [createdAt]. */
  readonly purchaseDate: Temporal.Instant | null
}

export function BondPositionEntity(init: Partial<BondPositionEntity> = {}): BondPositionEntity {
  return {
    id: randomUUID(),
    portfolioID: randomUUID(),
    exchangeIDRaw: '',
    symbol: '',
    displayName: '',
    quantity: 0,
    purchasePricePerBond: ZERO,
    createdAt: nowInstant(),
    purchaseDate: null,
    ...init,
  }
}

/**
 * A saved bond ladder: a budget spread over rungs spaced [stepMonths] apart from [startDate]. Which
 * bonds sit on which rung is a feature-owned JSON payload ([rungsJSON]) never decoded here.
 */
export interface BondLadderEntity {
  readonly id: UUID
  readonly exchangeIDRaw: string
  /** The portfolio this ladder belongs to (one ladder per portfolio). */
  readonly portfolioID: UUID | null
  readonly name: string
  readonly budget: Decimal
  /** Anchor of the rung grid; rung i matures near startDate + stepMonths·(i+1). */
  readonly startDate: Temporal.Instant
  readonly stepMonths: number
  readonly rungCount: number
  readonly rungsJSON: string
  readonly createdAt: Temporal.Instant
}

export function BondLadderEntity(init: Partial<BondLadderEntity> = {}): BondLadderEntity {
  return {
    id: randomUUID(),
    exchangeIDRaw: '',
    portfolioID: null,
    name: '',
    budget: ZERO,
    startDate: nowInstant(),
    stepMonths: 6,
    rungCount: 10,
    rungsJSON: '',
    createdAt: nowInstant(),
    ...init,
  }
}

/**
 * A saved bond-portfolio strategy other than the ladder (bullet, barbell, monthly coupon income —
 * discriminated by [kindRaw]), one per kind per portfolio. [payloadJSON] is feature-owned.
 */
export interface BondStrategyEntity {
  readonly id: UUID
  readonly exchangeIDRaw: string
  readonly portfolioID: UUID | null
  readonly kindRaw: string
  readonly name: string
  readonly budget: Decimal
  readonly payloadJSON: string
  readonly createdAt: Temporal.Instant
  readonly updatedAt: Temporal.Instant
}

export function BondStrategyEntity(init: Partial<BondStrategyEntity> = {}): BondStrategyEntity {
  return {
    id: randomUUID(),
    exchangeIDRaw: '',
    portfolioID: null,
    kindRaw: '',
    name: '',
    budget: ZERO,
    payloadJSON: '',
    createdAt: nowInstant(),
    updatedAt: nowInstant(),
    ...init,
  }
}

/** A saved multi-leg option strategy on one underlying family. [legsJSON] is feature-owned. */
export interface OptionStrategyEntity {
  readonly id: UUID
  readonly exchangeIDRaw: string
  /** The underlying family the strategy is built on (MOEX ASSETCODE, e.g. "Si"). */
  readonly underlyingFamily: string
  readonly name: string
  readonly legsJSON: string
  readonly createdAt: Temporal.Instant
  readonly updatedAt: Temporal.Instant
}

export function OptionStrategyEntity(init: Partial<OptionStrategyEntity> = {}): OptionStrategyEntity {
  return {
    id: randomUUID(),
    exchangeIDRaw: '',
    underlyingFamily: '',
    name: '',
    legsJSON: '',
    createdAt: nowInstant(),
    updatedAt: nowInstant(),
    ...init,
  }
}

/** Cached contract specification fetched from an exchange adapter. Primary key: (exchangeIDRaw, symbol). */
export interface CachedSpecEntity {
  readonly symbol: string
  readonly exchangeIDRaw: string
  readonly minStep: Decimal
  readonly stepPrice: Decimal
  readonly initialMargin: Decimal
  readonly exchangeFeePerSide: Decimal
  readonly isPerpetual: boolean
  /** Null for perpetual contracts. */
  readonly expiration: Temporal.Instant | null
  readonly updatedAt: Temporal.Instant
}

export function CachedSpecEntity(
  init: Pick<CachedSpecEntity, 'symbol' | 'exchangeIDRaw'> & Partial<CachedSpecEntity>,
): CachedSpecEntity {
  return {
    minStep: ZERO,
    stepPrice: ZERO,
    initialMargin: ZERO,
    exchangeFeePerSide: ZERO,
    isPerpetual: false,
    expiration: null,
    updatedAt: nowInstant(),
    ...init,
  }
}

/** Map a cached entity to the calculation-layer value type. */
CachedSpecEntity.asContractSpec = (entity: CachedSpecEntity): ContractSpec => ({
  symbol: entity.symbol,
  minStep: entity.minStep,
  stepPrice: entity.stepPrice,
  initialMargin: entity.initialMargin,
  exchangeFeePerSide: entity.exchangeFeePerSide,
})
