import { Temporal } from 'temporal-polyfill'
import { CalculationError, Decimal, ONE, ZERO, d, over } from '../core/decimal'
import type { PositionSizeResult } from '../core/PositionSizing'
import type { TradeDirection } from '../core/TradeDirection'
import { Black76, type OptionGreeks } from '../core/options/Black76'
import { ImpliedVolatility } from '../core/options/ImpliedVolatility'
import { OptionLegKind, type OptionLeg, type OptionType } from '../core/options/OptionInstrument'
import { OptionPayoff, type PayoffBound, type PayoffPoint } from '../core/options/OptionPayoff'
import { OptionPositionSizing } from '../core/options/OptionPositionSizing'
import { OptionScenario } from '../core/options/OptionScenario'
import type { ExchangeRegistry } from '../exchange/ExchangeRegistry'
import type { OptionChainProviding, OptionSummary, OptionUnderlying } from '../exchange/Capabilities'
import { ExchangeError, ExchangeID } from '../exchange/ExchangeTypes'
import type { CalcDraftStore, OptionStrategyStore } from '../persistence/Stores'
import type { OptionStrategyEntity } from '../persistence/Entities'
import { Observable } from '../ui/Observable'
import { CalcKind, RiskChoice, decodeDraftJson, riskFromDraft } from './Calculators'
import { parseDecimal } from './Formatting'
import type { UiText } from './ui/Common'

const HUNDRED = d(100)
const DAYS_PER_YEAR = d(365)

const text = (key: string, ...args: unknown[]): UiText => ({ key, args })

/**
 * The tab's first exchange: the saved one if it still has options, else the site's default exchange
 * when it has options, else the first that has. (The apps pick by device region and show a notice
 * where there is no home market; the web follows the browser language and restricts nothing.)
 */
export function initialOptionsExchange(args: {
  saved: string | null
  defaultExchange: ExchangeID
  exchanges: readonly ExchangeID[]
}): ExchangeID | null {
  const saved = ExchangeID.fromRawValue(args.saved ?? '')
  if (saved && args.exchanges.includes(saved)) return saved
  if (args.exchanges.includes(args.defaultExchange)) return args.defaultExchange
  return args.exchanges[0] ?? null
}

/**
 * Which underlying `/options?exchange=…` opens (web: the chain is always open). The last selected family
 * of that exchange wins: before the board has loaded ([families] null) it is trusted as is, so the chain
 * opens without waiting for the board; once loaded it must still be listed. Else the board's first.
 */
export function initialOptionsFamily(saved: string | null, families: readonly string[] | null): string | null {
  if (saved && (families == null || families.includes(saved))) return saved
  return families?.[0] ?? null
}

/** The preference that remembers an exchange's last selected underlying. */
export function lastFamilyKey(exchange: ExchangeID): string {
  return `options.family.${ExchangeID.info(exchange).rawValue}`
}

/** The feed's index symbols carry a "_" prefix ("_SPX"): strip it wherever the code is user-visible. */
export function displayCode(family: string): string {
  return family.startsWith('_') ? family.slice(1) : family
}

/**
 * Whole days until an option's expiration, read in its exchange's zone. NOT always Moscow: a Cboe
 * expiration is the New York close, which in winter is already the next day in Moscow.
 */
export function daysBetween(now: Temporal.Instant, expiration: Temporal.Instant, zone: string): number {
  const from = now.toZonedDateTimeISO(zone).toPlainDate()
  const to = expiration.toZonedDateTimeISO(zone).toPlainDate()
  return from.until(to, { largestUnit: 'days' }).days
}

/** Shared three-state outcome of an on-screen calculation. */
export type OptionOutcome<T> =
  | { readonly kind: 'empty' }
  | { readonly kind: 'invalid'; readonly message: UiText }
  | { readonly kind: 'value'; readonly value: T }

export const OptionOutcome = {
  Empty: { kind: 'empty' } as { readonly kind: 'empty' },
  invalid(message: UiText): { readonly kind: 'invalid'; readonly message: UiText } {
    return { kind: 'invalid', message }
  },
  value<T>(value: T): { readonly kind: 'value'; readonly value: T } {
    return { kind: 'value', value }
  },
}

/** `x?.takeIf { it.signum() > 0 }` */
function positive(value: Decimal | null): Decimal | null {
  return value != null && value.gt(0) ? value : null
}

/** Kotlin `trim().toIntOrNull()`. */
function parseWholeNumber(raw: string): number | null {
  const trimmed = raw.trim()
  return /^[+-]?\d+$/.test(trimmed) ? Number(trimmed) : null
}

/** A blank days field is 0; else a whole number >= 0, or null. */
function elapsedDays(raw: string): number | null {
  const value = raw.trim() === '' ? 0 : parseWholeNumber(raw)
  return value != null && value >= 0 ? value : null
}

const ms = (instant: Temporal.Instant) => instant.epochMilliseconds

/**
 * The board: the exchange's underlyings plus per-underlying chains, loaded on demand and cached for
 * the session. MOEX can only fetch its whole board at once (the ADAPTER caches it, so slices stay
 * cheap); Cboe lists a curated set and serves one heavy chain per fetch.
 */
export class OptionsViewModel extends Observable {
  underlyings: OptionUnderlying[] = []
  isLoading = false
  errorMessage: UiText | null = null

  private readonly registry: ExchangeRegistry
  private readonly chains = new Map<string, OptionSummary[]>()
  /** Chain fetches in flight, so the chain screen and the strategy editor share one 13 MB download. */
  private readonly pending = new Map<string, Promise<OptionSummary[]>>()
  private loadedExchange: ExchangeID | null = null

  /** Bumped on every load, so a slow fetch can't overwrite the board after a switch. */
  private loadGeneration = 0

  constructor(registry: ExchangeRegistry) {
    super()
    this.registry = registry
  }

  get exchange(): ExchangeID | null {
    return this.loadedExchange
  }

  /** Fetch the underlyings if not loaded yet (or [force] a refresh). */
  async load(exchange: ExchangeID, force = false): Promise<void> {
    if (this.loadedExchange === exchange && this.underlyings.length > 0 && !force) return
    this.loadGeneration += 1
    const generation = this.loadGeneration
    // Another market's board is meaningless here. A same-exchange refresh keeps the list on screen.
    if (this.loadedExchange !== exchange) {
      this.underlyings = []
      this.chains.clear()
      this.pending.clear()
      this.loadedExchange = null
    }
    this.isLoading = true
    this.errorMessage = null
    this.changed()
    try {
      const provider = this.registry.optionChainProvider(exchange)
      if (provider == null) {
        this.errorMessage = text('options_error_unsupported')
        return
      }
      let fetched: OptionUnderlying[]
      try {
        fetched = await provider.fetchOptionUnderlyings()
      } catch (e) {
        if (!(e instanceof ExchangeError)) throw e
        if (generation === this.loadGeneration) this.errorMessage = text('options_error_load')
        return
      }
      if (generation !== this.loadGeneration) return
      this.underlyings = fetched
      this.chains.clear()
      this.pending.clear()
      this.loadedExchange = exchange
    } finally {
      if (generation === this.loadGeneration) this.isLoading = false
      this.changed()
    }
  }

  /** Underlyings matching a query: by code, feed name or the friendly name [friendlyName] gives. */
  families(query: string, friendlyName: (family: string) => string = (it) => it): OptionUnderlying[] {
    const trimmed = query.trim().toLowerCase()
    if (trimmed === '') return this.underlyings
    return this.underlyings.filter(
      (it) =>
        it.family.toLowerCase().includes(trimmed) ||
        it.displayName.toLowerCase().includes(trimmed) ||
        friendlyName(it.family).toLowerCase().includes(trimmed),
    )
  }

  cachedChain(family: string): OptionSummary[] | null {
    return this.chains.get(family) ?? null
  }

  /** Cache-first chain load for one underlying. */
  async loadChain(family: string, exchange: ExchangeID): Promise<OptionSummary[]> {
    const cached = this.chains.get(family)
    if (cached) return cached
    const inFlight = this.pending.get(family)
    if (inFlight && this.loadedExchange === exchange) return inFlight
    const provider = this.registry.optionChainProvider(exchange)
    if (provider == null) {
      this.errorMessage = text('options_error_unsupported')
      this.changed()
      return []
    }
    const task = (async () => {
      try {
        const chain = await provider.fetchOptionChain(family)
        // A slow chain must not leak into another exchange's session.
        if (this.loadedExchange === exchange) this.chains.set(family, chain)
        return chain
      } catch (e) {
        if (!(e instanceof ExchangeError)) throw e
        this.errorMessage = text('options_error_load')
        this.changed()
        return []
      } finally {
        this.pending.delete(family)
      }
    })()
    this.pending.set(family, task)
    return task
  }
}

/** One strike of a series: its call and/or put. */
export interface StrikeRow {
  readonly strike: Decimal
  readonly call: OptionSummary | null
  readonly put: OptionSummary | null
}

/** Ascending, paired call | put. Keyed by value: the feed's 90000 and 90000.0 are one strike. */
export function strikeRows(options: readonly OptionSummary[]): StrikeRow[] {
  const byStrike = new Map<string, { strike: Decimal; group: OptionSummary[] }>()
  for (const option of options) {
    const key = option.strike.toString()
    let entry = byStrike.get(key)
    if (!entry) {
      entry = { strike: option.strike, group: [] }
      byStrike.set(key, entry)
    }
    entry.group.push(option)
  }
  return [...byStrike.values()]
    .sort((a, b) => a.strike.comparedTo(b.strike))
    .map(({ strike, group }) => ({
      strike,
      call: group.find((it) => it.type === 'CALL') ?? null,
      put: group.find((it) => it.type === 'PUT') ?? null,
    }))
}

function nearestStrike(rows: readonly StrikeRow[], futures: Decimal): StrikeRow | null {
  let best: StrikeRow | null = null
  let bestDistance: Decimal | null = null
  for (const row of rows) {
    const distance = row.strike.minus(futures).abs()
    if (bestDistance == null || distance.lt(bestDistance)) {
      best = row
      bestDistance = distance
    }
  }
  return best
}

/** Fills an empty price field with the underlying's quote: manual input always wins. Errors stay silent. */
async function fetchQuoteText(provider: OptionChainProviding, symbol: string): Promise<string | null> {
  try {
    const quote = await provider.fetchUnderlyingPrice(symbol)
    return quote != null && quote.gt(0) ? quote.toFixed() : null
  } catch (e) {
    if (!(e instanceof ExchangeError)) throw e
    return null
  }
}

/** Distinct expirations, soonest first. */
function distinctExpirations(chain: readonly OptionSummary[]): Temporal.Instant[] {
  const byMillis = new Map<number, Temporal.Instant>()
  for (const option of chain) {
    if (option.expiration && !byMillis.has(ms(option.expiration))) byMillis.set(ms(option.expiration), option.expiration)
  }
  return [...byMillis.values()].sort(Temporal.Instant.compare)
}

/** One family's chain: pick a series, see its strikes, type the price to highlight the central strike. */
export class OptionChainViewModel extends Observable {
  readonly family: string
  readonly exchange: ExchangeID
  private readonly chain: readonly OptionSummary[]

  /** Distinct expirations, soonest first. */
  readonly expirations: Temporal.Instant[]

  private selected: Temporal.Instant | null
  private futuresPrice = ''

  /** The quote [autoFillFuturesPrice] wrote, to tell it from a typed price. */
  private autofilledPrice: string | null = null

  // Grouped once: a Cboe chain is 30k rows, and the screen reads this on every keystroke.
  private rowsBySeriesCache: Map<number, StrikeRow[]> | null = null

  constructor(args: {
    family: string
    exchange: ExchangeID
    chain: readonly OptionSummary[]
    now?: Temporal.Instant
  }) {
    super()
    this.family = args.family
    this.exchange = args.exchange
    this.chain = args.chain
    this.expirations = distinctExpirations(args.chain)
    const now = args.now ?? Temporal.Now.instant()
    /** The nearest series that has not expired yet. */
    this.selected =
      this.expirations.find((it) => Temporal.Instant.compare(it, now) >= 0) ?? this.expirations.at(-1) ?? null
  }

  get selectedExpiration(): Temporal.Instant | null {
    return this.selected
  }

  set selectedExpiration(value: Temporal.Instant | null) {
    this.selected = value
    this.changed()
  }

  get futuresPriceText(): string {
    return this.futuresPrice
  }

  set futuresPriceText(value: string) {
    this.futuresPrice = value
    this.changed()
  }

  /** Setter methods for screens (lint forbids assigning to a component's props). */
  setFuturesPriceText(value: string): void {
    this.futuresPriceText = value
  }

  selectExpiration(value: Temporal.Instant | null): void {
    this.selectedExpiration = value
  }

  /** The price only if typed: a quote must not travel to the card and end up in a draft, going stale. */
  get typedFuturesPriceText(): string {
    return this.futuresPrice === this.autofilledPrice ? '' : this.futuresPrice
  }

  private get rowsBySeries(): Map<number, StrikeRow[]> {
    if (!this.rowsBySeriesCache) {
      const grouped = new Map<number, OptionSummary[]>()
      for (const option of this.chain) {
        if (!option.expiration) continue
        const key = ms(option.expiration)
        const group = grouped.get(key)
        if (group) group.push(option)
        else grouped.set(key, [option])
      }
      this.rowsBySeriesCache = new Map([...grouped].map(([key, group]) => [key, strikeRows(group)]))
    }
    return this.rowsBySeriesCache
  }

  get rows(): StrikeRow[] {
    return this.selected ? (this.rowsBySeries.get(ms(this.selected)) ?? []) : []
  }

  /** The contract the selected series is written on (all its options share it). */
  get underlyingSymbol(): string | null {
    const series = this.selected
    if (!series) return null
    return this.chain.find((it) => it.expiration != null && it.expiration.equals(series))?.underlyingSymbol ?? null
  }

  /** The strike nearest to the typed price: the chain's center. */
  get atmStrike(): Decimal | null {
    const futures = positive(parseDecimal(this.futuresPrice))
    if (!futures) return null
    return nearestStrike(this.rows, futures)?.strike ?? null
  }

  async autoFillFuturesPrice(provider: OptionChainProviding): Promise<void> {
    if (this.futuresPrice.trim() !== '') return
    const symbol = this.underlyingSymbol
    if (!symbol) return
    const quote = await fetchQuoteText(provider, symbol)
    if (!quote) return
    // Re-check after the fetch: the user may have started typing.
    if (this.futuresPrice.trim() === '') {
      this.futuresPrice = quote
      this.autofilledPrice = quote
      this.changed()
    }
  }
}

/** A snapshot of the option card's input fields, persisted between visits. */
export interface OptionCalcDraft {
  readonly isLong: boolean
  readonly futuresPriceText: string
  readonly premiumText: string
  readonly stopPremiumText: string
  readonly riskPreset: string | null
  readonly customRiskText: string
  readonly whatIfFuturesText: string
  readonly whatIfVolText: string
  readonly whatIfDaysText: string
}

export const OptionCalcDraft = {
  make(init: Partial<OptionCalcDraft> = {}): OptionCalcDraft {
    return {
      isLong: true,
      futuresPriceText: '',
      premiumText: '',
      stopPremiumText: '',
      riskPreset: '1',
      customRiskText: '',
      whatIfFuturesText: '',
      whatIfVolText: '',
      whatIfDaysText: '',
      // A missing field keeps its default.
      ...Object.fromEntries(Object.entries(init).filter(([, v]) => v !== undefined)),
    }
  },

  /** Nothing worth restoring: every price field is blank. */
  isEmpty(draft: OptionCalcDraft): boolean {
    return [
      draft.futuresPriceText, draft.premiumText, draft.stopPremiumText, draft.whatIfFuturesText, draft.whatIfVolText,
      draft.whatIfDaysText,
    ].every((it) => it.trim() === '')
  },

  /** Lenient decoding (unknown keys ignored, missing ones defaulted); null when the JSON is corrupt. */
  decode(json: string): OptionCalcDraft | null {
    const raw = decodeDraftJson(json)
    if (raw == null) return null
    const str = (key: string) => (typeof raw[key] === 'string' ? (raw[key] as string) : undefined)
    return OptionCalcDraft.make({
      isLong: typeof raw.isLong === 'boolean' ? raw.isLong : undefined,
      futuresPriceText: str('futuresPriceText'),
      premiumText: str('premiumText'),
      stopPremiumText: str('stopPremiumText'),
      riskPreset: raw.riskPreset === null ? null : str('riskPreset'),
      customRiskText: str('customRiskText'),
      whatIfFuturesText: str('whatIfFuturesText'),
      whatIfVolText: str('whatIfVolText'),
      whatIfDaysText: str('whatIfDaysText'),
    } as Partial<OptionCalcDraft>)
  },
}

export interface OptionModelOutput {
  /** As a fraction (0.25 = 25%). */
  readonly impliedVol: Decimal
  readonly greeks: OptionGreeks
  /** Where the position breaks even at expiration. */
  readonly breakeven: Decimal
  readonly premiumMoney: Decimal
}

export interface OptionWhatIfOutput {
  readonly profitPoints: Decimal
  readonly profitMoney: Decimal
  /** Days left at the scenario moment; 0 = the expiration payoff. */
  readonly remainingDays: number
}

export interface OptionSizingOutput {
  readonly result: PositionSizeResult
  /** Total initial margin for the recommended contracts. */
  readonly totalMargin: Decimal
}

/** The option card's input fields. */
export interface OptionCardInputs {
  readonly futuresPriceText: string
  readonly premiumText: string
  readonly direction: TradeDirection
  /** Short sizing only: close if the premium rises to this level (points). */
  readonly stopPremiumText: string
  readonly riskChoice: RiskChoice
  readonly customRiskText: string
  readonly whatIfFuturesText: string
  readonly whatIfVolText: string
  readonly whatIfDaysText: string
}

/**
 * The option card. The user types the underlying's price and the premium (both in points) and gets
 * implied volatility, greeks, the breakeven, a what-if before expiration and risk-based sizing.
 * Premiums and strikes are in points, 1 point = stepPrice / minStep of money; commissions and margins
 * come from the exchange in money already.
 */
export class OptionCardViewModel extends Observable {
  readonly option: OptionSummary
  readonly exchange: ExchangeID
  private readonly drafts: CalcDraftStore | null
  private readonly now: () => Temporal.Instant

  private state: OptionCardInputs = {
    futuresPriceText: '',
    premiumText: '',
    direction: 'LONG',
    stopPremiumText: '',
    riskChoice: RiskChoice.DEFAULT,
    customRiskText: '',
    whatIfFuturesText: '',
    whatIfVolText: '',
    whatIfDaysText: '',
  }

  private isLoaded = false

  /** The quote autofill wrote. Not drafted: restored later, it would be stale and still "win" over a new one. */
  private autofilledFuturesPrice: string | null = null

  constructor(args: {
    option: OptionSummary
    exchange: ExchangeID
    drafts?: CalcDraftStore | null
    now?: () => Temporal.Instant
  }) {
    super()
    this.option = args.option
    this.exchange = args.exchange
    this.drafts = args.drafts ?? null
    this.now = args.now ?? (() => Temporal.Now.instant())
  }

  private set<K extends keyof OptionCardInputs>(key: K, value: OptionCardInputs[K]) {
    this.edit({ [key]: value } as Partial<OptionCardInputs>)
  }

  /** Several inputs at once, one notification (the screens' entry point). */
  edit(patch: Partial<OptionCardInputs>): void {
    this.state = { ...this.state, ...patch }
    this.changed()
  }

  get futuresPriceText() { return this.state.futuresPriceText }
  set futuresPriceText(value: string) { this.set('futuresPriceText', value) }
  get premiumText() { return this.state.premiumText }
  set premiumText(value: string) { this.set('premiumText', value) }
  get direction() { return this.state.direction }
  set direction(value: TradeDirection) { this.set('direction', value) }
  get stopPremiumText() { return this.state.stopPremiumText }
  set stopPremiumText(value: string) { this.set('stopPremiumText', value) }
  get riskChoice() { return this.state.riskChoice }
  set riskChoice(value: RiskChoice) { this.set('riskChoice', value) }
  get customRiskText() { return this.state.customRiskText }
  set customRiskText(value: string) { this.set('customRiskText', value) }
  get whatIfFuturesText() { return this.state.whatIfFuturesText }
  set whatIfFuturesText(value: string) { this.set('whatIfFuturesText', value) }
  get whatIfVolText() { return this.state.whatIfVolText }
  set whatIfVolText(value: string) { this.set('whatIfVolText', value) }
  get whatIfDaysText() { return this.state.whatIfDaysText }
  set whatIfDaysText(value: string) { this.set('whatIfDaysText', value) }

  /** Whole days until the last trade date; null when the exchange gave none. */
  get daysToExpiry(): number | null {
    const expiration = this.option.expiration
    return expiration ? daysBetween(this.now(), expiration, ExchangeID.info(this.exchange).zone) : null
  }

  get isExpired(): boolean {
    return (this.daysToExpiry ?? 0) < 0
  }

  /** Money value of one point. Null on a broken spec. */
  get pointValue(): Decimal | null {
    const { minStep, stepPrice } = this.option
    return minStep.gt(0) && stepPrice.gt(0) ? over(stepPrice, minStep) : null
  }

  /** Effective risk as a whole percent, null if unset or invalid. */
  get riskWholePercent(): Decimal | null {
    const choice = this.riskChoice
    return choice.kind === 'preset' ? choice.percent : parseDecimal(this.customRiskText)
  }

  /** Restores the draft; a price typed on the chain wins over the drafted one. Runs once. */
  async load(prefilledFuturesPrice = ''): Promise<void> {
    if (this.isLoaded) return
    const raw = ExchangeID.info(this.exchange).rawValue
    const entity = this.drafts ? await this.drafts.draft(raw, this.option.symbol, CalcKind.OPTION) : null
    // A corrupt draft is just no draft.
    const draft = entity ? OptionCalcDraft.decode(entity.payload) : null
    if (draft) this.apply(draft)
    if (prefilledFuturesPrice.trim() !== '') this.futuresPriceText = prefilledFuturesPrice.trim()
    this.isLoaded = true
  }

  async autoFillFuturesPrice(provider: OptionChainProviding): Promise<void> {
    if (this.futuresPriceText.trim() !== '') return
    const quote = await fetchQuoteText(provider, this.option.underlyingSymbol)
    if (!quote) return
    if (this.futuresPriceText.trim() === '') {
      this.autofilledFuturesPrice = quote
      this.futuresPriceText = quote
    }
  }

  get analysis(): OptionOutcome<OptionModelOutput> {
    const futures = positive(parseDecimal(this.futuresPriceText))
    if (!futures) return OptionOutcome.Empty
    const premium = positive(parseDecimal(this.premiumText))
    if (!premium) return OptionOutcome.Empty
    const point = this.pointValue
    if (!point) return OptionOutcome.invalid(text('error_invalid_contract_params'))
    const days = this.daysToExpiry
    if (days == null || days <= 0) return OptionOutcome.invalid(text('option_error_expired'))
    const years = over(d(days), DAYS_PER_YEAR)
    const { type, strike } = this.option
    try {
      const vol = ImpliedVolatility.solve({ type, futures, strike, timeToExpiryYears: years, optionPrice: premium })
      const greeks = Black76.greeks({ type, futures, strike, timeToExpiryYears: years, volatility: vol })
      const breakeven = type === 'CALL' ? strike.plus(premium) : strike.minus(premium)
      return OptionOutcome.value({ impliedVol: vol, greeks, breakeven, premiumMoney: premium.times(point) })
    } catch (e) {
      if (!(e instanceof CalculationError)) throw e
      return OptionOutcome.invalid(text(e.kind === 'noSolution' ? 'option_error_premium_bounds' : 'error_calculation_failed'))
    }
  }

  /** P/L of one contract if the price moves to the target, days pass and vol changes (default: solved IV). */
  get whatIf(): OptionOutcome<OptionWhatIfOutput> {
    const analysis = this.analysis
    if (analysis.kind !== 'value') return OptionOutcome.Empty
    const target = positive(parseDecimal(this.whatIfFuturesText))
    if (!target) return OptionOutcome.Empty
    const premium = parseDecimal(this.premiumText)
    const point = this.pointValue
    const days = this.daysToExpiry
    if (!premium || !point || days == null) return OptionOutcome.Empty

    let vol: Decimal
    if (this.whatIfVolText.trim() === '') {
      vol = analysis.value.impliedVol
    } else {
      const typed = positive(parseDecimal(this.whatIfVolText))
      if (!typed) return OptionOutcome.invalid(text('option_error_whatif_vol'))
      vol = over(typed, HUNDRED)
    }
    const elapsed = elapsedDays(this.whatIfDaysText)
    if (elapsed == null) return OptionOutcome.invalid(text('option_error_whatif_days'))
    const remaining = Math.max(0, days - elapsed)
    const leg: OptionLeg = {
      kind: OptionLegKind.option(this.option.type, this.option.strike),
      side: this.direction,
      premium,
      quantity: 1,
    }
    try {
      const points = OptionScenario.profit({
        legs: [leg], futures: target, timeToExpiryYears: over(d(remaining), DAYS_PER_YEAR), volatility: vol,
      })
      return OptionOutcome.value({ profitPoints: points, profitMoney: points.times(point), remainingDays: remaining })
    } catch (e) {
      if (!(e instanceof CalculationError)) throw e
      return OptionOutcome.invalid(text('error_calculation_failed'))
    }
  }

  /** Long: the whole premium is at risk. Short: risk to the premium stop; the seller's margin is required. */
  sizing(depositBalance: Decimal | null): OptionOutcome<OptionSizingOutput> {
    const analysis = this.analysis
    if (analysis.kind !== 'value') return OptionOutcome.Empty
    const point = this.pointValue
    if (!point) return OptionOutcome.Empty
    if (depositBalance == null) return OptionOutcome.invalid(text('web_error_enter_deposit'))
    const whole = positive(this.riskWholePercent)
    if (!whole) return OptionOutcome.invalid(text('error_enter_risk'))
    const risk = over(whole, HUNDRED)
    // Round trip: open + close. The sizing models closing the position, not exercising it.
    const commission = this.option.exchangeFeePerSide.times(2)
    const premiumMoney = analysis.value.premiumMoney
    try {
      if (this.direction === 'LONG') {
        const margin = this.option.marginBuy ?? ZERO
        const result = OptionPositionSizing.long({
          deposit: depositBalance, riskPercent: risk, premiumPerContract: premiumMoney,
          commissionRoundTripPerContract: commission, marginPerContract: margin,
        })
        const perContract = margin.gt(0) ? margin : premiumMoney
        return OptionOutcome.value({ result, totalMargin: d(result.recommendedLots).times(perContract) })
      }
      const margin = positive(this.option.marginSell ?? null)
      if (!margin) return OptionOutcome.invalid(text('option_error_no_sell_margin'))
      const stop = positive(parseDecimal(this.stopPremiumText))
      if (!stop) return OptionOutcome.invalid(text('option_error_enter_stop'))
      const result = OptionPositionSizing.short({
        deposit: depositBalance, riskPercent: risk, premiumReceivedPerContract: premiumMoney,
        stopPremiumPerContract: stop.times(point), commissionRoundTripPerContract: commission, marginPerContract: margin,
      })
      return OptionOutcome.value({ result, totalMargin: d(result.recommendedLots).times(margin) })
    } catch (e) {
      if (!(e instanceof CalculationError)) throw e
      if (e.kind === 'stopOnWrongSide') return OptionOutcome.invalid(text('option_error_stop_above'))
      if (e.kind === 'nonPositiveDeposit') return OptionOutcome.invalid(text('error_deposit_balance_positive'))
      return OptionOutcome.invalid(text('error_calculation_failed'))
    }
  }

  get draft(): OptionCalcDraft {
    return OptionCalcDraft.make({
      isLong: this.direction === 'LONG',
      futuresPriceText: this.futuresPriceText === this.autofilledFuturesPrice ? '' : this.futuresPriceText,
      premiumText: this.premiumText,
      stopPremiumText: this.stopPremiumText,
      riskPreset: RiskChoice.toDraft(this.riskChoice),
      customRiskText: this.customRiskText,
      whatIfFuturesText: this.whatIfFuturesText,
      whatIfVolText: this.whatIfVolText,
      whatIfDaysText: this.whatIfDaysText,
    })
  }

  apply(draft: OptionCalcDraft, keepingFuturesPrice = false): void {
    this.state = {
      ...this.state,
      direction: draft.isLong ? 'LONG' : 'SHORT',
      futuresPriceText: keepingFuturesPrice ? this.state.futuresPriceText : draft.futuresPriceText,
      premiumText: draft.premiumText,
      stopPremiumText: draft.stopPremiumText,
      riskChoice: riskFromDraft(draft.riskPreset),
      customRiskText: draft.customRiskText,
      whatIfFuturesText: draft.whatIfFuturesText,
      whatIfVolText: draft.whatIfVolText,
      whatIfDaysText: draft.whatIfDaysText,
    }
    this.changed()
  }

  /** Saves the inputs; never before [load], which would overwrite the draft with blanks. */
  async persistDraft(): Promise<void> {
    const store = this.drafts
    if (!store || !this.isLoaded) return
    const current = this.draft
    const raw = ExchangeID.info(this.exchange).rawValue
    if (OptionCalcDraft.isEmpty(current)) {
      await store.delete(raw, this.option.symbol, CalcKind.OPTION)
    } else {
      await store.save({ exchangeIDRaw: raw, symbol: this.option.symbol, kindRaw: CalcKind.OPTION, payload: JSON.stringify(current) })
    }
  }
}

/** Kind of a strategy leg; the underlying itself at an entry price serves covered strategies. */
export type StrategyLegKind = 'call' | 'put' | 'underlying'

/** One leg of a saved strategy. Numbers are strings: they double as the editor's input drafts. */
export interface StrategyLeg {
  readonly id: string
  readonly kind: StrategyLegKind
  /** True = bought, false = sold. */
  readonly isLong: boolean
  /** In points; empty for underlying legs. */
  readonly strikeText: string
  /** In points, typed by the user; for underlying legs the entry price. */
  readonly premiumText: string
  readonly quantity: number
  /** The exchange's option id when the leg was picked from the chain. */
  readonly symbol: string | null
}

export const StrategyLeg = {
  make(init: Pick<StrategyLeg, 'kind'> & Partial<StrategyLeg>): StrategyLeg {
    return { id: crypto.randomUUID(), isLong: true, strikeText: '', premiumText: '', quantity: 1, symbol: null, ...init }
  },

  /** The engine's leg, or null while the strike/premium/entry is not filled in. */
  coreLeg(leg: StrategyLeg): OptionLeg | null {
    if (leg.quantity <= 0) return null
    const side: TradeDirection = leg.isLong ? 'LONG' : 'SHORT'
    const price = positive(parseDecimal(leg.premiumText))
    if (!price) return null
    if (leg.kind === 'underlying') {
      return { kind: OptionLegKind.underlying(price), side, premium: ZERO, quantity: leg.quantity }
    }
    const strike = positive(parseDecimal(leg.strikeText))
    if (!strike) return null
    const type: OptionType = leg.kind === 'call' ? 'CALL' : 'PUT'
    return { kind: OptionLegKind.option(type, strike), side, premium: price, quantity: leg.quantity }
  },
}

/** The feature-owned JSON in `OptionStrategyEntity.legsJSON`. */
export interface StrategyPayload {
  readonly legs: StrategyLeg[]
  /** The series every option leg sits on: the payoff needs a common expiry (no calendar spreads). */
  readonly expiration: Temporal.Instant | null
  /** Money per point, snapshotted from the first picked leg so readouts work offline. */
  readonly pointValueText: string | null
  readonly futuresPriceText: string
  readonly whatIfFuturesText: string
  readonly whatIfVolText: string
  readonly whatIfDaysText: string
}

const BLANK_PAYLOAD: StrategyPayload = {
  legs: [], expiration: null, pointValueText: null, futuresPriceText: '', whatIfFuturesText: '', whatIfVolText: '',
  whatIfDaysText: '',
}

export const StrategyPayload = {
  blank: BLANK_PAYLOAD,

  /** JSON as on Android: the expiration in epoch milliseconds. */
  encode(payload: StrategyPayload): string {
    return JSON.stringify({ ...payload, expiration: payload.expiration ? ms(payload.expiration) : null })
  },

  /** An empty or corrupt blob is a blank payload. */
  decode(json: string): StrategyPayload {
    if (json === '') return BLANK_PAYLOAD
    try {
      const raw = JSON.parse(json) as Record<string, unknown>
      const str = (key: string) => (typeof raw[key] === 'string' ? (raw[key] as string) : '')
      const legs = Array.isArray(raw.legs)
        ? (raw.legs as Record<string, unknown>[]).flatMap((leg) => {
            const kind = leg?.kind
            if (kind !== 'call' && kind !== 'put' && kind !== 'underlying') return []
            return [StrategyLeg.make({
              id: typeof leg.id === 'string' ? leg.id : crypto.randomUUID(),
              kind,
              isLong: typeof leg.isLong === 'boolean' ? leg.isLong : true,
              strikeText: typeof leg.strikeText === 'string' ? leg.strikeText : '',
              premiumText: typeof leg.premiumText === 'string' ? leg.premiumText : '',
              quantity: typeof leg.quantity === 'number' ? leg.quantity : 1,
              symbol: typeof leg.symbol === 'string' ? leg.symbol : null,
            })]
          })
        : []
      return {
        legs,
        expiration: typeof raw.expiration === 'number' ? Temporal.Instant.fromEpochMilliseconds(raw.expiration) : null,
        pointValueText: typeof raw.pointValueText === 'string' ? raw.pointValueText : null,
        futuresPriceText: str('futuresPriceText'),
        whatIfFuturesText: str('whatIfFuturesText'),
        whatIfVolText: str('whatIfVolText'),
        whatIfDaysText: str('whatIfDaysText'),
      }
    } catch {
      return BLANK_PAYLOAD
    }
  },
}

/** Kotlin `OptionStrategyEntity.decodedPayload()`. */
export function decodedPayload(entity: OptionStrategyEntity): StrategyPayload {
  return StrategyPayload.decode(entity.legsJSON)
}

/** The strategies segment: the saved list of one exchange. */
export class OptionStrategyListViewModel extends Observable {
  strategies: OptionStrategyEntity[] = []
  private readonly store: OptionStrategyStore
  private exchange: ExchangeID

  constructor(store: OptionStrategyStore, exchange: ExchangeID) {
    super()
    this.store = store
    this.exchange = exchange
  }

  async reload(exchange: ExchangeID = this.exchange): Promise<void> {
    this.exchange = exchange
    const loaded = await this.store.all(ExchangeID.info(exchange).rawValue)
    // A slower reload for another exchange must not win.
    if (this.exchange !== exchange) return
    this.strategies = loaded
    this.changed()
  }

  /** A blank [name] becomes the family's [fallbackName]. */
  async create(name: string, family: string, fallbackName: string): Promise<OptionStrategyEntity> {
    const created = await this.store.create({
      exchangeIDRaw: ExchangeID.info(this.exchange).rawValue,
      underlyingFamily: family,
      name: name.trim() || fallbackName,
    })
    await this.reload()
    return created
  }

  async delete(strategy: OptionStrategyEntity): Promise<void> {
    await this.store.delete(strategy)
    await this.reload()
  }

  legCount(strategy: OptionStrategyEntity): number {
    return decodedPayload(strategy).legs.length
  }
}

/** Preset shapes seeded around the central strike. Premiums stay blank, for the user to fill. */
export const STRATEGY_TEMPLATES = ['BULL_SPREAD', 'STRADDLE', 'STRANGLE', 'IRON_CONDOR', 'COVERED_CALL'] as const
export type StrategyTemplate = (typeof STRATEGY_TEMPLATES)[number]

export interface StrategyAnalysis {
  readonly breakevens: Decimal[]
  readonly maxProfit: PayoffBound
  readonly maxLoss: PayoffBound
  readonly profile: PayoffPoint[]
}

export interface StrategyWhatIfOutput {
  readonly profitPoints: Decimal
  readonly profitMoney: Decimal | null
  readonly remainingDays: number
}

const CHART_STEPS = 120

/**
 * The strategy editor: legs from the family's chain, the exact expiration payoff and a what-if before
 * expiry. Every change persists into the entity's payload.
 */
export class OptionStrategyEditorViewModel extends Observable {
  private readonly store: OptionStrategyStore
  private readonly chain: readonly OptionSummary[]
  private readonly now: () => Temporal.Instant
  private readonly zone: string

  entity: OptionStrategyEntity
  legs: StrategyLeg[]
  /** Locked by the first option leg, released when the last one is removed. */
  expiration: Temporal.Instant | null
  pointValueText: string | null
  name: string
  futuresPriceText: string
  whatIfFuturesText: string
  whatIfVolText: string
  whatIfDaysText: string

  /** The quote autofill wrote: not saved, or it would come back stale. */
  private autofilledFuturesPrice: string | null = null
  private analysisCache: { legs: StrategyLeg[]; futures: string; value: StrategyAnalysis | null } | null = null
  /** Saves run one after another, so the last edit is the one stored. */
  private saving: Promise<void> = Promise.resolve()

  constructor(args: {
    entity: OptionStrategyEntity
    store: OptionStrategyStore
    chain: readonly OptionSummary[]
    now?: () => Temporal.Instant
  }) {
    super()
    this.store = args.store
    this.chain = args.chain
    this.now = args.now ?? (() => Temporal.Now.instant())
    const initial = decodedPayload(args.entity)
    const exchange = ExchangeID.fromRawValue(args.entity.exchangeIDRaw)
    this.zone = exchange ? ExchangeID.info(exchange).zone : 'Europe/Moscow'
    this.entity = args.entity
    this.legs = initial.legs
    this.expiration = initial.expiration
    this.pointValueText = initial.pointValueText
    this.name = args.entity.name
    this.futuresPriceText = initial.futuresPriceText
    this.whatIfFuturesText = initial.whatIfFuturesText
    this.whatIfVolText = initial.whatIfVolText
    this.whatIfDaysText = initial.whatIfDaysText
  }

  /** The locked series, or every live series while nothing is locked. */
  get candidateSeries(): Temporal.Instant[] {
    if (this.expiration) return [this.expiration]
    const current = this.now()
    return distinctExpirations(this.chain).filter((it) => Temporal.Instant.compare(it, current) >= 0)
  }

  strikeRows(series: Temporal.Instant): StrikeRow[] {
    return strikeRows(this.chain.filter((it) => it.expiration != null && it.expiration.equals(series)))
  }

  get underlyingSymbol(): string | null {
    const series = this.expiration ?? this.candidateSeries[0] ?? null
    if (!series) return null
    return this.chain.find((it) => it.expiration != null && it.expiration.equals(series))?.underlyingSymbol ?? null
  }

  get daysToExpiry(): number | null {
    return this.expiration ? daysBetween(this.now(), this.expiration, this.zone) : null
  }

  get pointValue(): Decimal | null {
    return this.pointValueText != null ? parseDecimal(this.pointValueText) : null
  }

  private snapshotPointValue(summary: OptionSummary): void {
    if (this.pointValueText == null && summary.minStep.gt(0) && summary.stepPrice.gt(0)) {
      this.pointValueText = over(summary.stepPrice, summary.minStep).toFixed()
    }
  }

  private optionLeg(summary: OptionSummary, isLong: boolean): StrategyLeg {
    return StrategyLeg.make({
      kind: summary.type === 'CALL' ? 'call' : 'put',
      isLong,
      strikeText: summary.strike.toFixed(),
      symbol: summary.symbol,
    })
  }

  async addLeg(summary: OptionSummary, isLong: boolean): Promise<void> {
    this.legs = [...this.legs, this.optionLeg(summary, isLong)]
    if (!this.expiration) this.expiration = summary.expiration
    this.snapshotPointValue(summary)
    await this.persist()
  }

  /** The underlying itself, entered at the typed price when there is one. */
  async addUnderlyingLeg(isLong: boolean): Promise<void> {
    this.legs = [...this.legs, StrategyLeg.make({ kind: 'underlying', isLong, premiumText: this.futuresPriceText.trim() })]
    await this.persist()
  }

  async updateLeg(leg: StrategyLeg): Promise<void> {
    this.legs = this.legs.map((it) => (it.id === leg.id ? leg : it))
    await this.persist()
  }

  async removeLeg(leg: StrategyLeg): Promise<void> {
    this.legs = this.legs.filter((it) => it.id !== leg.id)
    if (this.legs.every((it) => it.kind === 'underlying')) this.expiration = null
    await this.persist()
  }

  /** Replaces the legs. Needs a typed price to find the center; false when something is missing. */
  async applyTemplate(template: StrategyTemplate): Promise<boolean> {
    const futures = positive(parseDecimal(this.futuresPriceText))
    if (!futures) return false
    const series = this.expiration ?? this.candidateSeries[0] ?? null
    if (!series) return false
    const rows = this.strikeRows(series)
    const center = nearestStrike(rows, futures)
    if (!center) return false
    const atm = rows.indexOf(center)

    const option = (offset: number, type: OptionType, long: boolean): StrategyLeg | null => {
      const row = rows[Math.min(Math.max(atm + offset, 0), rows.length - 1)]
      const summary = type === 'CALL' ? row.call : row.put
      return summary ? this.optionLeg(summary, long) : null
    }

    let seeded: (StrategyLeg | null)[]
    switch (template) {
      case 'BULL_SPREAD':
        seeded = [option(0, 'CALL', true), option(1, 'CALL', false)]
        break
      case 'STRADDLE':
        seeded = [option(0, 'CALL', true), option(0, 'PUT', true)]
        break
      case 'STRANGLE':
        seeded = [option(1, 'CALL', true), option(-1, 'PUT', true)]
        break
      case 'IRON_CONDOR':
        seeded = [option(-2, 'PUT', true), option(-1, 'PUT', false), option(1, 'CALL', false), option(2, 'CALL', true)]
        break
      case 'COVERED_CALL':
        seeded = [
          StrategyLeg.make({ kind: 'underlying', isLong: true, premiumText: this.futuresPriceText.trim() }),
          option(1, 'CALL', false),
        ]
        break
    }
    const resolved = seeded.filter((it): it is StrategyLeg => it != null)
    if (resolved.length !== seeded.length) return false
    this.legs = resolved
    this.expiration = series
    const first = this.chain.find((it) => it.expiration != null && it.expiration.equals(series))
    if (first) this.snapshotPointValue(first)
    await this.persist()
    return true
  }

  /** Legs still missing a price: the payoff hides until none are (a 0-premium chart would mislead). */
  get unpricedLegCount(): number {
    return this.legs.filter((it) => StrategyLeg.coreLeg(it) == null).length
  }

  private get coreLegs(): OptionLeg[] | null {
    if (this.legs.length === 0 || this.unpricedLegCount > 0) return null
    return this.legs.map((it) => StrategyLeg.coreLeg(it)!)
  }

  /** Exact expiration payoff; null until every leg is priced. Cached: the chart reads it on every hover. */
  get analysis(): StrategyAnalysis | null {
    const cache = this.analysisCache
    if (cache && cache.legs === this.legs && cache.futures === this.futuresPriceText) return cache.value
    let value: StrategyAnalysis | null = null
    const core = this.coreLegs
    if (core) {
      try {
        const [from, to] = this.chartRange(core)
        value = {
          breakevens: OptionPayoff.breakevens(core),
          maxProfit: OptionPayoff.maxProfit(core),
          maxLoss: OptionPayoff.maxLoss(core),
          profile: this.chartProfile(core, from, to),
        }
      } catch (e) {
        if (!(e instanceof CalculationError)) throw e
        value = null
      }
    }
    this.analysisCache = { legs: this.legs, futures: this.futuresPriceText, value }
    return value
  }

  /** The even grid plus the strikes: the payoff turns exactly there, and the grid would cut the corner off. */
  private chartProfile(core: OptionLeg[], from: Decimal, to: Decimal): PayoffPoint[] {
    const kinks = core
      .flatMap((it) => (it.kind.kind === 'option' ? [it.kind.strike] : []))
      .filter((it) => it.gte(from) && it.lte(to))
      .map((it) => ({ underlying: it, profit: OptionPayoff.profit(core, it) }))
    const sorted = [...OptionPayoff.profile({ legs: core, from, to, steps: CHART_STEPS }), ...kinks]
      .sort((a, b) => a.underlying.comparedTo(b.underlying))
    return sorted.filter((it, index) => index === 0 || !it.underlying.eq(sorted[index - 1].underlying))
  }

  /** The strikes (or the entry) padded by about 30% of their span. */
  private chartRange(core: OptionLeg[]): [Decimal, Decimal] {
    const anchors = core.map((it) => (it.kind.kind === 'option' ? it.kind.strike : it.kind.entryPrice))
    const futures = positive(parseDecimal(this.futuresPriceText))
    if (futures) anchors.push(futures)
    const low = Decimal.min(...anchors)
    const high = Decimal.max(...anchors)
    const pad = Decimal.max(over(high.minus(low), d(2)), over(high, d(10)))
    return [Decimal.max(ZERO, low.minus(pad)), high.plus(pad)]
  }

  /** P/L of the whole strategy after N days at one volatility for every leg (disclosed in the UI). */
  get whatIf(): OptionOutcome<StrategyWhatIfOutput> {
    const core = this.coreLegs
    if (!core) return OptionOutcome.Empty
    const target = positive(parseDecimal(this.whatIfFuturesText))
    if (!target) return OptionOutcome.Empty
    const hasOptionLegs = core.some((it) => it.kind.kind === 'option')
    const days = this.daysToExpiry
    // Underlying-only strategies are linear: no series, no time axis.
    if (hasOptionLegs && days == null) return OptionOutcome.Empty
    const elapsed = elapsedDays(this.whatIfDaysText)
    if (elapsed == null) return OptionOutcome.invalid(text('option_error_whatif_days'))
    const remaining = Math.max(0, (days ?? 0) - elapsed)
    let vol = ONE // Irrelevant at expiry or without option legs.
    if (remaining > 0 && hasOptionLegs) {
      const typed = positive(parseDecimal(this.whatIfVolText))
      if (!typed) return OptionOutcome.invalid(text('option_error_whatif_vol'))
      vol = over(typed, HUNDRED)
    }
    try {
      const years = hasOptionLegs ? over(d(remaining), DAYS_PER_YEAR) : ZERO
      const points = OptionScenario.profit({ legs: core, futures: target, timeToExpiryYears: years, volatility: vol })
      const point = this.pointValue
      return OptionOutcome.value({ profitPoints: points, profitMoney: point ? points.times(point) : null, remainingDays: remaining })
    } catch (e) {
      if (!(e instanceof CalculationError)) throw e
      return OptionOutcome.invalid(text('error_calculation_failed'))
    }
  }

  async rename(newName: string): Promise<void> {
    const trimmed = newName.trim()
    if (trimmed === '') return
    this.name = trimmed
    await this.persist()
  }

  async setFuturesPrice(value: string): Promise<void> {
    this.futuresPriceText = value
    await this.persist()
  }

  async setWhatIfFutures(value: string): Promise<void> {
    this.whatIfFuturesText = value
    await this.persist()
  }

  async setWhatIfVol(value: string): Promise<void> {
    this.whatIfVolText = value
    await this.persist()
  }

  async setWhatIfDays(value: string): Promise<void> {
    this.whatIfDaysText = value
    await this.persist()
  }

  /** Updates the state synchronously (so typing never lags), then stores it. */
  private persist(): Promise<void> {
    const payload: StrategyPayload = {
      legs: this.legs,
      expiration: this.expiration,
      pointValueText: this.pointValueText,
      futuresPriceText: this.futuresPriceText === this.autofilledFuturesPrice ? '' : this.futuresPriceText,
      whatIfFuturesText: this.whatIfFuturesText,
      whatIfVolText: this.whatIfVolText,
      whatIfDaysText: this.whatIfDaysText,
    }
    const updated: OptionStrategyEntity = {
      ...this.entity,
      name: this.name,
      legsJSON: StrategyPayload.encode(payload),
      updatedAt: this.now(),
    }
    this.entity = updated
    this.changed()
    this.saving = this.saving.then(() => this.store.update(updated))
    return this.saving
  }

  async autoFillFuturesPrice(provider: OptionChainProviding): Promise<void> {
    if (this.futuresPriceText.trim() !== '') return
    const symbol = this.underlyingSymbol
    if (!symbol) return
    const quote = await fetchQuoteText(provider, symbol)
    if (!quote) return
    if (this.futuresPriceText.trim() === '') {
      this.futuresPriceText = quote
      this.autofilledFuturesPrice = quote
      this.changed()
    }
  }
}
