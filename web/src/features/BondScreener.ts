import { Temporal } from 'temporal-polyfill'
import type { BondCashFlow } from '../core/bonds/BondCashFlow'
import { PortfolioAnalytics, type PositionMetrics } from '../core/bonds/PortfolioAnalytics'
import { PortfolioTax } from '../core/bonds/PortfolioTax'
import { d } from '../core/decimal'
import {
  BOND_CATEGORIES, BOND_COUPON_TYPES, type BondCategory, type BondIssuer, type BondSummary,
} from '../exchange/Capabilities'
import type { ExchangeRegistry } from '../exchange/ExchangeRegistry'
import { ExchangeID } from '../exchange/ExchangeTypes'
import type { KeyValueStore } from '../persistence/KeyValueStore'
import { Observable } from '../ui/Observable'
import { candidatePosition } from './AnalyticsPositions'
import { BondMarketList, isExchangeError, matchesBond, nameCollator } from './Bonds'
import { parseDecimal } from './Formatting'
import { UiText } from './ui/Common'

const YEAR_MS = 365 * 86_400_000

/** Include, leave out, or keep only the bonds with a feature (amortization, an offer). */
export const TRI_STATES = ['ANY', 'EXCLUDE', 'ONLY'] as const
export type TriState = (typeof TRI_STATES)[number]

/** `UNKNOWN`: the exchange doesn't say how the coupon is set. */
export const SCREENER_COUPON_TYPES = [...BOND_COUPON_TYPES, 'UNKNOWN'] as const
export type ScreenerCouponType = (typeof SCREENER_COUPON_TYPES)[number]

export const SCREENER_SORTS = ['YIELD', 'SPREAD', 'DURATION', 'MATURITY', 'COUPON', 'NAME'] as const
export type ScreenerSort = (typeof SCREENER_SORTS)[number]

/** The screener's filters as typed (texts stay texts so a half-typed number survives). */
export interface ScreenerFilters {
  readonly query: string
  readonly categories: readonly BondCategory[]
  readonly couponTypes: readonly ScreenerCouponType[]
  readonly currency: string
  readonly amortizing: TriState
  readonly offer: TriState
  readonly minYears: string
  readonly maxYears: string
  readonly minYield: string
  readonly maxYield: string
  readonly maxDuration: string
  /** The lowest listing tier accepted (1 = only the top); 0 = any. */
  readonly maxListingLevel: number
  readonly sort: ScreenerSort
  readonly ascending: boolean
}

export const ScreenerFilters = {
  DEFAULT: {
    query: '',
    categories: [...BOND_CATEGORIES],
    couponTypes: [...SCREENER_COUPON_TYPES],
    currency: '',
    amortizing: 'ANY',
    offer: 'ANY',
    minYears: '',
    maxYears: '',
    minYield: '',
    maxYield: '',
    maxDuration: '',
    maxListingLevel: 0,
    sort: 'YIELD',
    ascending: false,
  } as ScreenerFilters,

  key(exchange: ExchangeID): string {
    return `bonds.screener.${ExchangeID.info(exchange).rawValue}`
  },

  load(preferences: KeyValueStore, exchange: ExchangeID): ScreenerFilters {
    try {
      const raw = JSON.parse(preferences.getString(ScreenerFilters.key(exchange)) ?? '{}') as Partial<ScreenerFilters>
      const base = ScreenerFilters.DEFAULT
      const text = (value: unknown, fallback: string) => (typeof value === 'string' ? value : fallback)
      const oneOf = <T extends string>(value: unknown, all: readonly T[], fallback: T) => (all.includes(value as T) ? (value as T) : fallback)
      const someOf = <T extends string>(value: unknown, all: readonly T[], fallback: readonly T[]) =>
        Array.isArray(value) ? all.filter((it) => value.includes(it)) : fallback
      return {
        query: text(raw.query, base.query),
        categories: someOf(raw.categories, BOND_CATEGORIES, base.categories),
        couponTypes: someOf(raw.couponTypes, SCREENER_COUPON_TYPES, base.couponTypes),
        currency: text(raw.currency, base.currency),
        amortizing: oneOf(raw.amortizing, TRI_STATES, base.amortizing),
        offer: oneOf(raw.offer, TRI_STATES, base.offer),
        minYears: text(raw.minYears, ''),
        maxYears: text(raw.maxYears, ''),
        minYield: text(raw.minYield, ''),
        maxYield: text(raw.maxYield, ''),
        maxDuration: text(raw.maxDuration, ''),
        maxListingLevel: [0, 1, 2, 3].includes(raw.maxListingLevel as number) ? (raw.maxListingLevel as number) : 0,
        sort: oneOf(raw.sort, SCREENER_SORTS, base.sort),
        ascending: typeof raw.ascending === 'boolean' ? raw.ascending : base.ascending,
      }
    } catch {
      return ScreenerFilters.DEFAULT
    }
  },

  /** How many filters narrow the list (the sort doesn't count). */
  activeCount(filters: ScreenerFilters): number {
    const base = ScreenerFilters.DEFAULT
    let count = 0
    if (filters.query.trim()) count++
    if (filters.categories.length !== base.categories.length) count++
    if (filters.couponTypes.length !== base.couponTypes.length) count++
    if (filters.currency) count++
    if (filters.amortizing !== 'ANY') count++
    if (filters.offer !== 'ANY') count++
    if (filters.minYears.trim() || filters.maxYears.trim()) count++
    if (filters.minYield.trim() || filters.maxYield.trim()) count++
    if (filters.maxDuration.trim()) count++
    if (filters.maxListingLevel > 0) count++
    return count
  },
}

/** Years from [now] to the date the bond is valued to: the offer when it has one, else maturity. */
export function yearsToRedemption(bond: BondSummary, now: Temporal.Instant): number | null {
  const date = bond.offerDate && bond.offerDate.epochNanoseconds > now.epochNanoseconds ? bond.offerDate : bond.maturityDate
  return date ? (date.epochMilliseconds - now.epochMilliseconds) / YEAR_MS : null
}

const number = (text: string): number | null => {
  const parsed = parseDecimal(text)
  return parsed == null ? null : parsed.toNumber()
}

function tri(state: TriState, has: boolean | null | undefined): boolean {
  if (state === 'ANY') return true
  return state === 'ONLY' ? has === true : has !== true
}

/** Pure filter + sort over the exchange's market list. */
export const BondScreener = {
  apply(list: readonly BondSummary[], filters: ScreenerFilters, now: Temporal.Instant): BondSummary[] {
    const query = filters.query.trim().toLowerCase()
    const minYears = number(filters.minYears)
    const maxYears = number(filters.maxYears)
    const minYield = number(filters.minYield)
    const maxYield = number(filters.maxYield)
    const maxDuration = number(filters.maxDuration)
    const categories = new Set(filters.categories)
    const couponTypes = new Set(filters.couponTypes)
    const allCategories = categories.size === BOND_CATEGORIES.length
    const allCouponTypes = couponTypes.size === SCREENER_COUPON_TYPES.length
    const result = list.filter((bond) => {
      // Matured bonds linger in lists for a few days: never interesting.
      if (bond.maturityDate && bond.maturityDate.epochNanoseconds <= now.epochNanoseconds) return false
      if (query && !matchesBond(bond, query)) return false
      if (!allCategories && !(bond.category && categories.has(bond.category))) return false
      if (!allCouponTypes && !couponTypes.has(bond.couponType ?? 'UNKNOWN')) return false
      if (filters.currency && bond.currencyCode !== filters.currency) return false
      if (!tri(filters.amortizing, bond.isAmortizing)) return false
      const hasOffer = bond.offerDate != null && bond.offerDate.epochNanoseconds > now.epochNanoseconds
      if (!tri(filters.offer, hasOffer)) return false
      if (minYears != null || maxYears != null) {
        const years = yearsToRedemption(bond, now)
        if (years == null) return false
        if (minYears != null && years < minYears) return false
        if (maxYears != null && years > maxYears) return false
      }
      if (minYield != null || maxYield != null) {
        const y = bond.yieldPercent?.toNumber()
        if (y == null) return false
        if (minYield != null && y < minYield) return false
        if (maxYield != null && y > maxYield) return false
      }
      if (maxDuration != null) {
        if (bond.durationDays == null || bond.durationDays / 365 > maxDuration) return false
      }
      if (filters.maxListingLevel > 0 && !(bond.listingLevel != null && bond.listingLevel <= filters.maxListingLevel)) return false
      return true
    })
    return BondScreener.sort(result, filters.sort, filters.ascending, now)
  },

  /** Unknown values sink to the bottom either way; ties by name. */
  sort(list: readonly BondSummary[], sort: ScreenerSort, ascending: boolean, now: Temporal.Instant): BondSummary[] {
    const collator = nameCollator()
    const key: (b: BondSummary) => number | null = {
      YIELD: (b: BondSummary) => b.yieldPercent?.toNumber() ?? null,
      SPREAD: (b: BondSummary) => b.spreadBp ?? null,
      DURATION: (b: BondSummary) => b.durationDays ?? null,
      MATURITY: (b: BondSummary) => yearsToRedemption(b, now),
      COUPON: (b: BondSummary) => b.couponPercent?.toNumber() ?? null,
      NAME: () => 0,
    }[sort]
    return [...list].sort((a, b) => {
      if (sort !== 'NAME') {
        const l = key(a)
        const r = key(b)
        if (l != null && r == null) return -1
        if (l == null && r != null) return 1
        if (l != null && r != null && l !== r) return ascending ? l - r : r - l
      }
      const byName = collator.compare(a.displayName, b.displayName)
      return sort === 'NAME' && !ascending ? -byName : byName
    })
  },

  /** The currencies the list has, most common first. */
  currencies(list: readonly BondSummary[]): string[] {
    const counts = new Map<string, number>()
    for (const bond of list) counts.set(bond.currencyCode, (counts.get(bond.currencyCode) ?? 0) + 1)
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([code]) => code)
  },

  /** True when the market quotes yields (MOEX): the yield filters and columns show only then. */
  hasQuotedYields(list: readonly BondSummary[]): boolean {
    return list.some((b) => b.yieldPercent != null)
  },
}

/** The screener screen: the market list once per session, the filters kept per exchange. */
export class BondScreenerViewModel extends Observable {
  private readonly registry: ExchangeRegistry
  private readonly preferences: KeyValueStore
  readonly exchange: ExchangeID

  list: BondSummary[] = []
  results: BondSummary[] = []
  filters: ScreenerFilters
  isLoading = false
  isLoaded = false
  errorMessage: UiText | null = null

  constructor(registry: ExchangeRegistry, preferences: KeyValueStore, exchange: ExchangeID) {
    super()
    this.registry = registry
    this.preferences = preferences
    this.exchange = exchange
    this.filters = ScreenerFilters.load(preferences, exchange)
  }

  async load(now: Temporal.Instant = Temporal.Now.instant()): Promise<void> {
    this.list = await new BondMarketList(this.registry, this.exchange).load(
      (loading) => { this.isLoading = loading; this.changed() },
      (error) => { this.errorMessage = error; this.changed() },
    )
    this.isLoaded = true
    // An exchange that quotes no yields (Bunds, Treasuries) can't sort by them: by term instead, unsaved.
    const quotedOnly: readonly ScreenerSort[] = ['YIELD', 'SPREAD', 'DURATION']
    if (quotedOnly.includes(this.filters.sort) && !BondScreener.hasQuotedYields(this.list)) {
      this.filters = { ...this.filters, sort: 'MATURITY', ascending: true }
    }
    this.apply(now)
  }

  update(change: Partial<ScreenerFilters>, now: Temporal.Instant = Temporal.Now.instant()): void {
    this.filters = { ...this.filters, ...change }
    this.preferences.putString(ScreenerFilters.key(this.exchange), JSON.stringify(this.filters))
    this.apply(now)
  }

  reset(now: Temporal.Instant = Temporal.Now.instant()): void {
    this.filters = { ...ScreenerFilters.DEFAULT, sort: this.filters.sort, ascending: this.filters.ascending }
    this.preferences.putString(ScreenerFilters.key(this.exchange), null)
    this.apply(now)
  }

  /** Picking the active sort again flips it; a new one starts in its natural direction. */
  sortBy(sort: ScreenerSort, now: Temporal.Instant = Temporal.Now.instant()): void {
    const ascending = sort === this.filters.sort ? !this.filters.ascending : sort === 'MATURITY' || sort === 'DURATION' || sort === 'NAME'
    this.update({ sort, ascending }, now)
  }

  private apply(now: Temporal.Instant): void {
    this.results = BondScreener.apply(this.list, this.filters, now)
    this.changed()
  }
}

/** One bond's column on the compare screen. */
export interface CompareColumn {
  readonly summary: BondSummary
  readonly issuer: BondIssuer | null
  /** Model figures for one bond at the market price; null until the schedule is loaded or without one. */
  readonly metrics: PositionMetrics | null
  /** The yield after 13 % НДФЛ on a brokerage account, bought today (fraction). */
  readonly netYield: number | null
  /** Price change if rates rise by 1 percentage point, as a share of the price. */
  readonly shockUp: number | null
  readonly nextCoupon: Temporal.Instant | null
  readonly couponsPerYear: number | null
  readonly failed: boolean
}

export const MAX_COMPARED = 3

/** The compare screen: up to three bonds side by side, from the URL's symbols. */
export class BondCompareViewModel extends Observable {
  private readonly registry: ExchangeRegistry
  readonly exchange: ExchangeID

  columns: CompareColumn[] = []
  /** Symbols the exchange doesn't list. */
  unknown: string[] = []
  isLoading = false
  errorMessage: UiText | null = null
  /** Search over the market list for the "add a bond" picker. */
  list: BondSummary[] = []

  constructor(registry: ExchangeRegistry, exchange: ExchangeID) {
    super()
    this.registry = registry
    this.exchange = exchange
  }

  async load(symbols: readonly string[], now: Temporal.Instant = Temporal.Now.instant()): Promise<void> {
    const wanted = [...new Set(symbols)].slice(0, MAX_COMPARED)
    this.list = await new BondMarketList(this.registry, this.exchange).load(
      (loading) => { this.isLoading = loading; this.changed() },
      (error) => { this.errorMessage = error; this.changed() },
    )
    const provider = this.registry.bondProvider(this.exchange)
    const summaries = wanted.map((s) => this.list.find((b) => b.symbol === s) ?? null)
    this.unknown = wanted.filter((_, i) => summaries[i] == null)
    const known = summaries.filter((s): s is BondSummary => s != null)
    this.isLoading = true
    this.changed()
    const issuers = provider?.fetchBondIssuers
      ? await provider.fetchBondIssuers(known.map((s) => s.symbol)).catch(() => new Map<string, BondIssuer>())
      : new Map<string, BondIssuer>()
    const columns = await Promise.all(known.map(async (summary) => {
      let flows: BondCashFlow[] | null = null
      try {
        flows = provider ? (await provider.fetchBondSchedule(summary.symbol)).flows : null
      } catch (error) {
        if (!isExchangeError(error)) throw error
      }
      return compareColumn(summary, issuers.get(summary.symbol) ?? null, flows, provider?.yieldCompounding ?? 'ANNUAL', now)
    }))
    this.columns = columns
    this.isLoading = false
    this.changed()
  }

  /** Market list rows matching a query, not already compared. */
  search(query: string, current: readonly string[]): BondSummary[] {
    const q = query.trim().toLowerCase()
    if (!q) return []
    return this.list.filter((b) => !current.includes(b.symbol) && matchesBond(b, q)).slice(0, 50)
  }
}

export function compareColumn(
  summary: BondSummary,
  issuer: BondIssuer | null,
  flows: readonly BondCashFlow[] | null,
  compounding: 'ANNUAL' | 'SEMIANNUAL',
  now: Temporal.Instant,
): CompareColumn {
  const nextCoupon = flows?.find((f) => f.kind === 'COUPON' && f.date.epochNanoseconds > now.epochNanoseconds)?.date ?? summary.nextCouponDate
  const period = summary.couponPeriodDays
  const couponsPerYear = period != null && period > 0 ? Math.round(365 / period) : null
  if (!flows || flows.length === 0) {
    return { summary, issuer, metrics: null, netYield: null, shockUp: null, nextCoupon, couponsPerYear, failed: flows == null }
  }
  const position = candidatePosition({ summary, flows, issuer, quantity: 1, price: null, now })
  const metrics = PortfolioAnalytics.metrics(position, now, compounding)
  const tax = PortfolioTax.calculate({ metrics: [metrics], settings: { account: 'BROKERAGE', rate: d('0.13') }, now, compounding })
  const [shock] = PortfolioAnalytics.rateShock([metrics], [100], now, compounding)
  const shockUp = position.isFloating ? 0 : metrics.value.gt(0) && shock.byPosition.length > 0 ? shock.change.toNumber() / metrics.value.toNumber() : null
  return { summary, issuer, metrics, netYield: tax.netYield, shockUp, nextCoupon, couponsPerYear, failed: false }
}

/** The compare URL's symbols, in order, deduplicated and capped. */
export function compareSymbols(param: string | null): string[] {
  return [...new Set((param ?? '').split(',').map((s) => s.trim()).filter(Boolean))].slice(0, MAX_COMPARED)
}

