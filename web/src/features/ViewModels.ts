import { Temporal } from 'temporal-polyfill'
import type { ContractSpec } from '../core/ContractSpec'
import { type Decimal, d, over } from '../core/decimal'
import type { ExchangeRegistry } from '../exchange/ExchangeRegistry'
import {
  ExchangeError, ExchangeID, type InstrumentSummary, compareExpirations, frontInstrument,
} from '../exchange/ExchangeTypes'
import { TradeEntity, TradeStatus, type WatchlistEntity } from '../persistence/Entities'
import type { TradeJournalStore, WatchlistStore } from '../persistence/Stores'
import type { KeyValueStore } from '../persistence/KeyValueStore'
import { Observable } from '../ui/Observable'
import { SpecProviderError, type AppEnvironment } from './AppEnvironment'
import {
  AveragingCalcDraft, AveragingCalcInputs, type AveragingDisplay, CalcKind, CalcOutcome, LotCalcDraft, LotCalcInputs,
  type LotCalcMode, type LotCalcResult, RiskChoice, TakeProfitInput, type TakeProfitPreview, takeProfitTargets,
} from './Calculators'
import { ExpirationPolicy, type ExpirationStatus } from './Expiration'
import { formatDecimal, parseDecimal } from './Formatting'
import { type Deposit, Deposits } from './Deposits'
import { TradeDirections, TradeFigures, TradeJournal, TradePlan } from './TradeJournal'
import type { UiText } from './ui/Common'

/** `UiText.of` without pulling the UI module into the view models. */
const text = (key: string, ...args: unknown[]): UiText => ({ key, args })

/*
 * View models (Android `ViewModels.kt`) keep plain fields and call `changed()` after a mutation; their
 * work is async methods the screens call, so tests just await them. Store failures reach the screen as
 * a message. Web: no reminders (no notification scheduling) and no analytics.
 */

/** A value snapshot of an instrument, for navigation: a watchlist row can vanish while viewed. */
export interface InstrumentDetail {
  readonly exchange: ExchangeID
  readonly family: string
  readonly symbol: string
  readonly expiration: Temporal.Instant | null
  readonly iconUrl: string | null
}

export const InstrumentDetail = {
  /** Null if the row's stored exchange id is unknown. */
  of(entry: WatchlistEntity): InstrumentDetail | null {
    const exchange = ExchangeID.fromRawValue(entry.exchangeIDRaw)
    return exchange == null
      ? null
      : { exchange, family: entry.family, symbol: entry.activeSymbol, expiration: entry.activeExpiration, iconUrl: entry.iconUrl }
  },
  /** Rebuild an [InstrumentSummary] (e.g. to re-add to the watchlist). */
  asSummary(detail: InstrumentDetail): InstrumentSummary {
    return {
      symbol: detail.symbol,
      family: detail.family,
      displayName: detail.symbol,
      isPerpetual: detail.expiration == null,
      expiration: detail.expiration,
      iconUrl: detail.iconUrl,
    }
  },
}

/** The calculator kinds of the futures tab, as they appear in the URL. */
export type FuturesCalc = 'lot' | 'averaging'
export const FuturesCalc = {
  entries: ['lot', 'averaging'] as const,
  parse(raw: string | null | undefined): FuturesCalc | null {
    return raw === 'lot' || raw === 'averaging' ? raw : null
  },
}

/** What the tab remembers per exchange: the last contract and calculator. */
export interface FuturesMemory {
  readonly family: string
  readonly symbol: string
  readonly calc: FuturesCalc
}

const CALC_KEY = 'futures.calc'
const memoryKey = (exchange: ExchangeID) => `futures.last.${ExchangeID.info(exchange).rawValue}`

export const FuturesMemory = {
  /** The calculator used last on any exchange; lot sizing on a first visit. */
  lastCalc(preferences: KeyValueStore): FuturesCalc {
    return FuturesCalc.parse(preferences.getString(CALC_KEY)) ?? 'lot'
  },
  setLastCalc(preferences: KeyValueStore, calc: FuturesCalc): void {
    preferences.putString(CALC_KEY, calc)
  },
  of(preferences: KeyValueStore, exchange: ExchangeID): FuturesMemory | null {
    try {
      const raw = JSON.parse(preferences.getString(memoryKey(exchange)) ?? 'null') as Partial<FuturesMemory> | null
      const calc = FuturesCalc.parse(raw?.calc)
      if (raw && typeof raw.family === 'string' && typeof raw.symbol === 'string' && calc) {
        return { family: raw.family, symbol: raw.symbol, calc }
      }
    } catch {
      // an unreadable value is no memory
    }
    return null
  },
  /**
   * Where `/futures?exchange=<exchange>` goes: the remembered contract while it's still tracked, else the
   * tracked contract of its family (it rolled over), else the exchange's first row; null with an
   * empty watchlist. The calculator is the remembered one, else the last used anywhere.
   */
  resolve(preferences: KeyValueStore, exchange: ExchangeID, watchlist: readonly WatchlistEntity[]): { detail: InstrumentDetail; calc: FuturesCalc } | null {
    const raw = ExchangeID.info(exchange).rawValue
    const rows = watchlist.filter((it) => it.exchangeIDRaw === raw)
    const memory = FuturesMemory.of(preferences, exchange)
    const entry = (memory && (rows.find((it) => it.activeSymbol === memory.symbol) ?? rows.find((it) => it.family === memory.family))) ?? rows[0]
    const detail = entry ? InstrumentDetail.of(entry) : null
    return detail ? { detail, calc: memory?.calc ?? FuturesMemory.lastCalc(preferences) } : null
  },
  remember(preferences: KeyValueStore, detail: Pick<InstrumentDetail, 'exchange' | 'family' | 'symbol'>, calc: FuturesCalc): void {
    preferences.putString(memoryKey(detail.exchange), JSON.stringify({ family: detail.family, symbol: detail.symbol, calc }))
    preferences.putString(CALC_KEY, calc)
  },
}

const zoneOf = (entry: WatchlistEntity): string =>
  ExchangeID.info(ExchangeID.fromRawValue(entry.exchangeIDRaw) ?? ExchangeID.MOEX).zone

/**
 * Drives the watchlist: tracks instrument families, resolves their current front contract, surfaces
 * expiration status, and rolls expired contracts forward.
 */
export class WatchlistViewModel extends Observable {
  private readonly store: WatchlistStore
  private readonly registry: ExchangeRegistry

  watchlist: readonly WatchlistEntity[] = []
  errorMessage: UiText | null = null
  isWorking = false
  /** Instruments matching the current search query (for adding to the watchlist). */
  searchResults: readonly InstrumentSummary[] = []
  /** True while the instrument list for an exchange is being fetched. */
  isSearching = false

  /** Per exchange, so typing doesn't refetch on each keystroke. */
  private readonly instrumentCache = new Map<ExchangeID, Promise<InstrumentSummary[]>>()
  private started = false
  private searchGeneration = 0

  constructor(store: WatchlistStore, registry: ExchangeRegistry) {
    super()
    this.store = store
    this.registry = registry
  }

  setErrorMessage(message: UiText | null): void {
    this.errorMessage = message
    this.changed()
  }

  async reload(): Promise<void> {
    this.watchlist = await this.store.all()
    this.changed()
  }

  /** Once per view model: load and roll what expired. Returns how many contracts rolled. */
  async start(now: Temporal.Instant = Temporal.Now.instant()): Promise<number> {
    if (this.started) {
      await this.reload()
      return 0
    }
    this.started = true
    await this.reload()
    return this.rolloverExpired(now)
  }

  status(entry: WatchlistEntity, now: Temporal.Instant = Temporal.Now.instant()): ExpirationStatus {
    return ExpirationPolicy.status(entry.activeExpiration, now, undefined, zoneOf(entry))
  }

  /**
   * Filter the exchange's instruments by a free-text query (symbol, family or display name),
   * nearest expiration first. An empty query clears the results.
   */
  async search(rawQuery: string, exchange: ExchangeID): Promise<void> {
    const generation = ++this.searchGeneration
    const query = rawQuery.trim().toLowerCase()
    if (query === '') {
      this.searchResults = []
      this.changed()
      return
    }
    const instruments = await this.instruments(exchange)
    if (generation !== this.searchGeneration) return // a newer query superseded this one
    this.searchResults = instruments
      .filter((it) =>
        it.symbol.toLowerCase().includes(query) ||
        it.family.toLowerCase().includes(query) ||
        it.displayName.toLowerCase().includes(query))
      .sort((a, b) => compareExpirations(a.expiration, b.expiration) || (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0))
    this.changed()
  }

  private instruments(exchange: ExchangeID): Promise<InstrumentSummary[]> {
    const cached = this.instrumentCache.get(exchange)
    if (cached) return cached
    const adapter = this.registry.adapter(exchange)
    if (adapter == null) return Promise.resolve([])
    this.isSearching = true
    this.changed()
    const pending = adapter.fetchInstruments()
      .catch((e: unknown) => {
        if (!(e instanceof ExchangeError)) throw e
        this.instrumentCache.delete(exchange) // retry on the next keystroke
        this.errorMessage = text('error_load_instruments')
        return [] as InstrumentSummary[]
      })
      .finally(() => {
        this.isSearching = false
        this.changed()
      })
    this.instrumentCache.set(exchange, pending)
    return pending
  }

  /**
   * Add a specific contract picked from search: stored directly, without re-resolving the front
   * (we already have the symbol + expiration). Expiration roll-over still applies later.
   */
  async addContract(contract: InstrumentSummary, exchange: ExchangeID): Promise<boolean> {
    this.isWorking = true
    this.changed()
    try {
      await this.store.add({
        exchangeIDRaw: ExchangeID.info(exchange).rawValue,
        family: contract.family,
        activeSymbol: contract.symbol,
        displayName: contract.displayName,
        activeExpiration: contract.expiration,
        iconUrl: contract.iconUrl ?? null,
      })
      this.errorMessage = null
      await this.reload()
      return true
    } finally {
      this.isWorking = false
      this.changed()
    }
  }

  /** Whether a specific contract is already tracked on an exchange. */
  isWatchlist(symbol: string, exchange: ExchangeID): boolean {
    const raw = ExchangeID.info(exchange).rawValue
    return this.watchlist.some((it) => it.activeSymbol === symbol && it.exchangeIDRaw === raw)
  }

  /** Number of tracked instruments on a given exchange. */
  count(exchange: ExchangeID): number {
    const raw = ExchangeID.info(exchange).rawValue
    return this.watchlist.filter((it) => it.exchangeIDRaw === raw).length
  }

  /** Track a new family: resolve its current front contract and store it. */
  async addFamily(args: {
    family: string
    displayName?: string | null
    exchange: ExchangeID
    now?: Temporal.Instant
  }): Promise<boolean> {
    const trimmed = args.family.trim()
    if (trimmed === '') {
      this.setErrorMessage(text('error_empty_instrument_code'))
      return false
    }
    const adapter = this.registry.adapter(args.exchange)
    if (adapter == null) {
      this.setErrorMessage(text('error_exchange_unavailable'))
      return false
    }
    this.isWorking = true
    this.changed()
    try {
      const front = await frontInstrument(adapter, trimmed, args.now ?? Temporal.Now.instant())
      await this.store.add({
        exchangeIDRaw: ExchangeID.info(args.exchange).rawValue,
        family: trimmed,
        activeSymbol: front.symbol,
        displayName: args.displayName ?? trimmed,
        activeExpiration: front.expiration,
        iconUrl: front.iconUrl ?? null,
      })
      this.errorMessage = null
      await this.reload()
      return true
    } catch (e) {
      if (!(e instanceof ExchangeError)) throw e
      this.errorMessage = e.kind === 'instrumentNotFound'
        ? text('error_contract_not_found', trimmed)
        : text('error_load_contract')
      return false
    } finally {
      this.isWorking = false
      this.changed()
    }
  }

  /**
   * Roll one entry to the current front contract. [quiet] suppresses [errorMessage]: BACKGROUND
   * rolls must not surface a banner for a load the user never started.
   */
  async roll(entry: WatchlistEntity, quiet = false, now: Temporal.Instant = Temporal.Now.instant()): Promise<boolean> {
    const exchange = ExchangeID.fromRawValue(entry.exchangeIDRaw)
    const adapter = exchange == null ? null : this.registry.adapter(exchange)
    if (adapter == null) {
      if (!quiet) this.setErrorMessage(text('error_exchange_unavailable'))
      return false
    }
    this.isWorking = true
    this.changed()
    try {
      const front = await frontInstrument(adapter, entry.family, now)
      // Contracts are tracked individually, so the front may already be tracked by another
      // entry. Rolling onto it would duplicate the contract: drop the expired entry instead.
      const alreadyTracked = front.symbol !== entry.activeSymbol && this.watchlist.some((it) =>
        it.id !== entry.id && it.exchangeIDRaw === entry.exchangeIDRaw && it.activeSymbol === front.symbol)
      if (alreadyTracked) {
        await this.store.delete(entry)
      } else {
        await this.store.roll({ entry, activeSymbol: front.symbol, expiration: front.expiration, iconUrl: front.iconUrl ?? null })
      }
      if (!quiet) this.errorMessage = null
      await this.reload()
      return true
    } catch (e) {
      if (!(e instanceof ExchangeError)) throw e
      if (!quiet) this.errorMessage = text('error_update_contract')
      return false
    } finally {
      this.isWorking = false
      this.changed()
    }
  }

  /** Auto-rollover: per-entry failures are skipped silently so one family doesn't block the rest. */
  async rolloverExpired(now: Temporal.Instant = Temporal.Now.instant()): Promise<number> {
    const expired = this.watchlist.filter((it) => this.status(it, now).kind === 'expired')
    let rolled = 0
    for (const entry of expired) if (await this.roll(entry, true, now)) rolled++
    return rolled
  }

  /** Remove the entry tracking a specific contract on an exchange, if present. */
  async removeWatchlist(symbol: string, exchange: ExchangeID): Promise<void> {
    const raw = ExchangeID.info(exchange).rawValue
    const entry = this.watchlist.find((it) => it.activeSymbol === symbol && it.exchangeIDRaw === raw)
    if (entry) await this.remove(entry)
  }

  async remove(entry: WatchlistEntity): Promise<void> {
    await this.store.delete(entry)
    await this.reload()
  }

  /** Persist a displayed (per-exchange) slice of the list in its new order. */
  async reorder(displayed: readonly WatchlistEntity[]): Promise<void> {
    await this.store.reorder([...displayed])
    await this.reload()
  }
}

/**
 * What the lot and averaging calculators share: the contract spec, the exchange's selected deposit
 * (its balance typed here is the deposit's) and the draft.
 */
export class CalcSession extends Observable {
  readonly detail: InstrumentDetail
  private readonly env: AppEnvironment

  spec: ContractSpec | null = null
  isLoadingSpec = false
  specError: UiText | null = null

  constructor(detail: InstrumentDetail, env: AppEnvironment) {
    super()
    this.detail = detail
    this.env = env
  }

  /** The exchange's deposits, and the one the calculators size from. */
  get deposits(): Deposit[] {
    return this.env.deposits(this.detail.exchange)
  }

  get deposit(): Deposit {
    return this.env.selectedDeposit(this.detail.exchange)
  }

  /** The selected deposit's balance as typed, in the exchange's currency. */
  get depositText(): string {
    return this.deposit.balanceText
  }

  /** Size from another deposit; the calculators then take its default risk (see `applyDepositRisk`). */
  selectDeposit(id: string): void {
    this.env.selectDeposit(this.detail.exchange, id)
    this.changed()
  }

  private get exchangeRaw(): string {
    return ExchangeID.info(this.detail.exchange).rawValue
  }

  /** The typed deposit; null while empty or unreadable. */
  get depositBalance(): Decimal | null {
    return parseDecimal(this.depositText)
  }

  get currency(): string {
    return ExchangeID.info(this.detail.exchange).currencyCode
  }

  /** Typed into the selected deposit at once: the other tools and the next visit start from it. */
  setDepositText(text: string): void {
    this.env.setDepositText(this.detail.exchange, 'futures', text)
    this.changed()
  }

  async loadSpec(): Promise<void> {
    this.isLoadingSpec = true
    this.specError = null
    this.changed()
    try {
      this.spec = await this.env.specProvider.spec(this.detail.symbol, this.detail.exchange)
    } catch (e) {
      if (!(e instanceof SpecProviderError)) throw e
      this.specError = text('error_load_contract_spec')
    } finally {
      this.isLoadingSpec = false
      this.changed()
    }
  }

  async loadDraftJson(kind: CalcKind): Promise<string | null> {
    return (await this.env.calcDrafts.draft(this.exchangeRaw, this.detail.symbol, kind))?.payload ?? null
  }

  /** Persist on EVERY edit: a leave-only save would lose inputs when the tab is closed. */
  async saveDraftJson(kind: CalcKind, json: string | null): Promise<void> {
    if (json == null) {
      await this.env.calcDrafts.delete(this.exchangeRaw, this.detail.symbol, kind)
    } else {
      await this.env.calcDrafts.save({ exchangeIDRaw: this.exchangeRaw, symbol: this.detail.symbol, kindRaw: kind, payload: json })
    }
  }
}

/**
 * A deposit's default risk into a calculator's risk choice: a preset when it is one, else custom.
 * Without a default the risk stays as it is.
 */
export function applyDepositRisk(inputs: { riskChoice: RiskChoice; customRiskText: string }, deposit: Deposit): void {
  const risk = Deposits.riskPercent(deposit)
  if (risk == null) return
  const preset = RiskChoice.PRESETS.find((it) => it.eq(risk))
  inputs.riskChoice = preset ? RiskChoice.Preset(preset) : RiskChoice.Custom
  inputs.customRiskText = preset ? '' : formatDecimal(risk)
}

/** The lot-sizing screen: its inputs, the shared session, and draft restore. */
export class LotCalcViewModel extends Observable {
  readonly inputs = new LotCalcInputs()
  readonly session: CalcSession
  private draftLoaded = false

  constructor(detail: InstrumentDetail, env: AppEnvironment) {
    super()
    this.session = new CalcSession(detail, env)
    this.session.subscribe(() => this.changed())
  }

  get outcome(): CalcOutcome<LotCalcResult> {
    return this.inputs.outcome(this.session.depositBalance, this.session.spec)
  }

  /** What the take-profit dialog shows for level [id] (a new one when null) as typed. */
  takeProfitPreview(id: string | null, priceText: string, lotsText: string): TakeProfitPreview {
    return this.inputs.takeProfitPreview(id, priceText, lotsText, this.session.depositBalance, this.session.spec)
  }

  get result(): LotCalcResult | null {
    return CalcOutcome.valueOf(this.outcome)
  }

  /**
   * What "save to journal" would save: the sized trade with its take-profits. Null at 0 lots or while
   * a take-profit level is unfinished or wrong.
   */
  get plan(): TradePlan | null {
    const result = this.result
    const spec = this.session.spec
    const entry = parseDecimal(this.inputs.entryText)
    // The risk mode's risk is the one it found; the others plan with the chosen budget.
    const riskPercent = this.inputs.mode === 'risk'
      ? result?.riskShare
      : this.inputs.riskWholePercent?.div(100)
    if (!result || !spec || !entry || !riskPercent || result.lots <= 0) return null
    if (result.takeProfit.kind !== 'none' && result.takeProfit.kind !== 'plan') return null
    return {
      exchange: this.session.detail.exchange,
      family: this.session.detail.family,
      symbol: this.session.detail.symbol,
      direction: this.inputs.direction,
      entry,
      // Typed, or the one the stop mode found.
      stop: result.stop,
      lots: result.lots,
      riskPercent,
      plannedRisk: result.lossAtStop,
      spec,
      takeProfits: takeProfitTargets(this.inputs.takeProfits) ?? [],
      depositID: this.session.deposit.id,
    }
  }

  async load(): Promise<void> {
    if (!this.draftLoaded) {
      const json = await this.session.loadDraftJson(CalcKind.LOT)
      const draft = json == null ? null : LotCalcDraft.decode(json)
      if (draft) this.inputs.apply(draft) // an unreadable draft is just no draft
      else applyDepositRisk(this.inputs, this.session.deposit)
      this.draftLoaded = true
      this.changed()
    }
    await this.session.loadSpec()
  }

  /** Size from another deposit, taking its default risk when it has one. */
  selectDeposit(id: string): Promise<void> {
    this.session.selectDeposit(id)
    return this.edit((it) => applyDepositRisk(it, this.session.deposit))
  }

  /** Solve for [mode] instead, carrying what the current mode solved into its field. */
  setMode(mode: LotCalcMode): Promise<void> {
    const current = this.result
    return this.edit((it) => it.switchMode(mode, current))
  }

  /** Mutate the inputs, re-render, then persist the draft. */
  edit(mutate: (inputs: LotCalcInputs) => void): Promise<void> {
    mutate(this.inputs)
    this.changed()
    return this.onInputsChanged()
  }

  /** Persist the draft; the screen calls it on every edit. */
  async onInputsChanged(): Promise<void> {
    if (!this.draftLoaded) return // the blank initial state must not overwrite the saved draft
    const draft = this.inputs.draft
    await this.session.saveDraftJson(CalcKind.LOT, LotCalcDraft.isEmpty(draft) ? null : LotCalcDraft.encode(draft))
  }
}

/** The averaging screen: its inputs, the shared session, and draft restore. */
export class AveragingViewModel extends Observable {
  readonly inputs = new AveragingCalcInputs()
  readonly session: CalcSession
  private draftLoaded = false

  constructor(detail: InstrumentDetail, env: AppEnvironment) {
    super()
    this.session = new CalcSession(detail, env)
    this.session.subscribe(() => this.changed())
  }

  get outcome(): CalcOutcome<AveragingDisplay> {
    return this.inputs.outcome(this.session.depositBalance, this.session.spec)
  }

  /** What the take-profit dialog shows for level [id] (a new one when null) as typed. */
  takeProfitPreview(id: string | null, priceText: string, lotsText: string): TakeProfitPreview {
    return this.inputs.takeProfitPreview(id, priceText, lotsText, this.session.depositBalance, this.session.spec)
  }

  get result(): AveragingDisplay | null {
    return CalcOutcome.valueOf(this.outcome)
  }

  /**
   * What "save to journal" saves from the averaging calculator: the NEW leg as its own trade (its
   * entry, the common stop, its lots and risk). The take-profit prices carry over with their lots left
   * to an even split, since the typed lots are the whole position's. Null with nothing to add.
   */
  get plan(): TradePlan | null {
    const result = this.result
    const spec = this.session.spec
    const entry = parseDecimal(this.inputs.newEntryText)
    const stop = parseDecimal(this.inputs.stopText)
    const risk = this.inputs.riskWholePercent
    if (!result || !spec || !entry || !stop || !risk || result.newLots <= 0) return null
    if (result.takeProfit.kind !== 'none' && result.takeProfit.kind !== 'plan') return null
    return {
      exchange: this.session.detail.exchange,
      family: this.session.detail.family,
      symbol: this.session.detail.symbol,
      direction: this.inputs.direction,
      entry,
      stop,
      lots: result.newLots,
      riskPercent: over(risk, d(100)),
      plannedRisk: result.newLegRisk,
      spec,
      takeProfits: (takeProfitTargets(this.inputs.takeProfits) ?? []).map((it) => ({ price: it.price, lots: null })),
      depositID: this.session.deposit.id,
    }
  }

  async load(): Promise<void> {
    if (!this.draftLoaded) {
      const json = await this.session.loadDraftJson(CalcKind.AVERAGING)
      const draft = json == null ? null : AveragingCalcDraft.decode(json)
      if (draft) this.inputs.apply(draft)
      else applyDepositRisk(this.inputs, this.session.deposit)
      this.draftLoaded = true
      this.changed()
    }
    await this.session.loadSpec()
  }

  /** Size from another deposit, taking its default risk when it has one. */
  selectDeposit(id: string): Promise<void> {
    this.session.selectDeposit(id)
    return this.edit((it) => applyDepositRisk(it, this.session.deposit))
  }

  edit(mutate: (inputs: AveragingCalcInputs) => void): Promise<void> {
    mutate(this.inputs)
    this.changed()
    return this.onInputsChanged()
  }

  async onInputsChanged(): Promise<void> {
    if (!this.draftLoaded) return
    const draft = this.inputs.draft
    await this.session.saveDraftJson(
      CalcKind.AVERAGING,
      AveragingCalcDraft.isEmpty(draft) ? null : AveragingCalcDraft.encode(draft),
    )
  }
}

/**
 * The planning screen's trade dialog: the lot calculator's inputs and sizing for one contract, with no
 * draft, saving straight to the journal. Opened on a trade it edits it (the lots are sized again from
 * the current deposit and risk); otherwise it adds a new one, planned unless [status] says otherwise.
 */
export class TradeEditorViewModel extends LotCalcViewModel {
  private readonly trades: TradeJournalStore
  readonly editing: TradeEntity | null
  status: TradeStatus = TradeStatus.PLANNED
  isSaving = false
  saveError: UiText | null = null

  constructor(detail: InstrumentDetail, env: AppEnvironment, trade: TradeEntity | null = null) {
    super(detail, env)
    this.trades = env.trades
    this.editing = trade
    if (trade) {
      this.inputs.direction = TradeDirections.of(trade)
      this.inputs.entryText = trade.entryPrice.toString()
      this.inputs.stopText = trade.stopPrice.toString()
      const whole = trade.riskPercent.times(100)
      const preset = RiskChoice.PRESETS.find((it) => it.eq(whole))
      this.inputs.riskChoice = preset ? RiskChoice.Preset(preset) : RiskChoice.Custom
      this.inputs.customRiskText = preset ? '' : whole.toString()
      this.inputs.takeProfits = trade.takeProfits.map((it) => TakeProfitInput.make(it.price.toString(), it.lots == null ? '' : String(it.lots)))
      this.status = TradeEntity.status(trade)
    } else {
      applyDepositRisk(this.inputs, this.session.deposit)
    }
  }

  override async load(): Promise<void> {
    await this.session.loadSpec()
  }

  override async onInputsChanged(): Promise<void> {
    // No draft: the dialog's inputs live as long as the dialog.
  }

  /**
   * The edited trade's figures for the lots it still holds, as the plan would save it: with a part
   * already closed, the sized position is the whole one, while the risk, the margin and the
   * take-profits count only what is left (the closed lots come off the levels in order, as on the
   * planning board). Null for a new trade, one with nothing closed, or nothing to save.
   */
  get heldFigures(): TradeFigures | null {
    if (!this.editing || TradeEntity.closedLots(this.editing) === 0) return null
    const plan = this.plan
    if (!plan || plan.lots < TradeEntity.closedLots(this.editing)) return null
    return TradeFigures.of({ ...this.editing, ...TradePlan.key(plan), ...TradePlan.fields(plan) })
  }

  setStatus(status: TradeStatus): void {
    this.status = status
    this.changed()
  }

  /** Save the plan; false when there is nothing to save or the store failed. */
  async save(): Promise<boolean> {
    const plan = this.plan
    if (!plan || this.isSaving) return false
    // A trade closed in part keeps its exits: the position can't shrink below the lots closed.
    const closed = this.editing ? TradeEntity.closedLots(this.editing) : 0
    if (plan.lots < closed) {
      this.saveError = text('web_trade_lots_below_closed', closed)
      this.changed()
      return false
    }
    this.isSaving = true
    this.saveError = null
    this.changed()
    try {
      if (this.editing) await TradeJournal.update(this.trades, this.editing, plan)
      else await TradeJournal.save(this.trades, plan, this.status)
      return true
    } catch {
      this.saveError = text('error_save_trade')
      return false
    } finally {
      this.isSaving = false
      this.changed()
    }
  }
}
