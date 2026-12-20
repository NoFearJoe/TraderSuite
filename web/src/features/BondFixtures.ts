/** Test fixtures for the bonds tab's view models (Android `BondFixtures.kt` + the bond helpers of `TestSupport.kt`). */
import { Temporal } from 'temporal-polyfill'
import type { BondCashFlow } from '../core/bonds/BondCashFlow'
import type { YieldCompounding } from '../core/bonds/BondMath'
import { type Decimal, d } from '../core/decimal'
import type { BondPrice, BondProviding, BondSchedule, BondSummary } from '../exchange/Capabilities'
import { ExchangeError, type ExchangeAdapter, type ExchangeID } from '../exchange/ExchangeTypes'

export function at(seconds: number): Temporal.Instant {
  return Temporal.Instant.fromEpochMilliseconds(seconds * 1000)
}

/** Midnight of a Moscow calendar day. */
export function mskDay(year: number, month: number, day: number): Temporal.Instant {
  return Temporal.PlainDate.from({ year, month, day }).toZonedDateTime({ timeZone: 'Europe/Moscow' }).toInstant()
}

/** A MOEX-like adapter with a fixed bond list and schedules. */
export class FakeBondAdapter implements ExchangeAdapter, BondProviding {
  readonly exchangeID: ExchangeID = 'MOEX'
  readonly list: BondSummary[]
  readonly flowsBySymbol: Map<string, BondCashFlow[]>
  /** Symbols whose schedule reports not-yet-determined coupons (floaters). */
  readonly undeterminedSymbols: Set<string>
  readonly yieldCompounding: YieldCompounding
  listFetches = 0

  constructor(args: {
    list?: BondSummary[]
    flowsBySymbol?: Record<string, BondCashFlow[]>
    undeterminedSymbols?: string[]
    yieldCompounding?: YieldCompounding
  } = {}) {
    this.list = args.list ?? []
    this.flowsBySymbol = new Map(Object.entries(args.flowsBySymbol ?? {}))
    this.undeterminedSymbols = new Set(args.undeterminedSymbols ?? [])
    this.yieldCompounding = args.yieldCompounding ?? 'ANNUAL'
  }

  async fetchInstruments() { return [] }
  async fetchSpec(symbol: string): Promise<never> { throw ExchangeError.instrumentNotFound(symbol) }
  async resolveFrontContract(family: string): Promise<never> { throw ExchangeError.instrumentNotFound(family) }

  async fetchBonds(): Promise<BondSummary[]> {
    this.listFetches += 1
    return this.list
  }

  async fetchBondPrices(symbols: readonly string[]): Promise<Map<string, BondPrice>> {
    const prices = new Map<string, BondPrice>()
    for (const bond of this.list) {
      if (symbols.includes(bond.symbol) && bond.lastPricePercent != null) {
        prices.set(bond.symbol, { percent: bond.lastPricePercent, changePercent: bond.priceChangePercent ?? null })
      }
    }
    return prices
  }

  async fetchBond(symbol: string): Promise<BondSummary | null> {
    return this.list.find((b) => b.symbol === symbol) ?? null
  }

  async fetchBondSchedule(symbol: string): Promise<BondSchedule> {
    return { flows: this.flowsBySymbol.get(symbol) ?? [], hasUndeterminedCoupons: this.undeterminedSymbols.has(symbol) }
  }
}

/** Kotlin `bondSummary(...)` with its defaults; `undefined` keeps a default, `null` clears a field. */
export function bondSummary(
  symbol = 'SU26238RMFS4',
  name = 'ОФЗ 26238',
  isin: string | null = 'RU000A1038V6',
  overrides: {
    faceValue?: Decimal
    couponValue?: Decimal | null
    couponPercent?: Decimal | null
    couponPeriodDays?: number | null
    nextCoupon?: Temporal.Instant | null
    maturity?: Temporal.Instant | null
    accrued?: Decimal | null
    listingLevel?: number | null
    lastPricePercent?: Decimal | null
    priceChangePercent?: Decimal | null
  } = {},
): BondSummary {
  const pick = <K extends keyof typeof overrides>(key: K, fallback: (typeof overrides)[K]) =>
    key in overrides ? overrides[key] : fallback
  return {
    symbol,
    isin,
    displayName: name,
    faceValue: overrides.faceValue ?? d('1000'),
    currencyCode: 'RUB',
    couponValue: pick('couponValue', d('35.4')) ?? null,
    couponPercent: pick('couponPercent', d('7.1')) ?? null,
    couponPeriodDays: pick('couponPeriodDays', 182) ?? null,
    nextCouponDate: pick('nextCoupon', at(1_790_000_000)) ?? null,
    maturityDate: pick('maturity', at(2_250_000_000)) ?? null,
    offerDate: null,
    buybackPrice: null,
    accruedInterest: pick('accrued', d('17.7')) ?? null,
    listingLevel: pick('listingLevel', 1) ?? null,
    category: 'GOVERNMENT',
    lastPricePercent: overrides.lastPricePercent ?? null,
    priceChangePercent: overrides.priceChangePercent ?? null,
  }
}

export function coupon(date: Temporal.Instant, amount: string): BondCashFlow {
  return { date, amount: d(amount), kind: 'COUPON' }
}

export function principal(date: Temporal.Instant, amount: string): BondCashFlow {
  return { date, amount: d(amount), kind: 'PRINCIPAL' }
}

/** Flows as comparable plain values (Temporal/Decimal don't deep-equal). */
export function flowValues(flows: readonly BondCashFlow[] | undefined): unknown[] | undefined {
  return flows?.map((f) => [f.date.epochMilliseconds, f.amount.toString(), f.kind, f.isEstimated ?? false])
}
