import { Temporal } from 'temporal-polyfill'
import { BondLadder, type BondHolding, type LadderPayment } from '../core/bonds/BondLadder'
import { type Decimal, ZERO, d, over } from '../core/decimal'
import type { AnalyticsPosition } from '../core/bonds/PortfolioAnalytics'
import type { BondPrice, BondSummary } from '../exchange/Capabilities'
import type { ExchangeRegistry } from '../exchange/ExchangeRegistry'
import { ExchangeID } from '../exchange/ExchangeTypes'
import { type BondStore, cashFlows } from '../persistence/BondStore'
import type {
  BondEntity, BondLadderEntity, BondPortfolioEntity, BondPositionEntity, BondStrategyEntity, UUID,
} from '../persistence/Entities'
import type { PortfolioStore } from '../persistence/PortfolioStore'
import type { BondStrategyStore, LadderStore } from '../persistence/Stores'
import { Observable } from '../ui/Observable'
import { BondMarketList, addSummary, isExchangeError, matchesBond, nameCollator, plainText, wholeNumber } from './Bonds'
import { analyticsPosition } from './AnalyticsPositions'
import { bucketSymbols, rungSymbols } from './BondStrategies'
import { formattingLocale, parseDecimal } from './Formatting'
import { UiText } from './ui/Common'

const MOSCOW = 'Europe/Moscow'
const DAY_MS = 86_400_000

const sumCost = (positions: readonly BondPositionEntity[]) =>
  positions.reduce((sum, p) => sum.plus(p.purchasePricePerBond.times(p.quantity)), ZERO)

/** One row of the portfolio list: the portfolio plus what its subtitle shows. */
export interface PortfolioRow {
  readonly portfolio: BondPortfolioEntity
  readonly positionCount: number
  readonly totalCost: Decimal
  /** The managing strategy's name; null for manual portfolios. */
  readonly strategyName: string | null
}

/** Drives the portfolio list of one exchange. */
/**
 * Which portfolio `/bonds?exchange=…` opens (web: the detail pane always shows one): the last opened
 * one of that exchange while it still exists, else the first; null when there are none.
 */
export function initialPortfolioID(saved: string | null, portfolioIDs: readonly string[]): string | null {
  if (saved && portfolioIDs.includes(saved)) return saved
  return portfolioIDs[0] ?? null
}

/** The preference that remembers an exchange's last opened portfolio. */
export function lastPortfolioKey(exchange: ExchangeID): string {
  return `bonds.portfolio.${ExchangeID.info(exchange).rawValue}`
}

export class PortfolioListViewModel extends Observable {
  private readonly store: PortfolioStore
  readonly exchange: ExchangeID
  private readonly ladderStore: LadderStore | null
  private readonly strategyStore: BondStrategyStore | null

  rows: PortfolioRow[] = []
  /** False until the first [reload]: an empty [rows] before it means "not read yet", not "none". */
  isLoaded = false
  errorMessage: UiText | null = null

  constructor(
    store: PortfolioStore,
    exchange: ExchangeID = ExchangeID.MOEX,
    ladderStore: LadderStore | null = null,
    strategyStore: BondStrategyStore | null = null,
  ) {
    super()
    this.store = store
    this.exchange = exchange
    this.ladderStore = ladderStore
    this.strategyStore = strategyStore
  }

  get portfolios(): BondPortfolioEntity[] {
    return this.rows.map((r) => r.portfolio)
  }

  async reload(): Promise<void> {
    const portfolios = await this.store.portfolios(ExchangeID.info(this.exchange).rawValue)
    const rows: PortfolioRow[] = []
    for (const portfolio of portfolios) {
      const positions = await this.store.positions(portfolio.id)
      rows.push({
        portfolio,
        positionCount: positions.length,
        totalCost: sumCost(positions),
        strategyName: await this.strategyName(portfolio),
      })
    }
    this.rows = rows
    this.isLoaded = true
    this.changed()
  }

  private async strategyName(portfolio: BondPortfolioEntity): Promise<string | null> {
    if (!portfolio.isStrategyManaged) return null
    const ladder = await this.ladderStore?.ladder(portfolio.id)
    if (ladder) return ladder.name
    return (await this.strategyStore?.strategies(portfolio.id))?.[0]?.name ?? null
  }

  /** A blank name falls back to [defaultName]. */
  async create(
    name: string,
    defaultName: string,
    isStrategyManaged = false,
    now: Temporal.Instant = Temporal.Now.instant(),
  ): Promise<BondPortfolioEntity> {
    const portfolio = await this.store.createPortfolio({
      name: name.trim() || defaultName, exchangeIDRaw: ExchangeID.info(this.exchange).rawValue, isStrategyManaged, now,
    })
    await this.reload()
    return portfolio
  }

  async delete(portfolio: BondPortfolioEntity): Promise<void> {
    await this.store.deletePortfolio(portfolio)
    await this.reload()
  }

  /** Copy with the positions under a chosen name; blank falls back to [suggestedName]. */
  async duplicate(
    portfolio: BondPortfolioEntity,
    name: string,
    suggestedName: string,
    now: Temporal.Instant = Temporal.Now.instant(),
  ): Promise<BondPortfolioEntity> {
    const copy = await this.store.duplicatePortfolio(portfolio, name.trim() || suggestedName, now)
    await this.reload()
    return copy
  }
}

/** One month of the payment calendar. */
export interface PortfolioMonth {
  readonly month: Temporal.PlainYearMonth
  readonly payments: LadderPayment[]
  readonly total: Decimal
  readonly isEstimated: boolean
}

function portfolioMonth(month: Temporal.PlainYearMonth, payments: LadderPayment[]): PortfolioMonth {
  return {
    month,
    payments,
    total: payments.reduce((sum, p) => sum.plus(p.amount), ZERO),
    isEstimated: payments.some((p) => p.isEstimated),
  }
}

/**
 * Drives one portfolio: its positions and their combined payment calendar, built from the bonds'
 * cached coupon schedules through `BondLadder`.
 */
export class BondPortfolioViewModel extends Observable {
  private readonly portfolioID: UUID
  private readonly store: PortfolioStore
  private readonly bondStore: BondStore
  private readonly ladderStore: LadderStore
  private readonly strategyStore: BondStrategyStore
  private readonly registry: ExchangeRegistry

  portfolio: BondPortfolioEntity | null = null
  ladder: BondLadderEntity | null = null
  strategies: BondStrategyEntity[] = []
  positions: BondPositionEntity[] = []
  /** Reference rows by symbol: icon, category, schedule. */
  cachedBonds = new Map<string, BondEntity>()
  /** Portfolios on this exchange. */
  portfolioCount = 0
  quantityTexts = new Map<string, string>()
  priceTexts = new Map<string, string>()
  isLoading = false
  errorMessage: UiText | null = null
  /** Set once [reload] ran and found no portfolio: the screen shows "not found". */
  isMissing = false

  searchResults: BondSummary[] = []
  isSearchingList = false
  private marketList: BondMarketList | null = null
  private searchGeneration = 0

  constructor(
    portfolioID: UUID,
    store: PortfolioStore,
    bondStore: BondStore,
    ladderStore: LadderStore,
    strategyStore: BondStrategyStore,
    registry: ExchangeRegistry,
  ) {
    super()
    this.portfolioID = portfolioID
    this.store = store
    this.bondStore = bondStore
    this.ladderStore = ladderStore
    this.strategyStore = strategyStore
    this.registry = registry
  }

  /** A strategy-created portfolio changes only through its strategy. */
  get isManaged(): boolean {
    return this.portfolio?.isStrategyManaged === true
  }

  get exchange(): ExchangeID {
    return (this.portfolio && ExchangeID.fromRawValue(this.portfolio.exchangeIDRaw)) ?? ExchangeID.MOEX
  }

  /** Reload everything. Positions cleared to zero leave now, and cache rows nobody references. */
  async reload(): Promise<void> {
    const current = await this.store.portfolio(this.portfolioID)
    if (!current) {
      this.isMissing = true
      this.changed()
      return
    }
    this.portfolio = current
    const raw = current.exchangeIDRaw
    this.ladder = await this.ladderStore.ladder(this.portfolioID)
    this.strategies = await this.strategyStore.strategies(this.portfolioID)
    this.portfolioCount = (await this.store.portfolios(raw)).length
    for (const position of await this.store.positions(this.portfolioID)) {
      if (position.quantity === 0) await this.store.deletePosition(position)
    }
    const latest = await this.store.positions(this.portfolioID)
    // Keep rows referenced by positions AND by any strategy draft: drafts hold bonds before they are
    // applied.
    const keep = await this.store.positionSymbols(raw)
    for (const ladder of await this.ladderStore.all(raw)) for (const s of rungSymbols(ladder)) keep.add(s)
    for (const strategy of await this.strategyStore.all(raw)) for (const s of bucketSymbols(strategy)) keep.add(s)
    await this.bondStore.purgeOrphans(raw, keep)
    await this.refreshCachedBonds()
    for (const position of latest) {
      this.quantityTexts.set(position.symbol, position.quantity > 0 ? String(position.quantity) : '')
      this.priceTexts.set(position.symbol, position.purchasePricePerBond.gt(0) ? plainText(position.purchasePricePerBond) : '')
    }
    // Last: whoever observes positions must find their bonds and texts already in place.
    this.positions = latest
    this.changed()
  }

  private async refreshCachedBonds(): Promise<void> {
    const raw = this.portfolio?.exchangeIDRaw
    if (raw == null) return
    this.cachedBonds = new Map((await this.bondStore.bonds(raw)).map((b) => [b.symbol, b]))
  }

  /** Rename; blank input is ignored. */
  async rename(name: string): Promise<void> {
    const current = this.portfolio
    const trimmed = name.trim()
    if (!current || trimmed === '') return
    this.portfolio = await this.store.rename(current, trimmed)
    this.changed()
  }

  /** Copy under a chosen name (blank falls back to [suggestedName]); returns the copy. */
  async duplicate(name: string, suggestedName: string, now: Temporal.Instant = Temporal.Now.instant()): Promise<BondPortfolioEntity | null> {
    const current = this.portfolio
    if (!current) return null
    const copy = await this.store.duplicatePortfolio(current, name.trim() || suggestedName, now)
    this.portfolioCount += 1
    this.changed()
    return copy
  }

  /** Delete with its positions and strategy drafts. The host leaves the screen. */
  async deletePortfolio(): Promise<boolean> {
    if (!this.portfolio) return false
    await this.store.deletePortfolio(this.portfolio)
    return true
  }

  async setQuantityText(text: string, symbol: string): Promise<void> {
    this.quantityTexts.set(symbol, text)
    this.changed()
    const position = this.positions.find((p) => p.symbol === symbol)
    if (!position) return
    const parsed = parseDecimal(text)
    const updated = await this.store.setQuantity(position, parsed ? Math.max(wholeNumber(parsed), 0) : 0)
    this.positions = this.positions.map((p) => (p.id === updated.id ? updated : p))
    this.changed()
  }

  async setPriceText(text: string, symbol: string): Promise<void> {
    this.priceTexts.set(symbol, text)
    this.changed()
    const position = this.positions.find((p) => p.symbol === symbol)
    if (!position) return
    const parsed = parseDecimal(text)
    const updated = await this.store.setPrice(position, parsed && parsed.gt(0) ? parsed : ZERO)
    this.positions = this.positions.map((p) => (p.id === updated.id ? updated : p))
    this.changed()
  }

  /** Web: when the bonds of [symbol] were bought (taxes: ЛДВ); null = when they were added. */
  async setPurchaseDate(symbol: string, date: Temporal.Instant | null): Promise<void> {
    const position = this.positions.find((p) => p.symbol === symbol)
    if (!position) return
    const updated = await this.store.setPurchaseDate(position, date)
    this.positions = this.positions.map((p) => (p.id === updated.id ? updated : p))
    this.changed()
  }

  /** Web: the held positions as the analytics sees them, at [prices] (the purchase preview). */
  analyticsPositions(prices: ReadonlyMap<string, BondPrice>, now: Temporal.Instant = Temporal.Now.instant()): AnalyticsPosition[] {
    return this.positions
      .map((position) => analyticsPosition({ position, bond: this.cachedBonds.get(position.symbol), price: prices.get(position.symbol), now }))
      .filter((p): p is AnalyticsPosition => p != null)
  }

  /** quantity × purchase price; 0 while the price is not entered. */
  positionCost(position: BondPositionEntity): Decimal {
    return position.purchasePricePerBond.times(position.quantity)
  }

  totalCost(): Decimal {
    return sumCost(this.positions)
  }

  isHeld(symbol: string): boolean {
    return this.positions.some((p) => p.symbol === symbol)
  }

  /** Add from search. The cache row is created holding-only when unknown (NOT a favorite). */
  async addPosition(
    summary: BondSummary,
    quantity: number,
    price: Decimal | null = null,
    now: Temporal.Instant = Temporal.Now.instant(),
  ): Promise<boolean> {
    if (quantity <= 0) return false
    const raw = ExchangeID.info(this.exchange).rawValue
    if ((await this.bondStore.bond(summary.symbol, raw)) == null) await addSummary(this.bondStore, summary, this.exchange, now)
    await this.store.upsertPosition({
      portfolioID: this.portfolioID, exchangeIDRaw: raw, symbol: summary.symbol, displayName: summary.displayName, quantity, price, now,
    })
    this.errorMessage = null
    await this.reload()
    return true
  }

  async removePosition(position: BondPositionEntity): Promise<void> {
    await this.store.deletePosition(position)
    await this.reload()
  }

  async removePositionOf(symbol: string): Promise<void> {
    const position = this.positions.find((p) => p.symbol === symbol)
    if (position) await this.removePosition(position)
  }

  /** Filter the exchange's bonds by a free-text query. An empty query clears the results. */
  async search(rawQuery: string): Promise<void> {
    const generation = ++this.searchGeneration
    const query = rawQuery.trim().toLowerCase()
    if (query === '') {
      this.searchResults = []
      this.changed()
      return
    }
    this.marketList ??= new BondMarketList(this.registry, this.exchange)
    const list = await this.marketList.load(
      (loading) => { this.isSearchingList = loading; this.changed() },
      (error) => { this.errorMessage = error; this.changed() },
    )
    if (generation !== this.searchGeneration) return
    const collator = nameCollator()
    this.searchResults = list.filter((b) => matchesBond(b, query)).sort((a, b) => collator.compare(a.displayName, b.displayName))
    this.changed()
  }

  /**
   * A schedule needs (re)fetching when never cached, or when the cache ran DRY: every cached
   * payment is in the past. That happens to living bonds whose coupons are set in batches (offer
   * resets, floaters): the schedule ends at the reset date and, once it passes, the summary shows
   * 0 while the bond still pays. A dry cache refetches at most once a day, so matured bonds don't
   * refetch on every open.
   */
  private needsScheduleFetch(position: BondPositionEntity, now: Temporal.Instant): boolean {
    const bond = this.cachedBonds.get(position.symbol)
    if (!bond) return true
    const flows = cashFlows(bond)
    if (flows.length === 0) return true
    if (flows.some((f) => Temporal.Instant.compare(f.date, now) > 0)) return false
    const fetchedAt = bond.flowsUpdatedAt
    if (!fetchedAt) return true
    return now.epochMilliseconds - fetchedAt.epochMilliseconds > DAY_MS
  }

  /** The calendar needs every position's schedule; fetch the missing ones. */
  async loadMissingSchedules(now: Temporal.Instant = Temporal.Now.instant()): Promise<void> {
    const missing = this.positions.filter((p) => this.needsScheduleFetch(p, now))
    if (missing.length === 0) return
    const provider = this.registry.bondProvider(this.exchange)
    if (!provider) {
      this.errorMessage = UiText.of('error_bonds_unavailable')
      this.changed()
      return
    }
    this.isLoading = true
    this.changed()
    try {
      for (const position of missing) {
        const bond = this.cachedBonds.get(position.symbol)
        if (!bond) continue
        try {
          const schedule = await provider.fetchBondSchedule(position.symbol)
          await this.bondStore.saveCashFlows({ bond, flows: schedule.flows, hasUndeterminedCoupons: schedule.hasUndeterminedCoupons, updatedAt: now })
        } catch (error) {
          if (!isExchangeError(error)) throw error
          // One bond without a schedule shouldn't block the others.
          this.errorMessage = UiText.of('error_load_schedule')
        }
      }
      await this.refreshCachedBonds()
    } finally {
      this.isLoading = false
      this.changed()
    }
  }

  /** Positions with a quantity and a cached schedule. */
  private get holdings(): BondHolding[] {
    const holdings: BondHolding[] = []
    for (const position of this.positions) {
      const bond = this.cachedBonds.get(position.symbol)
      const flows = bond ? cashFlows(bond) : []
      if (position.quantity > 0 && flows.length > 0) holdings.push({ name: position.displayName, quantity: position.quantity, flows })
    }
    return holdings
  }

  /** Merged calendar; weekend payouts shift to the next business day, how exchanges actually pay. */
  private payments(now: Temporal.Instant): LadderPayment[] {
    return BondLadder.calendar(this.holdings, now, MOSCOW)
  }

  /** Upcoming payments by date (`core`) and then by month for display. */
  monthSections(now: Temporal.Instant = Temporal.Now.instant()): PortfolioMonth[] {
    const byMonth = new Map<string, LadderPayment[]>()
    for (const payment of this.payments(now)) {
      const key = Temporal.PlainYearMonth.from(payment.date.toZonedDateTimeISO(MOSCOW)).toString()
      const list = byMonth.get(key) ?? []
      list.push(payment)
      byMonth.set(key, list)
    }
    return [...byMonth.entries()]
      .map(([key, payments]) => portfolioMonth(Temporal.PlainYearMonth.from(key), payments))
      .sort((a, b) => Temporal.PlainYearMonth.compare(a.month, b.month))
  }

  /** Everything the portfolio pays out over the whole horizon. */
  totalIncome(now: Temporal.Instant = Temporal.Now.instant()): Decimal {
    return this.payments(now).reduce((sum, p) => sum.plus(p.amount), ZERO)
  }

  totalIncomeIsEstimated(now: Temporal.Instant = Temporal.Now.instant()): boolean {
    return this.payments(now).some((p) => p.isEstimated)
  }

  nextPayment(now: Temporal.Instant = Temporal.Now.instant()): LadderPayment | null {
    return this.payments(now)[0] ?? null
  }

  /**
   * Rough annual yield in percent: coupons of the next 365 days over the cost basis (purchase
   * price, else face). Positions without a schedule or a basis are skipped from BOTH sides. An
   * estimate by construction: the UI shows it with "≈".
   */
  approximateAnnualYieldPercent(now: Temporal.Instant = Temporal.Now.instant()): Decimal | null {
    const horizon = now.add({ hours: 365 * 24 })
    let income = ZERO
    let cost = ZERO
    for (const position of this.positions.filter((p) => p.quantity > 0)) {
      const bond = this.cachedBonds.get(position.symbol)
      if (!bond) continue
      const flows = cashFlows(bond)
      if (flows.length === 0) continue
      const basis = position.purchasePricePerBond.gt(0) ? position.purchasePricePerBond : bond.faceValue
      if (basis.lte(0)) continue
      for (const flow of flows) {
        if (flow.kind === 'COUPON' && Temporal.Instant.compare(flow.date, now) > 0 && Temporal.Instant.compare(flow.date, horizon) <= 0) {
          income = income.plus(flow.amount.times(position.quantity))
        }
      }
      cost = cost.plus(basis.times(position.quantity))
    }
    if (cost.lte(0) || income.lte(0)) return null
    return over(income.times(d(100)), cost)
  }
}

/** ISO weekday: 1 = Monday … 7 = Sunday (Kotlin `DayOfWeek.value`). */
export type IsoWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7

/** A month as a weekday-aligned grid. Pure, so the alignment is tested. */
export const MonthGrid = {
  /** Leading nulls pad the first week so day 1 lands on its weekday column. */
  monthCells(month: Temporal.PlainYearMonth, firstDayOfWeek: IsoWeekday): (number | null)[] {
    const leading = (month.toPlainDate({ day: 1 }).dayOfWeek - firstDayOfWeek + 7) % 7
    return [...Array<null>(leading).fill(null), ...Array.from({ length: month.daysInMonth }, (_, i) => i + 1)]
  },

  /** Weekday symbols starting from [firstDayOfWeek]. */
  weekdaySymbols(firstDayOfWeek: IsoWeekday, locale: string = formattingLocale()): string[] {
    const format = new Intl.DateTimeFormat(locale, { weekday: 'narrow', timeZone: 'UTC' })
    // 2024-01-01 was a Monday.
    return Array.from({ length: 7 }, (_, i) => {
      const weekday = ((firstDayOfWeek - 1 + i) % 7) + 1
      return format.format(Date.UTC(2024, 0, weekday)).toUpperCase()
    })
  },

  /** The locale's first day of the week (Kotlin `WeekFields.of(locale)`); Monday when unknown. */
  firstDayOfWeek(locale: string = formattingLocale()): IsoWeekday {
    try {
      const info = new Intl.Locale(locale) as Intl.Locale & {
        getWeekInfo?: () => { firstDay: number }
        weekInfo?: { firstDay: number }
      }
      const first = info.getWeekInfo?.().firstDay ?? info.weekInfo?.firstDay
      if (first != null && first >= 1 && first <= 7) return first as IsoWeekday
    } catch {
      // Fall through.
    }
    return locale.toLowerCase().startsWith('en-us') ? 7 : 1
  },
}
