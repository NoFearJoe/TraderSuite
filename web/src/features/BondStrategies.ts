import { Temporal } from 'temporal-polyfill'
import { BondIncome, type BondIncomeCandidate } from '../core/bonds/BondIncome'
import { BondLadder } from '../core/bonds/BondLadder'
import { CalculationError, Decimal, ONE, ZERO, d, over } from '../core/decimal'
import type { BondSummary } from '../exchange/Capabilities'
import type { ExchangeRegistry } from '../exchange/ExchangeRegistry'
import { ExchangeID } from '../exchange/ExchangeTypes'
import type { BondStore } from '../persistence/BondStore'
import type {
  BondEntity, BondLadderEntity, BondPortfolioEntity, BondPositionEntity, BondStrategyEntity, UUID,
} from '../persistence/Entities'
import type { PortfolioStore } from '../persistence/PortfolioStore'
import type { BondStrategyStore, LadderStore } from '../persistence/Stores'
import { Observable } from '../ui/Observable'
import { BondMarketList, addSummary, matchesBond, plainText } from './Bonds'
import { parseDecimal } from './Formatting'
import type { UiText } from './ui/Common'

const HUNDRED = d(100)
const DAY_MS = 86_400_000

const compareInstants = Temporal.Instant.compare
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** One bond placed on a ladder rung or in a strategy bucket. */
export interface RungBond {
  readonly symbol: string
  readonly displayName: string
  readonly maturityDate: Temporal.Instant | null
  /** Dirty price per bond as the user's text. */
  readonly priceString: string
  /**
   * The market price failed to load and [priceString] holds the FACE VALUE: the editors mark such
   * rows. Cleared (null) once the user types a price.
   */
  readonly isPriceFallback: boolean | null
}

export const RungBond = {
  price(bond: RungBond): Decimal | null {
    return parseDecimal(bond.priceString)
  },
}

/** The JSON shape, the same as Android's (kotlinx omits defaults, so absent = null). */
interface RungBondDTO {
  symbol: string
  displayName: string
  maturityDate?: number
  priceString: string
  isPriceFallback?: boolean
}

function encodeRungBond(bond: RungBond): RungBondDTO {
  return {
    symbol: bond.symbol,
    displayName: bond.displayName,
    ...(bond.maturityDate ? { maturityDate: bond.maturityDate.epochMilliseconds } : {}),
    priceString: bond.priceString,
    ...(bond.isPriceFallback != null ? { isPriceFallback: bond.isPriceFallback } : {}),
  }
}

/** Null when the element isn't a RungBond: the whole payload is then unreadable. */
function decodeRungBond(raw: unknown): RungBond | null {
  if (raw == null || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  if (typeof o.symbol !== 'string' || typeof o.displayName !== 'string' || typeof o.priceString !== 'string') return null
  return {
    symbol: o.symbol,
    displayName: o.displayName,
    maturityDate: typeof o.maturityDate === 'number' ? Temporal.Instant.fromEpochMilliseconds(o.maturityDate) : null,
    priceString: o.priceString,
    isPriceFallback: typeof o.isPriceFallback === 'boolean' ? o.isPriceFallback : null,
  }
}

function decodeBuckets(raw: unknown): RungBond[][] | null {
  if (!Array.isArray(raw)) return null
  const buckets: RungBond[][] = []
  for (const bucket of raw) {
    if (!Array.isArray(bucket)) return null
    const bonds: RungBond[] = []
    for (const element of bucket) {
      const bond = decodeRungBond(element)
      if (!bond) return null
      bonds.push(bond)
    }
    buckets.push(bonds)
  }
  return buckets
}

export function encodeRungs(rungs: readonly (readonly RungBond[])[]): string {
  return JSON.stringify(rungs.map((rung) => rung.map(encodeRungBond)))
}

function decodeRungs(json: string): RungBond[][] {
  if (json === '') return []
  try {
    return decodeBuckets(JSON.parse(json)) ?? []
  } catch {
    return []
  }
}

/**
 * The current market price a strategy pre-fills (percent of face to money, plus the published НКД:
 * what a buyer actually pays); null when the price didn't load or the bond hasn't traded.
 */
export function strategyMarketPrice(summary: BondSummary): Decimal | null {
  const percent = summary.lastPricePercent
  if (percent == null || percent.lte(0)) return null
  return over(summary.faceValue.times(percent), HUNDRED).plus(summary.accruedInterest ?? ZERO)
}

/** A picked bond's seat: the market price, else the face value and the fallback mark. */
export function toRungBond(summary: BondSummary): RungBond {
  const market = strategyMarketPrice(summary)
  return {
    symbol: summary.symbol,
    displayName: summary.displayName,
    maturityDate: summary.maturityDate,
    priceString: plainText(market ?? summary.faceValue),
    isPriceFallback: market == null ? true : null,
  }
}

/** Decoded rung payload, padded/trimmed to the grid size. */
export function decodedRungs(ladder: BondLadderEntity): RungBond[][] {
  const decoded = decodeRungs(ladder.rungsJSON)
  return Array.from({ length: ladder.rungCount }, (_, i) => decoded[i] ?? [])
}

/** Every symbol on a rung: these cache rows must survive purges even before the plan is applied. */
export function rungSymbols(ladder: BondLadderEntity): Set<string> {
  return new Set(decodedRungs(ladder).flat().map((b) => b.symbol))
}

/** Rung-grid date math shared by creation and the editor, in Moscow time like ISS maturity dates. */
export const LadderGrid = {
  zone: 'Europe/Moscow',

  /** Rung target dates: start + step·(i+1) months. */
  targetDates(start: Temporal.Instant, stepMonths: number, rungCount: number): Temporal.Instant[] {
    const from = start.toZonedDateTimeISO(LadderGrid.zone)
    return Array.from({ length: Math.max(1, rungCount) }, (_, i) => from.add({ months: stepMonths * (i + 1) }).toInstant())
  },

  /** The rung closest to [date], if within [toleranceMs]: seeds a ladder from positions. */
  nearestRung(date: Temporal.Instant, targets: readonly Temporal.Instant[], toleranceMs: number): number | null {
    let best = -1
    let bestDistance = Infinity
    targets.forEach((target, index) => {
      const distance = Math.abs(date.epochMilliseconds - target.epochMilliseconds)
      if (distance < bestDistance) {
        bestDistance = distance
        best = index
      }
    })
    return best >= 0 && bestDistance <= toleranceMs ? best : null
  },
}

function seedPrice(position: BondPositionEntity, bond: BondEntity): Decimal {
  return position.purchasePricePerBond.gt(0) ? position.purchasePricePerBond : bond.faceValue
}

/** The ladder strategy: a plan derived from the portfolio's positions. */
export const LadderStrategy = {
  /**
   * Each position lands on the rung nearest its maturity (within half a step); positions maturing
   * outside the grid stay unassigned. Prices seed from the purchase price, else the face value.
   */
  async seededRungs(args: {
    positions: readonly BondPositionEntity[]
    bondStore: BondStore
    exchange: ExchangeID
    start: Temporal.Instant
    stepMonths: number
    rungCount: number
  }): Promise<RungBond[][]> {
    const { positions, bondStore, exchange, start, stepMonths, rungCount } = args
    const rungs: RungBond[][] = Array.from({ length: rungCount }, () => [])
    const targets = LadderGrid.targetDates(start, stepMonths, rungCount)
    const tolerance = (stepMonths * 30 * DAY_MS) / 2
    const seen = new Set<string>()
    for (const position of positions.filter((p) => p.quantity > 0)) {
      if (seen.has(position.symbol)) continue
      seen.add(position.symbol)
      const bond = await bondStore.bond(position.symbol, ExchangeID.info(exchange).rawValue)
      const maturity = bond?.maturityDate
      if (!bond || !maturity) continue
      const rung = LadderGrid.nearestRung(maturity, targets, tolerance)
      if (rung == null) continue
      rungs[rung].push({
        symbol: position.symbol, displayName: position.displayName, maturityDate: maturity,
        priceString: plainText(seedPrice(position, bond)), isPriceFallback: null,
      })
    }
    return rungs
  },

  /** Create THE ladder of a portfolio (one per portfolio), seeded from its positions. */
  async createLadder(args: {
    portfolio: BondPortfolioEntity
    termYears: number
    stepMonths: number
    name: string
    ladderStore: LadderStore
    portfolioStore: PortfolioStore
    bondStore: BondStore
    now?: Temporal.Instant
  }): Promise<BondLadderEntity> {
    const { portfolio, termYears, stepMonths, name, ladderStore, portfolioStore, bondStore } = args
    const now = args.now ?? Temporal.Now.instant()
    const exchange = ExchangeID.fromRawValue(portfolio.exchangeIDRaw) ?? ExchangeID.MOEX
    const rungCount = Math.max(1, Math.trunc((termYears * 12) / Math.max(1, stepMonths)))
    const rungs = await LadderStrategy.seededRungs({
      positions: await portfolioStore.positions(portfolio.id), bondStore, exchange, start: now, stepMonths, rungCount,
    })
    return ladderStore.create({
      exchangeIDRaw: portfolio.exchangeIDRaw,
      portfolioID: portfolio.id,
      name,
      startDate: now,
      stepMonths,
      rungCount,
      rungsJSON: encodeRungs(rungs),
      now,
    })
  },
}

/** What both strategy editors do to the portfolio. */
class StrategyPortfolio {
  private readonly portfolioStore: PortfolioStore
  private readonly bondStore: BondStore
  private readonly exchange: ExchangeID

  constructor(portfolioStore: PortfolioStore, bondStore: BondStore, exchange: ExchangeID) {
    this.portfolioStore = portfolioStore
    this.bondStore = bondStore
    this.exchange = exchange
  }

  private get raw() { return ExchangeID.info(this.exchange).rawValue }

  /** The cache row makes the schedule fetchable once applied (holding-only: NOT a favorite). */
  async ensureCacheRow(summary: BondSummary): Promise<BondEntity> {
    return (await this.bondStore.bond(summary.symbol, this.raw)) ?? addSummary(this.bondStore, summary, this.exchange)
  }

  /**
   * Replace the positions with the allocation: every seated bond gets its quantity and price, a
   * zero quantity clears its position. Positions absent from the plan go unless [keepingUnassigned]:
   * the user chooses in the confirmation.
   */
  async apply(portfolioID: UUID, entries: readonly [RungBond, number][], keepingUnassigned: boolean, now: Temporal.Instant) {
    const seated = new Set<string>()
    for (const [bond, quantity] of entries) {
      seated.add(bond.symbol)
      if (quantity > 0) {
        await this.portfolioStore.upsertPosition({
          portfolioID, exchangeIDRaw: this.raw, symbol: bond.symbol, displayName: bond.displayName, quantity,
          price: RungBond.price(bond), now,
        })
      } else {
        const position = await this.portfolioStore.position(bond.symbol, portfolioID)
        if (position) await this.portfolioStore.deletePosition(position)
      }
    }
    if (!keepingUnassigned) {
      for (const position of await this.portfolioStore.positions(portfolioID)) {
        if (!seated.has(position.symbol)) await this.portfolioStore.deletePosition(position)
      }
    }
  }

  /** Without its strategy a managed portfolio has no way to change: it converts to manual. */
  async convertToManual(portfolioID: UUID): Promise<void> {
    const portfolio = await this.portfolioStore.portfolio(portfolioID)
    if (portfolio?.isStrategyManaged) await this.portfolioStore.setStrategyManaged(portfolio, false)
  }
}

/** One seated bond of the allocation. */
export interface AllocationEntry {
  readonly bond: RungBond
  readonly quantity: number
  readonly cost: Decimal
}

export interface RungAllocation {
  readonly index: number
  readonly targetDate: Temporal.Instant
  readonly entries: AllocationEntry[]
  readonly cost: Decimal
}

export interface LadderOutput {
  readonly rungAllocations: RungAllocation[]
  /** budget / rungCount: every rung's slice, including empty rungs. */
  readonly perRungBudget: Decimal
  readonly totalCost: Decimal
  readonly remainder: Decimal
}

/** The strategy wants a bond maturing AT the rung. */
const PICKER_WINDOW_MS = 7 * DAY_MS

/** Split a budget evenly across bonds; null when a price is invalid. */
function allocate(budget: Decimal, bonds: readonly RungBond[]): AllocationEntry[] | null {
  const costs: Decimal[] = []
  for (const bond of bonds) {
    const price = RungBond.price(bond)
    if (price == null || price.lte(0)) return null
    costs.push(price)
  }
  let quantities: number[]
  try {
    quantities = BondLadder.evenAllocation(budget, costs)
  } catch (error) {
    if (error instanceof CalculationError) return null
    throw error
  }
  return bonds.map((bond, i) => ({ bond, quantity: quantities[i], cost: costs[i].times(quantities[i]) }))
}

const parseBudget = (text: string): Decimal => {
  const parsed = parseDecimal(text)
  return parsed && parsed.gt(0) ? parsed : ZERO
}

/**
 * Drives a portfolio's ladder: the budget, the rung grid with its bonds, the rung picker and the
 * allocation. The ladder is a DRAFT: editing never touches the portfolio until "apply". Every
 * mutation persists at once.
 */
export class LadderEditorViewModel extends Observable {
  private readonly portfolioID: UUID
  private readonly store: LadderStore
  private readonly portfolioStore: PortfolioStore
  private readonly bondStore: BondStore
  private readonly registry: ExchangeRegistry

  ladder: BondLadderEntity | null = null
  budgetText = ''
  rungs: RungBond[][] = []
  private positions: BondPositionEntity[] = []
  errorMessage: UiText | null = null
  isLoadingMarket = false
  /** Set when [load] found no ladder for the portfolio. */
  isMissing = false
  private marketList: BondMarketList | null = null
  private loaded = false

  constructor(portfolioID: UUID, store: LadderStore, portfolioStore: PortfolioStore, bondStore: BondStore, registry: ExchangeRegistry) {
    super()
    this.portfolioID = portfolioID
    this.store = store
    this.portfolioStore = portfolioStore
    this.bondStore = bondStore
    this.registry = registry
  }

  get exchange(): ExchangeID {
    return (this.ladder && ExchangeID.fromRawValue(this.ladder.exchangeIDRaw)) ?? ExchangeID.MOEX
  }

  async load(): Promise<void> {
    if (this.loaded) return
    const current = await this.store.ladder(this.portfolioID)
    if (!current) {
      this.isMissing = true
      this.changed()
      return
    }
    this.ladder = current
    this.budgetText = current.budget.gt(0) ? plainText(current.budget) : ''
    this.rungs = decodedRungs(current)
    this.positions = await this.portfolioStore.positions(this.portfolioID)
    this.loaded = true
    this.changed()
  }

  get targetDates(): Temporal.Instant[] {
    const ladder = this.ladder
    return ladder ? LadderGrid.targetDates(ladder.startDate, ladder.stepMonths, ladder.rungCount) : []
  }

  bonds(rung: number): RungBond[] {
    return this.rungs[rung] ?? []
  }

  /** Positions on no rung: the user must SEE what the plan leaves out. */
  get unassignedPositions(): BondPositionEntity[] {
    const seated = new Set(this.rungs.flat().map((b) => b.symbol))
    return this.positions.filter((p) => p.quantity > 0 && !seated.has(p.symbol))
  }

  async setBudget(text: string): Promise<void> {
    this.budgetText = text
    if (this.ladder) this.ladder = { ...this.ladder, budget: parseBudget(text) }
    this.changed()
    await this.persist()
  }

  async addBond(summary: BondSummary, rung: number): Promise<void> {
    if (rung < 0 || rung >= this.rungs.length || this.rungs[rung].some((b) => b.symbol === summary.symbol)) return
    this.rungs = this.rungs.map((bonds, index) => (index === rung ? [...bonds, toRungBond(summary)] : bonds))
    this.changed()
    await new StrategyPortfolio(this.portfolioStore, this.bondStore, this.exchange).ensureCacheRow(summary)
    await this.persist()
  }

  async removeBond(bondIndex: number, rung: number): Promise<void> {
    if (bondIndex < 0 || bondIndex >= this.bonds(rung).length) return
    this.rungs = this.rungs.map((bonds, index) => (index === rung ? bonds.filter((_, i) => i !== bondIndex) : bonds))
    this.changed()
    await this.persist()
  }

  async setPrice(text: string, bondIndex: number, rung: number): Promise<void> {
    if (bondIndex < 0 || bondIndex >= this.bonds(rung).length) return
    this.rungs = this.rungs.map((bonds, index) =>
      index !== rung
        ? bonds
        // The user typed their own price: the fallback warning is stale.
        : bonds.map((bond, i) => (i === bondIndex ? { ...bond, priceString: text, isPriceFallback: null } : bond)),
    )
    this.changed()
    await this.persist()
  }

  /** A seated bond still carries the face-value fallback: the rungs section warns. */
  get hasFallbackPrices(): boolean {
    return this.rungs.flat().some((b) => b.isPriceFallback === true)
  }

  /** Re-seed the rungs from the portfolio's CURRENT positions, discarding the draft's edits. */
  async resetToPortfolio(): Promise<void> {
    const current = this.ladder
    if (!current) return
    this.positions = await this.portfolioStore.positions(this.portfolioID)
    this.rungs = await LadderStrategy.seededRungs({
      positions: this.positions, bondStore: this.bondStore, exchange: this.exchange,
      start: current.startDate, stepMonths: current.stepMonths, rungCount: current.rungCount,
    })
    this.changed()
    await this.persist()
  }

  /** Rungs with no bonds: their budget slice stays uninvested, which the apply must warn about. */
  get emptyRungCount(): number {
    return this.rungs.filter((r) => r.length === 0).length
  }

  /** Replace the portfolio's positions with the allocation. False without a valid allocation. */
  async applyToPortfolio(keepingUnassigned = false, now: Temporal.Instant = Temporal.Now.instant()): Promise<boolean> {
    const output = this.output
    if (!output) return false
    const entries = output.rungAllocations.flatMap((rung) => rung.entries.map((e): [RungBond, number] => [e.bond, e.quantity]))
    await new StrategyPortfolio(this.portfolioStore, this.bondStore, this.exchange).apply(this.portfolioID, entries, keepingUnassigned, now)
    this.positions = await this.portfolioStore.positions(this.portfolioID)
    this.changed()
    return true
  }

  /** Remove the strategy. The positions stay. */
  async deleteStrategy(): Promise<boolean> {
    if (!this.ladder) return false
    await this.store.delete(this.ladder)
    await new StrategyPortfolio(this.portfolioStore, this.bondStore, this.exchange).convertToManual(this.portfolioID)
    return true
  }

  private async persist(): Promise<void> {
    if (!this.ladder) return
    const updated = { ...this.ladder, rungsJSON: encodeRungs(this.rungs) }
    this.ladder = updated
    await this.store.update(updated)
  }

  /** Candidates for a rung: maturity within ±1 week of its target, nearest first. */
  async candidates(rung: number, query: string): Promise<BondSummary[]> {
    this.marketList ??= new BondMarketList(this.registry, this.exchange)
    const list = await this.marketList.load(
      (loading) => { this.isLoadingMarket = loading; this.changed() },
      (error) => { this.errorMessage = error; this.changed() },
    )
    const target = this.targetDates[rung]
    if (!target) return []
    return LadderEditorViewModel.candidates(list, target, query)
  }

  /**
   * Null until the budget parses, a rung holds a bond, and every placed bond has a valid price. The
   * budget splits evenly across ALL rungs (an empty rung is an unfilled part of the plan, not a
   * bonus for the others); within a rung its slice splits across the rung's bonds.
   */
  get output(): LadderOutput | null {
    const current = this.ladder
    if (!current) return null
    const budget = parseDecimal(this.budgetText)
    if (budget == null || budget.lte(0)) return null
    if (this.rungs.every((r) => r.length === 0)) return null
    const perRung = over(budget, d(current.rungCount))
    const targets = this.targetDates
    let total = ZERO
    const allocations: RungAllocation[] = []
    for (const [index, bonds] of this.rungs.entries()) {
      if (bonds.length === 0) continue
      const entries = allocate(perRung, bonds)
      if (!entries) return null
      const cost = entries.reduce((sum, e) => sum.plus(e.cost), ZERO)
      total = total.plus(cost)
      allocations.push({ index, targetDate: targets[index] ?? current.startDate, entries, cost })
    }
    return { rungAllocations: allocations, perRungBudget: perRung, totalCost: total, remainder: budget.minus(total) }
  }

  static readonly PICKER_WINDOW_MS = PICKER_WINDOW_MS

  static candidates(bonds: readonly BondSummary[], target: Temporal.Instant, query: string): BondSummary[] {
    const trimmed = query.trim().toLowerCase()
    const distance = (bond: BondSummary) => Math.abs(target.epochMilliseconds - (bond.maturityDate?.epochMilliseconds ?? 0))
    return bonds
      .filter((b) => b.maturityDate != null && distance(b) <= PICKER_WINDOW_MS && (trimmed === '' || matchesBond(b, trimmed)))
      .sort((a, b) => distance(a) - distance(b) || compareText(a.displayName, b.displayName))
  }

  static allocate = allocate
}

/**
 * Bucket strategies for a bond portfolio (the ladder has its own entity and editor). Each kind
 * arranges bonds into BUCKETS with a budget share and a maturity filter.
 * `bullet`: ONE bucket around a target date (saving toward a goal). `barbell`: a short bucket + a long
 * bucket, the middle skipped. `income`: ONE unconstrained bucket picked so coupons land every month.
 */
export const BOND_STRATEGY_KINDS = ['bullet', 'barbell', 'income'] as const
export type BondStrategyKind = (typeof BOND_STRATEGY_KINDS)[number]

export const BondStrategyKind = {
  BULLET: 'bullet' as BondStrategyKind,
  BARBELL: 'barbell' as BondStrategyKind,
  INCOME: 'income' as BondStrategyKind,
  entries: BOND_STRATEGY_KINDS,
  of(raw: string): BondStrategyKind | null {
    return BOND_STRATEGY_KINDS.find((k) => k === raw) ?? null
  },
}

/** `BondStrategyEntity.payloadJSON`: the buckets plus kind-specific parameters. */
export interface BondStrategyPayload {
  readonly buckets: RungBond[][]
  readonly targetDate: Temporal.Instant | null
  readonly windowMonths: number | null
  readonly shortSharePercent: number | null
  readonly shortMaxYears: number | null
  readonly longMinYears: number | null
}

const EMPTY_PAYLOAD: BondStrategyPayload = {
  buckets: [], targetDate: null, windowMonths: null, shortSharePercent: null, shortMaxYears: null, longMinYears: null,
}

function encodePayload(payload: BondStrategyPayload): string {
  const optional = (key: string, value: number | null) => (value != null ? { [key]: value } : {})
  return JSON.stringify({
    buckets: payload.buckets.map((bucket) => bucket.map(encodeRungBond)),
    ...optional('targetDate', payload.targetDate?.epochMilliseconds ?? null),
    ...optional('windowMonths', payload.windowMonths),
    ...optional('shortSharePercent', payload.shortSharePercent),
    ...optional('shortMaxYears', payload.shortMaxYears),
    ...optional('longMinYears', payload.longMinYears),
  })
}

export function decodedPayload(strategy: BondStrategyEntity): BondStrategyPayload {
  if (strategy.payloadJSON === '') return EMPTY_PAYLOAD
  let raw: unknown
  try {
    raw = JSON.parse(strategy.payloadJSON)
  } catch {
    return EMPTY_PAYLOAD
  }
  if (raw == null || typeof raw !== 'object') return EMPTY_PAYLOAD
  const o = raw as Record<string, unknown>
  const int = (key: string) => (typeof o[key] === 'number' && Number.isInteger(o[key]) ? (o[key] as number) : null)
  const buckets = o.buckets === undefined ? [] : decodeBuckets(o.buckets)
  if (buckets == null) return EMPTY_PAYLOAD
  return {
    buckets,
    targetDate: typeof o.targetDate === 'number' ? Temporal.Instant.fromEpochMilliseconds(o.targetDate) : null,
    windowMonths: int('windowMonths'),
    shortSharePercent: int('shortSharePercent'),
    shortMaxYears: int('shortMaxYears'),
    longMinYears: int('longMinYears'),
  }
}

/** Every symbol seated in a bucket: these cache rows must survive purges. */
export function bucketSymbols(strategy: BondStrategyEntity): Set<string> {
  return new Set(decodedPayload(strategy).buckets.flat().map((b) => b.symbol))
}

/** The maturity window a bucket accepts. A null bound = unbounded. */
export interface BucketWindow {
  readonly from: Temporal.Instant | null
  readonly to: Temporal.Instant | null
}

export const BucketWindow = {
  contains(window: BucketWindow, date: Temporal.Instant | null | undefined): boolean {
    if (date == null) return false
    return (window.from == null || compareInstants(date, window.from) >= 0) && (window.to == null || compareInstants(date, window.to) <= 0)
  },
}

const UNBOUNDED: BucketWindow = { from: null, to: null }

/** Defaults for missing parameters and the right bucket count. */
function normalized(payload: BondStrategyPayload, kind: BondStrategyKind, now: Temporal.Instant): BondStrategyPayload {
  const sized = (count: number) => Array.from({ length: count }, (_, i) => payload.buckets[i] ?? [])
  switch (kind) {
    case 'bullet':
      return {
        ...payload,
        targetDate: payload.targetDate ?? now.toZonedDateTimeISO(LadderGrid.zone).add({ years: 3 }).toInstant(),
        windowMonths: payload.windowMonths ?? 6,
        buckets: sized(1),
      }
    case 'barbell':
      return {
        ...payload,
        shortSharePercent: payload.shortSharePercent ?? 50,
        shortMaxYears: payload.shortMaxYears ?? 3,
        longMinYears: payload.longMinYears ?? 10,
        buckets: sized(2),
      }
    case 'income':
      return { ...payload, buckets: sized(1) }
  }
}

function windows(payload: BondStrategyPayload, kind: BondStrategyKind, now: Temporal.Instant): BucketWindow[] {
  const reference = now.toZonedDateTimeISO(LadderGrid.zone)
  switch (kind) {
    case 'bullet': {
      const target = (payload.targetDate ?? now).toZonedDateTimeISO(LadderGrid.zone)
      const months = payload.windowMonths ?? 6
      return [{ from: target.subtract({ months }).toInstant(), to: target.add({ months }).toInstant() }]
    }
    case 'barbell':
      return [
        { from: null, to: reference.add({ years: payload.shortMaxYears ?? 3 }).toInstant() },
        { from: reference.add({ years: payload.longMinYears ?? 10 }).toInstant(), to: null },
      ]
    case 'income':
      return [UNBOUNDED]
  }
}

/** Seed buckets from positions: each lands in the first bucket whose window accepts it. */
async function seededBuckets(
  kind: BondStrategyKind,
  bucketWindows: readonly BucketWindow[],
  positions: readonly BondPositionEntity[],
  bondStore: BondStore,
  exchange: ExchangeID,
): Promise<RungBond[][]> {
  const buckets: RungBond[][] = bucketWindows.map(() => [])
  const seen = new Set<string>()
  for (const position of positions.filter((p) => p.quantity > 0)) {
    if (seen.has(position.symbol)) continue
    seen.add(position.symbol)
    const bond = await bondStore.bond(position.symbol, ExchangeID.info(exchange).rawValue)
    if (!bond) continue
    // The income strategy takes everything; the others filter.
    const bucket = bucketWindows.findIndex((w) => kind === 'income' || BucketWindow.contains(w, bond.maturityDate))
    if (bucket < 0) continue
    buckets[bucket].push({
      symbol: position.symbol, displayName: position.displayName, maturityDate: bond.maturityDate,
      priceString: plainText(seedPrice(position, bond)), isPriceFallback: null,
    })
  }
  return buckets
}

/** Creates a portfolio's bucket strategy (one per kind), seeded from its positions. */
export const BondBucketStrategyFactory = {
  async create(args: {
    kind: BondStrategyKind
    portfolio: BondPortfolioEntity
    name: string
    strategyStore: BondStrategyStore
    portfolioStore: PortfolioStore
    bondStore: BondStore
    now?: Temporal.Instant
  }): Promise<BondStrategyEntity> {
    const { kind, portfolio, name, strategyStore, portfolioStore, bondStore } = args
    const now = args.now ?? Temporal.Now.instant()
    const exchange = ExchangeID.fromRawValue(portfolio.exchangeIDRaw) ?? ExchangeID.MOEX
    const payload = normalized(EMPTY_PAYLOAD, kind, now)
    const seeded: BondStrategyPayload = {
      ...payload,
      buckets: await seededBuckets(kind, windows(payload, kind, now), await portfolioStore.positions(portfolio.id), bondStore, exchange),
    }
    return strategyStore.create({
      exchangeIDRaw: portfolio.exchangeIDRaw,
      portfolioID: portfolio.id,
      kindRaw: kind,
      name,
      payloadJSON: encodePayload(seeded),
      now,
    })
  },
}

export interface BucketAllocation {
  readonly index: number
  readonly budget: Decimal
  readonly entries: AllocationEntry[]
  readonly cost: Decimal
}

export interface BucketOutput {
  readonly bucketAllocations: BucketAllocation[]
  readonly totalCost: Decimal
  readonly remainder: Decimal
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)

/**
 * Drives one bucket strategy of a portfolio: parameters, buckets, the picker's filter and the
 * allocation. Like the ladder it is a DRAFT until "apply", and every mutation persists at once.
 */
export class BondStrategyEditorViewModel extends Observable {
  private readonly portfolioID: UUID
  private readonly kindRaw: string
  private readonly store: BondStrategyStore
  private readonly portfolioStore: PortfolioStore
  private readonly bondStore: BondStore
  private readonly registry: ExchangeRegistry
  private readonly now: () => Temporal.Instant

  entity: BondStrategyEntity | null = null
  budgetText = ''
  payload: BondStrategyPayload = EMPTY_PAYLOAD
  private positions: BondPositionEntity[] = []
  /** Reference rows of the seated bonds: coupon months come from these, no schedules needed. */
  private cachedBonds = new Map<string, BondEntity>()
  errorMessage: UiText | null = null
  isLoadingMarket = false
  /** Set when [load] found no strategy of this kind on the portfolio. */
  isMissing = false
  private marketList: BondMarketList | null = null
  private loaded = false

  constructor(args: {
    portfolioID: UUID
    kindRaw: string
    store: BondStrategyStore
    portfolioStore: PortfolioStore
    bondStore: BondStore
    registry: ExchangeRegistry
    now?: () => Temporal.Instant
  }) {
    super()
    this.portfolioID = args.portfolioID
    this.kindRaw = args.kindRaw
    this.store = args.store
    this.portfolioStore = args.portfolioStore
    this.bondStore = args.bondStore
    this.registry = args.registry
    this.now = args.now ?? (() => Temporal.Now.instant())
  }

  get exchange(): ExchangeID {
    return (this.entity && ExchangeID.fromRawValue(this.entity.exchangeIDRaw)) ?? ExchangeID.MOEX
  }

  get kind(): BondStrategyKind {
    return BondStrategyKind.of(this.kindRaw) ?? 'bullet'
  }

  async load(): Promise<void> {
    if (this.loaded) return
    const current = await this.store.strategy(this.portfolioID, this.kindRaw)
    if (!current) {
      this.isMissing = true
      this.changed()
      return
    }
    this.entity = current
    this.budgetText = current.budget.gt(0) ? plainText(current.budget) : ''
    this.payload = normalized(decodedPayload(current), this.kind, this.now())
    this.positions = await this.portfolioStore.positions(this.portfolioID)
    this.cachedBonds = new Map((await this.bondStore.bonds(current.exchangeIDRaw)).map((b) => [b.symbol, b]))
    this.loaded = true
    this.changed()
  }

  get bucketCount(): number {
    return this.payload.buckets.length
  }

  bonds(bucket: number): RungBond[] {
    return this.payload.buckets[bucket] ?? []
  }

  /** Budget share of a bucket (fractions summing to 1). */
  share(bucket: number): Decimal {
    if (this.kind !== 'barbell') return ONE
    const short = over(d(this.payload.shortSharePercent ?? 50), HUNDRED)
    return bucket === 0 ? short : ONE.minus(short)
  }

  window(bucket: number): BucketWindow {
    return windows(this.payload, this.kind, this.now())[bucket] ?? UNBOUNDED
  }

  async setBudget(text: string): Promise<void> {
    this.budgetText = text
    if (this.entity) this.entity = { ...this.entity, budget: parseBudget(text) }
    this.changed()
    await this.persist()
  }

  setTargetDate(date: Temporal.Instant) { return this.update((p) => ({ ...p, targetDate: date })) }

  setWindowMonths(months: number) { return this.update((p) => ({ ...p, windowMonths: clamp(months, 1, 24) })) }

  setShortShare(percent: number) { return this.update((p) => ({ ...p, shortSharePercent: clamp(percent, 10, 90) })) }

  setShortMaxYears(years: number) { return this.update((p) => ({ ...p, shortMaxYears: clamp(years, 1, 10) })) }

  setLongMinYears(years: number) {
    return this.update((p) => ({ ...p, longMinYears: Math.max(p.shortMaxYears ?? 3, Math.min(30, years)) }))
  }

  private async update(change: (payload: BondStrategyPayload) => BondStrategyPayload): Promise<void> {
    this.payload = change(this.payload)
    this.changed()
    await this.persist()
  }

  private withBucket(bucket: number, change: (bonds: RungBond[]) => RungBond[]): void {
    this.payload = { ...this.payload, buckets: this.payload.buckets.map((bonds, index) => (index === bucket ? change(bonds) : bonds)) }
    this.changed()
  }

  async addBond(summary: BondSummary, bucket: number): Promise<void> {
    if (bucket < 0 || bucket >= this.payload.buckets.length || this.bonds(bucket).some((b) => b.symbol === summary.symbol)) return
    this.withBucket(bucket, (bonds) => [...bonds, toRungBond(summary)])
    const row = await new StrategyPortfolio(this.portfolioStore, this.bondStore, this.exchange).ensureCacheRow(summary)
    this.cachedBonds = new Map(this.cachedBonds).set(row.symbol, row)
    await this.persist()
  }

  async removeBond(bondIndex: number, bucket: number): Promise<void> {
    if (bondIndex < 0 || bondIndex >= this.bonds(bucket).length) return
    this.withBucket(bucket, (bonds) => bonds.filter((_, i) => i !== bondIndex))
    await this.persist()
  }

  async setPrice(text: string, bondIndex: number, bucket: number): Promise<void> {
    if (bondIndex < 0 || bondIndex >= this.bonds(bucket).length) return
    // The user typed their own price: the fallback warning is stale.
    this.withBucket(bucket, (bonds) => bonds.map((b, i) => (i === bondIndex ? { ...b, priceString: text, isPriceFallback: null } : b)))
    await this.persist()
  }

  hasFallbackPrices(bucket: number): boolean {
    return this.bonds(bucket).some((b) => b.isPriceFallback === true)
  }

  /** Re-seed from the portfolio's CURRENT positions, discarding the draft's edits. Parameters stay. */
  async resetToPortfolio(): Promise<void> {
    this.positions = await this.portfolioStore.positions(this.portfolioID)
    const buckets = await seededBuckets(this.kind, windows(this.payload, this.kind, this.now()), this.positions, this.bondStore, this.exchange)
    this.payload = { ...this.payload, buckets }
    this.changed()
    await this.persist()
  }

  /** Positions seated in no bucket: the user must SEE what the plan leaves out. */
  get unassignedPositions(): BondPositionEntity[] {
    const seated = new Set(this.payload.buckets.flat().map((b) => b.symbol))
    return this.positions.filter((p) => p.quantity > 0 && !seated.has(p.symbol))
  }

  get emptyBucketCount(): number {
    return this.payload.buckets.filter((b) => b.length === 0).length
  }

  private candidate(symbol: string, next: Temporal.Instant | null, period: number | null): BondIncomeCandidate | null {
    if (next == null || period == null || period <= 0) return null
    return { symbol, months: BondIncome.couponMonths(next, period, LadderGrid.zone) }
  }

  /** Months (1...12) the seated bonds pay coupons in: the income strategy's core readout. */
  get coveredMonths(): Set<number> {
    const candidates: BondIncomeCandidate[] = []
    for (const bond of this.payload.buckets.flat()) {
      const cached = this.cachedBonds.get(bond.symbol)
      const candidate = cached ? this.candidate(bond.symbol, cached.nextCouponDate, cached.couponPeriodDays) : null
      if (candidate) candidates.push(candidate)
    }
    return BondIncome.coverage(candidates)
  }

  /** Greedily add market bonds until every month is covered. False when no market list. */
  async autoFillIncome(): Promise<boolean> {
    if (this.kind !== 'income') return false
    const list = await this.market()
    if (list.length === 0) return false
    const seated = new Set(this.payload.buckets.flat().map((b) => b.symbol))
    const open = list.filter((b) => !seated.has(b.symbol))
    const bySymbol = new Map(open.map((b) => [b.symbol, b]))
    const already = this.coveredMonths
    // Cover only what the current picks leave open.
    const candidates: BondIncomeCandidate[] = []
    for (const bond of open) {
      const candidate = this.candidate(bond.symbol, bond.nextCouponDate, bond.couponPeriodDays)
      if (candidate) candidates.push({ symbol: candidate.symbol, months: new Set([...candidate.months].filter((m) => !already.has(m))) })
    }
    for (const pick of BondIncome.greedyCover(candidates)) {
      const summary = bySymbol.get(pick.symbol)
      if (summary) await this.addBond(summary, 0)
    }
    return true
  }

  /** Replace the portfolio's positions with the allocation. False without a valid allocation. */
  async applyToPortfolio(keepingUnassigned = false): Promise<boolean> {
    const output = this.output
    if (!output) return false
    const entries = output.bucketAllocations.flatMap((b) => b.entries.map((e): [RungBond, number] => [e.bond, e.quantity]))
    await new StrategyPortfolio(this.portfolioStore, this.bondStore, this.exchange).apply(this.portfolioID, entries, keepingUnassigned, this.now())
    this.positions = await this.portfolioStore.positions(this.portfolioID)
    this.changed()
    return true
  }

  /** Remove the strategy. The positions stay. */
  async deleteStrategy(): Promise<boolean> {
    if (!this.entity) return false
    await this.store.delete(this.entity)
    await new StrategyPortfolio(this.portfolioStore, this.bondStore, this.exchange).convertToManual(this.portfolioID)
    return true
  }

  private async persist(): Promise<void> {
    if (!this.entity) return
    const updated = { ...this.entity, payloadJSON: encodePayload(this.payload), updatedAt: this.now() }
    this.entity = updated
    await this.store.update(updated)
  }

  private market(): Promise<BondSummary[]> {
    this.marketList ??= new BondMarketList(this.registry, this.exchange)
    return this.marketList.load(
      (loading) => { this.isLoadingMarket = loading; this.changed() },
      (error) => { this.errorMessage = error; this.changed() },
    )
  }

  /** Candidates for a bucket: maturity inside its window, earliest first. */
  async candidates(bucket: number, query: string): Promise<BondSummary[]> {
    const list = await this.market()
    const window = this.window(bucket)
    const trimmed = query.trim().toLowerCase()
    const seated = new Set(this.bonds(bucket).map((b) => b.symbol))
    const far = Number.MAX_SAFE_INTEGER
    return list
      .filter((b) =>
        !seated.has(b.symbol) &&
        (this.kind === 'income' || BucketWindow.contains(window, b.maturityDate)) &&
        (trimmed === '' || matchesBond(b, trimmed)))
      .sort((a, b) => (a.maturityDate?.epochMilliseconds ?? far) - (b.maturityDate?.epochMilliseconds ?? far))
  }

  /**
   * Null until the budget parses, a bucket holds a bond, and every seated bond has a valid price.
   * Each bucket gets its share (an empty bucket's stays uninvested), split evenly across its bonds.
   */
  get output(): BucketOutput | null {
    const budget = parseDecimal(this.budgetText)
    if (budget == null || budget.lte(0)) return null
    if (this.payload.buckets.every((b) => b.length === 0)) return null
    let total = ZERO
    const allocations: BucketAllocation[] = []
    for (const [index, bonds] of this.payload.buckets.entries()) {
      if (bonds.length === 0) continue
      const bucketBudget = budget.times(this.share(index))
      const entries = allocate(bucketBudget, bonds)
      if (!entries) return null
      const cost = entries.reduce((sum, e) => sum.plus(e.cost), ZERO)
      total = total.plus(cost)
      allocations.push({ index, budget: bucketBudget, entries, cost })
    }
    return { bucketAllocations: allocations, totalCost: total, remainder: budget.minus(total) }
  }
}
