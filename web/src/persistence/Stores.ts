import { Temporal } from 'temporal-polyfill'
import { type Decimal, ZERO } from '../core/decimal'
import type { ContractSpec } from '../core/ContractSpec'
import {
  BondLadderEntity,
  BondStrategyEntity,
  CachedSpecEntity,
  CalcDraftEntity,
  OptionStrategyEntity,
  TradeEntity,
  TradeStatus,
  type TakeProfitLevel,
  type UUID,
  WatchlistEntity,
  nowInstant,
} from './Entities'
import { Codecs, type TraderSuiteDatabase, ascending, descending, updateRow, updateRows } from './TraderSuiteDatabase'

/*
 * Entities are immutable: a store method that changes a row returns the new value, and a caller
 * editing fields hands the copy back through `update`. Find-then-write operations run in a
 * transaction, so concurrent callers can't both insert the same row.
 *
 * Every read is a Dexie read, so `useLiveQuery(() => store.x(...))` observes it live.
 */

const ms = (instant: Temporal.Instant) => instant.epochMilliseconds

/** "ORDER BY sortOrder, createdAt DESC". */
const userOrder = (a: { sortOrder: number; createdAt: number }, b: { sortOrder: number; createdAt: number }) =>
  ascending(a.sortOrder, b.sortOrder) || descending(a.createdAt, b.createdAt)

/**
 * CRUD access to the watchlist. An entry tracks an instrument *family* and the currently active
 * front contract, so it survives rollovers after expiration.
 */
export class WatchlistStore {
  private readonly database: TraderSuiteDatabase

  constructor(database: TraderSuiteDatabase) {
    this.database = database
  }

  /** In user order (newest first within an equal order). */
  async all(): Promise<WatchlistEntity[]> {
    const rows = await this.database.watchlist.toArray()
    return rows.sort(userOrder).map(Codecs.watchlist.decode)
  }

  async watchlist(exchangeIDRaw: string): Promise<WatchlistEntity[]> {
    const rows = await this.database.watchlist.where('exchangeIDRaw').equals(exchangeIDRaw).toArray()
    return rows.sort(userOrder).map(Codecs.watchlist.decode)
  }

  /** The entry tracking a family on an exchange, if any (first match: the oldest). */
  async byFamily(family: string, exchangeIDRaw: string): Promise<WatchlistEntity | null> {
    const rows = await this.database.watchlist.where('[exchangeIDRaw+family]').equals([exchangeIDRaw, family]).toArray()
    return firstOldest(rows)
  }

  /** The entry tracking a specific contract on an exchange, if any (first match: the oldest). */
  async bySymbol(symbol: string, exchangeIDRaw: string): Promise<WatchlistEntity | null> {
    const rows = await this.database.watchlist
      .where('[exchangeIDRaw+activeSymbol]')
      .equals([exchangeIDRaw, symbol])
      .toArray()
    return firstOldest(rows)
  }

  /**
   * Add an entry for a specific contract, or refresh the existing one. De-duplication is per
   * *contract* (symbol), so different contracts of the same family coexist. Not a unique index:
   * rolling forward onto an already tracked contract must stay possible.
   */
  async add(args: {
    exchangeIDRaw: string
    family: string
    activeSymbol: string
    displayName?: string | null
    activeExpiration?: Temporal.Instant | null
    iconUrl?: string | null
    now?: Temporal.Instant
  }): Promise<WatchlistEntity> {
    return this.database.transaction('rw', this.database.watchlist, async () => {
      const existing = await this.bySymbol(args.activeSymbol, args.exchangeIDRaw)
      if (existing != null) {
        const refreshed = { ...existing, activeExpiration: args.activeExpiration ?? null, iconUrl: args.iconUrl ?? null }
        await this.database.watchlist.put(Codecs.watchlist.encode(refreshed))
        return refreshed
      }
      const entry = WatchlistEntity({
        exchangeIDRaw: args.exchangeIDRaw,
        family: args.family,
        activeSymbol: args.activeSymbol,
        displayName: args.displayName ?? args.family,
        activeExpiration: args.activeExpiration ?? null,
        iconUrl: args.iconUrl ?? null,
        createdAt: args.now ?? nowInstant(),
      })
      await this.database.watchlist.add(Codecs.watchlist.encode(entry))
      return entry
    })
  }

  /** Roll an entry forward to a new front contract after expiration. */
  async roll(args: {
    entry: WatchlistEntity
    activeSymbol: string
    expiration?: Temporal.Instant | null
    iconUrl?: string | null
  }): Promise<WatchlistEntity> {
    const rolled = {
      ...args.entry,
      activeSymbol: args.activeSymbol,
      activeExpiration: args.expiration ?? null,
      iconUrl: args.iconUrl ?? null,
    }
    await updateRow(this.database.watchlist, Codecs.watchlist.encode(rolled))
    return rolled
  }

  /**
   * Persist an explicit ordering after a drag-to-reorder: each entry's order becomes its index.
   * Pass the entries of a single exchange; other exchanges are untouched.
   */
  async reorder(ordered: WatchlistEntity[]): Promise<void> {
    await updateRows(
      this.database.watchlist,
      ordered.map((entry, index) => Codecs.watchlist.encode({ ...entry, sortOrder: index })),
    )
  }

  /** Persist notification preferences for a tracked entry. Lead days clamp to 0...7. */
  async saveNotification(entry: WatchlistEntity, enabled: boolean, leadDays: number): Promise<WatchlistEntity> {
    const saved = { ...entry, notificationEnabled: enabled, notificationLeadDays: Math.min(Math.max(leadDays, 0), 7) }
    await updateRow(this.database.watchlist, Codecs.watchlist.encode(saved))
    return saved
  }

  async delete(entry: WatchlistEntity): Promise<void> {
    await this.database.watchlist.delete(entry.id)
  }
}

function firstOldest(rows: Parameters<typeof Codecs.watchlist.decode>[0][]): WatchlistEntity | null {
  if (rows.length === 0) return null
  return Codecs.watchlist.decode(rows.reduce((a, b) => (b.createdAt < a.createdAt ? b : a)))
}

/**
 * Per-instrument calculator drafts, so a screen can pre-fill the user's previous inputs. One draft
 * per (exchange, symbol, kind). The payload's shape is owned by the features layer.
 */
export class CalcDraftStore {
  private readonly database: TraderSuiteDatabase

  constructor(database: TraderSuiteDatabase) {
    this.database = database
  }

  async draft(exchangeIDRaw: string, symbol: string, kindRaw: string): Promise<CalcDraftEntity | null> {
    const row = await this.database.calc_drafts.get([exchangeIDRaw, symbol, kindRaw])
    return row === undefined ? null : Codecs.calc_drafts.decode(row)
  }

  async save(args: {
    exchangeIDRaw: string
    symbol: string
    kindRaw: string
    payload: string
    now?: Temporal.Instant
  }): Promise<void> {
    const draft = CalcDraftEntity({
      exchangeIDRaw: args.exchangeIDRaw,
      symbol: args.symbol,
      kindRaw: args.kindRaw,
      payload: args.payload,
      updatedAt: args.now ?? nowInstant(),
    })
    await this.database.calc_drafts.put(Codecs.calc_drafts.encode(draft))
  }

  async delete(exchangeIDRaw: string, symbol: string, kindRaw: string): Promise<void> {
    await this.database.calc_drafts.delete([exchangeIDRaw, symbol, kindRaw])
  }
}

/**
 * On-device cache of contract specifications. Specs change slowly: caching avoids a network
 * round-trip on every calculation and lets the app work offline against the last-known values.
 */
export class SpecCache {
  /** FORTS margin/fee figures are revised at most daily. */
  static readonly DEFAULT_MAX_AGE: Temporal.Duration = Temporal.Duration.from({ hours: 6 })

  private readonly database: TraderSuiteDatabase

  constructor(database: TraderSuiteDatabase) {
    this.database = database
  }

  /** The raw cached entity for a symbol, regardless of age. */
  async entity(symbol: string, exchangeIDRaw: string): Promise<CachedSpecEntity | null> {
    const row = await this.database.cached_specs.get([exchangeIDRaw, symbol])
    return row === undefined ? null : Codecs.cached_specs.decode(row)
  }

  /** A cached spec only if still fresh; null signals the caller to refetch from the exchange. */
  async freshSpec(args: {
    symbol: string
    exchangeIDRaw: string
    maxAge?: Temporal.Duration
    now?: Temporal.Instant
  }): Promise<ContractSpec | null> {
    const entity = await this.entity(args.symbol, args.exchangeIDRaw)
    if (entity == null) return null
    const maxAge = args.maxAge ?? SpecCache.DEFAULT_MAX_AGE
    const age = ms(args.now ?? nowInstant()) - ms(entity.updatedAt)
    return age <= maxAge.total('milliseconds') ? CachedSpecEntity.asContractSpec(entity) : null
  }

  /** Insert or refresh the cached spec for a symbol, stamping `updatedAt`. */
  async upsert(args: {
    spec: ContractSpec
    exchangeIDRaw: string
    isPerpetual?: boolean
    expiration?: Temporal.Instant | null
    now?: Temporal.Instant
  }): Promise<CachedSpecEntity> {
    const entity = CachedSpecEntity({
      symbol: args.spec.symbol,
      exchangeIDRaw: args.exchangeIDRaw,
      minStep: args.spec.minStep,
      stepPrice: args.spec.stepPrice,
      initialMargin: args.spec.initialMargin,
      exchangeFeePerSide: args.spec.exchangeFeePerSide ?? ZERO,
      isPerpetual: args.isPerpetual ?? false,
      expiration: args.expiration ?? null,
      updatedAt: args.now ?? nowInstant(),
    })
    await this.database.cached_specs.put(Codecs.cached_specs.encode(entity))
    return entity
  }

  /** Drop cache entries older than [maxAge]. Returns the number removed. */
  async purgeStale(maxAge: Temporal.Duration = SpecCache.DEFAULT_MAX_AGE, now: Temporal.Instant = nowInstant()): Promise<number> {
    const cutoff = ms(now) - maxAge.total('milliseconds')
    return this.database.cached_specs.where('updatedAt').below(cutoff).delete()
  }
}

/** CRUD access to the trade journal. */
export class TradeJournalStore {
  private readonly database: TraderSuiteDatabase

  constructor(database: TraderSuiteDatabase) {
    this.database = database
  }

  /** All trades, newest first (open and closed alike). */
  async all(): Promise<TradeEntity[]> {
    const rows = await this.database.trades.toArray()
    return rows.sort((a, b) => descending(a.openedAt, b.openedAt)).map(Codecs.trades.decode)
  }

  async trades(exchangeIDRaw: string): Promise<TradeEntity[]> {
    const rows = await this.database.trades.where('exchangeIDRaw').equals(exchangeIDRaw).toArray()
    return rows.sort((a, b) => descending(a.openedAt, b.openedAt)).map(Codecs.trades.decode)
  }

  /**
   * An already-saved OPEN trade with the same plan — same contract, direction and prices. Prevents
   * duplicate journal entries; closed trades don't count, so re-trading a setup can be journaled.
   */
  async openTrade(args: {
    exchangeIDRaw: string
    symbol: string
    directionRaw: string
    entryPrice: Decimal
    stopPrice: Decimal
  }): Promise<TradeEntity | null> {
    const planKey = TradeEntity.planKey(args)
    const row = await this.database.trades
      .where('[exchangeIDRaw+statusRaw+planKey]')
      .equals([args.exchangeIDRaw, TradeStatus.OPEN, planKey])
      .first()
    return row === undefined ? null : Codecs.trades.decode(row)
  }

  /**
   * Web: an already-saved trade with the same plan that isn't closed yet (planned or open), the one a
   * calculator shows the status of. Planned first: it is the one a calculator's inputs still describe.
   */
  async activeTrade(args: {
    exchangeIDRaw: string
    symbol: string
    directionRaw: string
    entryPrice: Decimal
    stopPrice: Decimal
  }): Promise<TradeEntity | null> {
    const planKey = TradeEntity.planKey(args)
    for (const status of TradeStatus.active) {
      const row = await this.database.trades
        .where('[exchangeIDRaw+statusRaw+planKey]')
        .equals([args.exchangeIDRaw, status, planKey])
        .first()
      if (row !== undefined) return Codecs.trades.decode(row)
    }
    return null
  }

  /** Web: every not-yet-closed trade with the plan, planned first (see [activeTrade]). */
  async activeTrades(args: {
    exchangeIDRaw: string
    symbol: string
    directionRaw: string
    entryPrice: Decimal
    stopPrice: Decimal
  }): Promise<TradeEntity[]> {
    const planKey = TradeEntity.planKey(args)
    const found: TradeEntity[] = []
    for (const status of TradeStatus.active) {
      const rows = await this.database.trades.where('[exchangeIDRaw+statusRaw+planKey]').equals([args.exchangeIDRaw, status, planKey]).toArray()
      found.push(...rows.map(Codecs.trades.decode))
    }
    return found
  }

  /** One trade by id; null once deleted. */
  async trade(id: UUID): Promise<TradeEntity | null> {
    const row = await this.database.trades.get(id)
    return row === undefined ? null : Codecs.trades.decode(row)
  }

  /**
   * Insert a new trade: open by default (the apps' journal), planned from the web's calculators. The
   * take-profit levels and the margin per lot are the web's additions.
   */
  async add(args: {
    exchangeIDRaw: string
    family: string
    symbol: string
    depositID: UUID | null
    currencyCode: string
    directionRaw: string
    entryPrice: Decimal
    stopPrice: Decimal
    lots: number
    riskPercent: Decimal
    plannedRisk: Decimal
    minStep: Decimal
    stepPrice: Decimal
    commissionRoundTripPerLot: Decimal
    statusRaw?: TradeStatus
    takeProfits?: readonly TakeProfitLevel[]
    initialMargin?: Decimal
    now?: Temporal.Instant
  }): Promise<TradeEntity> {
    const { now, ...fields } = args
    const trade = TradeEntity({
      ...fields,
      statusRaw: args.statusRaw ?? TradeStatus.OPEN,
      takeProfits: args.takeProfits ?? [],
      initialMargin: args.initialMargin ?? ZERO,
      openedAt: now ?? nowInstant(),
      planKey: TradeEntity.planKey(args),
    })
    await this.database.trades.add(Codecs.trades.encode(trade))
    return trade
  }

  /**
   * Mark a trade closed with its exit price and the computed money result. The result comes from
   * the caller (`TradePerformance`); the store only persists it.
   */
  async close(args: {
    trade: TradeEntity
    exitPrice: Decimal
    profit: Decimal
    closedAt?: Temporal.Instant
  }): Promise<TradeEntity> {
    const closed = {
      ...args.trade,
      exitPrice: args.exitPrice,
      profit: args.profit,
      closedAt: args.closedAt ?? nowInstant(),
      statusRaw: TradeStatus.CLOSED,
    }
    await this.update(closed)
    return closed
  }

  /**
   * Web: move a planned trade into progress. The trade is entered now, so [openedAt] is restamped. Any
   * other move is a no-op: closing goes through [close], and a trade never goes back.
   */
  async markOpen(trade: TradeEntity, now: Temporal.Instant = nowInstant()): Promise<TradeEntity> {
    if (TradeEntity.status(trade) !== TradeStatus.PLANNED) return trade
    const open = { ...trade, statusRaw: TradeStatus.OPEN, openedAt: now }
    await this.update(open)
    return open
  }

  /** Web: close without a result (the exit price was left blank). */
  async closeWithoutResult(trade: TradeEntity, closedAt: Temporal.Instant = nowInstant()): Promise<TradeEntity> {
    const closed = { ...trade, exitPrice: null, profit: null, closedAt, statusRaw: TradeStatus.CLOSED }
    await this.update(closed)
    return closed
  }

  /** Web: give the trades of an exchange saved before deposits ([depositID] null) to [depositID]. */
  async adoptDeposit(exchangeIDRaw: string, depositID: UUID): Promise<void> {
    await this.database.trades
      .where('exchangeIDRaw').equals(exchangeIDRaw)
      .filter((row) => row.depositID == null)
      .modify({ depositID })
  }

  /** Web: hide a trade from the planning screen's totals, or show it again. */
  async setHidden(trade: TradeEntity, isHidden: boolean): Promise<TradeEntity> {
    const next = { ...trade, isHidden }
    await this.update(next)
    return next
  }

  /** Web: mark the stop of a trade in progress as moved to the entry price, or back where planned. */
  async setStopAtBreakeven(trade: TradeEntity, stopAtBreakeven: boolean): Promise<TradeEntity> {
    const next = { ...trade, stopAtBreakeven }
    await this.update(next)
    return next
  }

  async update(trade: TradeEntity): Promise<void> {
    await updateRow(this.database.trades, Codecs.trades.encode(trade))
  }

  async delete(trade: TradeEntity): Promise<void> {
    await this.database.trades.delete(trade.id)
  }
}

/** CRUD access to saved bond ladders. The rung payload is owned by the features layer. */
export class LadderStore {
  private readonly database: TraderSuiteDatabase

  constructor(database: TraderSuiteDatabase) {
    this.database = database
  }

  /** Newest first. */
  async all(exchangeIDRaw: string): Promise<BondLadderEntity[]> {
    const rows = await this.database.bond_ladders.where('exchangeIDRaw').equals(exchangeIDRaw).toArray()
    return rows.sort((a, b) => descending(a.createdAt, b.createdAt)).map(Codecs.bond_ladders.decode)
  }

  /** The portfolio's ladder, if built (one per portfolio). */
  async ladder(portfolioID: UUID): Promise<BondLadderEntity | null> {
    const row = await this.database.bond_ladders.where('portfolioID').equals(portfolioID).first()
    return row === undefined ? null : Codecs.bond_ladders.decode(row)
  }

  async create(args: {
    exchangeIDRaw: string
    portfolioID?: UUID | null
    name: string
    startDate: Temporal.Instant
    stepMonths: number
    rungCount: number
    budget?: Decimal
    rungsJSON?: string
    now?: Temporal.Instant
  }): Promise<BondLadderEntity> {
    const ladder = BondLadderEntity({
      exchangeIDRaw: args.exchangeIDRaw,
      portfolioID: args.portfolioID ?? null,
      name: args.name,
      budget: args.budget ?? ZERO,
      startDate: args.startDate,
      stepMonths: args.stepMonths,
      rungCount: args.rungCount,
      rungsJSON: args.rungsJSON ?? '',
      createdAt: args.now ?? nowInstant(),
    })
    await this.database.bond_ladders.add(Codecs.bond_ladders.encode(ladder))
    return ladder
  }

  /** Persist the editor's changes (budget, rung payload). */
  async update(ladder: BondLadderEntity): Promise<void> {
    await updateRow(this.database.bond_ladders, Codecs.bond_ladders.encode(ladder))
  }

  async delete(ladder: BondLadderEntity): Promise<void> {
    await this.database.bond_ladders.delete(ladder.id)
  }
}

/**
 * CRUD access to saved bond-portfolio bucket strategies (bullet, barbell, income). The payload is
 * owned by the features layer. One strategy per kind per portfolio.
 */
export class BondStrategyStore {
  private readonly database: TraderSuiteDatabase

  constructor(database: TraderSuiteDatabase) {
    this.database = database
  }

  /** Every strategy built on one portfolio, oldest first (stable cell order). */
  async strategies(portfolioID: UUID): Promise<BondStrategyEntity[]> {
    const rows = await this.database.bond_strategies.where('portfolioID').equals(portfolioID).toArray()
    return rows.sort((a, b) => ascending(a.createdAt, b.createdAt)).map(Codecs.bond_strategies.decode)
  }

  /** Every bucket strategy on one exchange: the orphan purge must keep rows ANY draft references. */
  async all(exchangeIDRaw: string): Promise<BondStrategyEntity[]> {
    const rows = await this.database.bond_strategies.where('exchangeIDRaw').equals(exchangeIDRaw).toArray()
    return rows.map(Codecs.bond_strategies.decode)
  }

  /** The portfolio's strategy of one kind, if built. */
  async strategy(portfolioID: UUID, kindRaw: string): Promise<BondStrategyEntity | null> {
    const row = await this.database.bond_strategies.where('[portfolioID+kindRaw]').equals([portfolioID, kindRaw]).first()
    return row === undefined ? null : Codecs.bond_strategies.decode(row)
  }

  async create(args: {
    exchangeIDRaw: string
    portfolioID: UUID | null
    kindRaw: string
    name: string
    budget?: Decimal
    payloadJSON?: string
    now?: Temporal.Instant
  }): Promise<BondStrategyEntity> {
    const now = args.now ?? nowInstant()
    const strategy = BondStrategyEntity({
      exchangeIDRaw: args.exchangeIDRaw,
      portfolioID: args.portfolioID,
      kindRaw: args.kindRaw,
      name: args.name,
      budget: args.budget ?? ZERO,
      payloadJSON: args.payloadJSON ?? '',
      createdAt: now,
      updatedAt: now,
    })
    await this.database.bond_strategies.add(Codecs.bond_strategies.encode(strategy))
    return strategy
  }

  /** Persist the editor's changes (budget, payload). */
  async update(strategy: BondStrategyEntity): Promise<void> {
    await updateRow(this.database.bond_strategies, Codecs.bond_strategies.encode(strategy))
  }

  async delete(strategy: BondStrategyEntity): Promise<void> {
    await this.database.bond_strategies.delete(strategy.id)
  }
}

/** CRUD access to saved option strategies. The leg payload is owned by the features layer. */
export class OptionStrategyStore {
  private readonly database: TraderSuiteDatabase

  constructor(database: TraderSuiteDatabase) {
    this.database = database
  }

  /** Most recently edited first. */
  async all(exchangeIDRaw: string): Promise<OptionStrategyEntity[]> {
    const rows = await this.database.option_strategies.where('exchangeIDRaw').equals(exchangeIDRaw).toArray()
    return rows.sort((a, b) => descending(a.updatedAt, b.updatedAt)).map(Codecs.option_strategies.decode)
  }

  async create(args: {
    exchangeIDRaw: string
    underlyingFamily: string
    name: string
    legsJSON?: string
    now?: Temporal.Instant
  }): Promise<OptionStrategyEntity> {
    const now = args.now ?? nowInstant()
    const strategy = OptionStrategyEntity({
      exchangeIDRaw: args.exchangeIDRaw,
      underlyingFamily: args.underlyingFamily,
      name: args.name,
      legsJSON: args.legsJSON ?? '',
      createdAt: now,
      updatedAt: now,
    })
    await this.database.option_strategies.add(Codecs.option_strategies.encode(strategy))
    return strategy
  }

  /** Persist the editor's changes (name, leg payload). */
  async update(strategy: OptionStrategyEntity): Promise<void> {
    await updateRow(this.database.option_strategies, Codecs.option_strategies.encode(strategy))
  }

  async delete(strategy: OptionStrategyEntity): Promise<void> {
    await this.database.option_strategies.delete(strategy.id)
  }
}
