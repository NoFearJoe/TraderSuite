import { Temporal } from 'temporal-polyfill'
import type { ContractSpec } from '../core/ContractSpec'
import { CMEAdapter } from '../exchange/CME'
import { EurexAdapter, SGXAdapter } from '../exchange/EurexSGX'
import { ExchangeRegistry } from '../exchange/ExchangeRegistry'
import { ExchangeError, ExchangeID, type ExchangeAdapter } from '../exchange/ExchangeTypes'
import { MoexAdapter } from '../exchange/MoexAdapter'
import { BondStore } from '../persistence/BondStore'
import type { KeyValueStore } from '../persistence/KeyValueStore'
import { PortfolioStore } from '../persistence/PortfolioStore'
import {
  BondStrategyStore, CalcDraftStore, LadderStore, OptionStrategyStore, SpecCache, TradeJournalStore,
  WatchlistStore,
} from '../persistence/Stores'
import { CachedSpecEntity, type TradeEntity } from '../persistence/Entities'
import type { TraderSuiteDatabase } from '../persistence/TraderSuiteDatabase'
import { ExchangeAvailabilityPolicy } from './Availability'
import { Observable } from '../ui/Observable'
import { PlanningScope } from './TradeJournal'
import { InsightThresholds } from './TradeInsights'
import { type Deposit, Deposits } from './Deposits'

/** A spec lookup failure (Android `SpecProvider.ProviderError`). */
export class SpecProviderError extends Error {
  readonly kind: 'noAdapter' | 'unavailable'
  constructor(kind: 'noAdapter' | 'unavailable', message: string) {
    super(message)
    this.name = 'SpecProviderError'
    this.kind = kind
  }
}

/**
 * Bridges the browser's [SpecCache] with live exchange adapters: callers get a cached value when fresh,
 * a network fetch when not, and the last-known cached value when offline.
 */
export class SpecProvider {
  private readonly cache: SpecCache
  private readonly registry: ExchangeRegistry

  constructor(cache: SpecCache, registry: ExchangeRegistry) {
    this.cache = cache
    this.registry = registry
  }

  async spec(
    symbol: string,
    exchange: ExchangeID,
    maxAge: Temporal.Duration = SpecCache.DEFAULT_MAX_AGE,
    now: Temporal.Instant = Temporal.Now.instant(),
  ): Promise<ContractSpec> {
    const raw = ExchangeID.info(exchange).rawValue
    const fresh = await this.cache.freshSpec({ symbol, exchangeIDRaw: raw, maxAge, now })
    if (fresh) return fresh
    const adapter = this.registry.adapter(exchange)
    if (!adapter) {
      const cached = await this.cache.entity(symbol, raw)
      if (cached) return CachedSpecEntity.asContractSpec(cached)
      throw new SpecProviderError('noAdapter', `no adapter for ${exchange}`)
    }
    try {
      const spec = await adapter.fetchSpec(symbol)
      await this.cache.upsert({ spec, exchangeIDRaw: raw, now })
      return spec
    } catch (e) {
      if (!(e instanceof ExchangeError)) throw e
      const cached = await this.cache.entity(symbol, raw)
      if (cached) return CachedSpecEntity.asContractSpec(cached)
      throw new SpecProviderError('unavailable', `${symbol}: ${e.message}`)
    }
  }

  /** Force a refresh, bypassing cache freshness. Still falls back to a cached value when offline. */
  refreshSpec(symbol: string, exchange: ExchangeID, now: Temporal.Instant = Temporal.Now.instant()): Promise<ContractSpec> {
    return this.spec(symbol, exchange, Temporal.Duration.from({ seconds: -1 }), now)
  }
}

/**
 * Composition root shared across screens (Android `AppEnvironment`): the stores, the cache-first
 * [SpecProvider], the exchange registry, and the persisted selection (exchange + the deposit amount typed
 * per exchange). Web differences: everything is free (no subscription, no paywall), there are no reminders
 * and no analytics, every exchange is offered to everyone, the tab is the URL, not a preference, and
 * there are no saved deposits: the calculators take the deposit as a typed amount (product owner,
 * 2026-11-17).
 */
export class AppEnvironment extends Observable {
  readonly database: TraderSuiteDatabase
  readonly registry: ExchangeRegistry
  readonly preferences: KeyValueStore

  readonly watchlist: WatchlistStore
  readonly calcDrafts: CalcDraftStore
  readonly trades: TradeJournalStore
  readonly specCache: SpecCache
  readonly bonds: BondStore
  readonly portfolios: PortfolioStore
  readonly ladders: LadderStore
  readonly bondStrategies: BondStrategyStore
  readonly optionStrategies: OptionStrategyStore
  readonly specProvider: SpecProvider

  /** Exchanges the switchers list, in order: what the registry has. */
  readonly availableExchanges: ExchangeID[]

  private exchangeState: ExchangeID

  constructor(args: {
    database: TraderSuiteDatabase
    registry: ExchangeRegistry
    preferences: KeyValueStore
    /** The browser's language tag; picks the first-visit exchange. */
    languageTag?: string | null
  }) {
    super()
    this.database = args.database
    this.registry = args.registry
    this.preferences = args.preferences
    this.watchlist = new WatchlistStore(args.database)
    this.calcDrafts = new CalcDraftStore(args.database)
    this.trades = new TradeJournalStore(args.database)
    this.specCache = new SpecCache(args.database)
    this.bonds = new BondStore(args.database)
    this.portfolios = new PortfolioStore(args.database)
    this.ladders = new LadderStore(args.database)
    this.bondStrategies = new BondStrategyStore(args.database)
    this.optionStrategies = new OptionStrategyStore(args.database)
    this.specProvider = new SpecProvider(this.specCache, args.registry)

    this.availableExchanges = ExchangeID.entries.filter((id) => args.registry.registeredExchanges.includes(id))
    const saved = ExchangeID.fromRawValue(args.preferences.getString(EXCHANGE_KEY) ?? '')
    const regional = ExchangeAvailabilityPolicy.defaultExchange(args.languageTag)
    this.exchangeState =
      (saved && this.availableExchanges.includes(saved) ? saved : null) ??
      (this.availableExchanges.includes(regional) ? regional : null) ??
      this.availableExchanges[0] ??
      ExchangeID.CME
  }

  /** Every paid feature of the apps is free on the website. */
  readonly isSubscribed = true

  /** The first-visit exchange for the browser's language (bonds/options tabs default to it too). */
  get defaultExchange(): ExchangeID {
    return this.exchangeState
  }

  /** The exchange the futures tab shows. */
  get selectedExchange(): ExchangeID {
    return this.exchangeState
  }

  set selectedExchange(value: ExchangeID) {
    this.exchangeState = value
    this.preferences.putString(EXCHANGE_KEY, ExchangeID.info(value).rawValue)
    this.changed()
  }

  /**
   * The amount typed on one exchange, as typed. Futures: the selected deposit's balance (see
   * [deposits]); the option card keeps its own typed amount, as the apps keep options money apart.
   */
  depositText(exchange: ExchangeID, use: DepositUse): string {
    if (use === 'futures') return this.selectedDeposit(exchange).balanceText
    return this.preferences.getString(depositKey(exchange, use)) ?? ''
  }

  setDepositText(exchange: ExchangeID, use: DepositUse, text: string): void {
    if (use === 'futures') {
      const deposit = this.selectedDeposit(exchange)
      this.saveDeposit(exchange, { ...deposit, balanceText: text.trim() === '' ? '' : text })
      return
    }
    this.preferences.putString(depositKey(exchange, use), text.trim() === '' ? null : text)
  }

  /**
   * The futures deposits of [exchange], in the user's order; never empty. The first visit after
   * deposits arrived turns the typed amount into the first deposit (no name: the UI's default), and
   * the trades saved before then join it.
   */
  deposits(exchange: ExchangeID): Deposit[] {
    const key = depositsKey(exchange)
    const stored = Deposits.decode(this.preferences.getString(key))
    if (stored.length > 0) return stored
    const legacy = depositKey(exchange, 'futures')
    const first = Deposits.make({ balanceText: this.preferences.getString(legacy) ?? '' })
    this.preferences.putString(key, Deposits.encode([first]))
    this.preferences.putString(legacy, null)
    void this.trades.adoptDeposit(ExchangeID.info(exchange).rawValue, first.id).catch(() => undefined)
    return [first]
  }

  /** The deposit the futures tools of [exchange] use: the one picked last, else the first. */
  selectedDeposit(exchange: ExchangeID): Deposit {
    const list = this.deposits(exchange)
    const id = this.preferences.getString(selectedDepositKey(exchange))
    return list.find((it) => it.id === id) ?? list[0]
  }

  selectDeposit(exchange: ExchangeID, id: string): void {
    if (!this.deposits(exchange).some((it) => it.id === id)) return
    this.preferences.putString(selectedDepositKey(exchange), id)
    this.changed()
  }

  /** Add [deposit], or replace the one with its id. */
  saveDeposit(exchange: ExchangeID, deposit: Deposit): void {
    const list = this.deposits(exchange)
    const next = list.some((it) => it.id === deposit.id) ? list.map((it) => (it.id === deposit.id ? deposit : it)) : [...list, deposit]
    this.preferences.putString(depositsKey(exchange), Deposits.encode(next))
    this.changed()
  }

  /**
   * Delete a deposit and its trades (the caller confirms). The last one stays: there is always a
   * deposit to size from.
   */
  async deleteDeposit(exchange: ExchangeID, id: string): Promise<void> {
    const list = this.deposits(exchange)
    const deposit = list.find((it) => it.id === id)
    if (!deposit || list.length <= 1) return
    const raw = ExchangeID.info(exchange).rawValue
    const trades = (await this.trades.trades(raw)).filter((it) => Deposits.owns(list, deposit, it))
    for (const trade of trades) await this.trades.delete(trade)
    // A trade saved before deposits belongs to the first one: pin it before the first may change.
    await this.trades.adoptDeposit(raw, list[0].id)
    this.preferences.putString(depositsKey(exchange), Deposits.encode(list.filter((it) => it.id !== id)))
    this.changed()
  }

  /** Whether [trade] belongs to the deposit with [depositId] on its exchange. */
  depositOwns(exchange: ExchangeID, depositId: string, trade: TradeEntity): boolean {
    const list = this.deposits(exchange)
    const deposit = list.find((it) => it.id === depositId)
    return deposit != null && Deposits.owns(list, deposit, trade)
  }

  /** Which trades the planning sums count, kept across visits. */
  get planningScope(): PlanningScope {
    return PlanningScope.of(this.preferences.getString(PLANNING_SCOPE_KEY))
  }

  set planningScope(value: PlanningScope) {
    this.preferences.putString(PLANNING_SCOPE_KEY, value === PlanningScope.DEFAULT ? null : value)
    this.changed()
  }

  /** The limits the planning insights fire at, as the user set them (defaults until changed). */
  get insightThresholds(): InsightThresholds {
    return InsightThresholds.decode(this.preferences.getString(INSIGHT_THRESHOLDS_KEY))
  }

  set insightThresholds(value: InsightThresholds) {
    this.preferences.putString(INSIGHT_THRESHOLDS_KEY, InsightThresholds.encode(value))
    this.changed()
  }

  /** CME + Eurex + SGX + MOEX for everyone (no region restriction on the website). */
  static makeDefaultRegistry(adapters?: ExchangeAdapter[]): ExchangeRegistry {
    return new ExchangeRegistry(adapters ?? [new MoexAdapter(), new CMEAdapter(), new EurexAdapter(), new SGXAdapter()])
  }
}

const EXCHANGE_KEY = 'app.selectedExchange'
const PLANNING_SCOPE_KEY = 'app.planning.scope'
const INSIGHT_THRESHOLDS_KEY = 'app.planning.insightThresholds'
/** Which calculators a typed deposit serves. */
export type DepositUse = 'futures' | 'options'
const depositKey = (exchange: ExchangeID, use: DepositUse) => `app.deposit.${use}.${ExchangeID.info(exchange).rawValue}`
const depositsKey = (exchange: ExchangeID) => `app.deposits.futures.${ExchangeID.info(exchange).rawValue}`
const selectedDepositKey = (exchange: ExchangeID) => `app.deposits.futures.selected.${ExchangeID.info(exchange).rawValue}`
