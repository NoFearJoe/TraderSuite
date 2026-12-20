import { Temporal } from 'temporal-polyfill'
import type { BondCashFlow } from '../core/bonds/BondCashFlow'
import { BondLadder } from '../core/bonds/BondLadder'
import type { YieldCompounding } from '../core/bonds/BondMath'
import { IncomeGoal, type IncomeGoalResult } from '../core/bonds/IncomeGoal'
import {
  type AnalyticsPosition, type BreakdownSlice, type Concentration, type CurvePoint, type DefaultScenario, PortfolioAnalytics,
  type PortfolioSummary, type PositionMetrics, type RateShockRow, type RiskPoint, type YearAmount, issuerKeyOf,
} from '../core/bonds/PortfolioAnalytics'
import { PortfolioTax, type PortfolioTaxResult, TAX_ACCOUNTS, TAX_RATES, type TaxAccount } from '../core/bonds/PortfolioTax'
import { type Decimal, ZERO, d } from '../core/decimal'
import type { BondIssuer, BondPrice, BondProviding, BondSummary, YieldCurve } from '../exchange/Capabilities'
import type { ExchangeRegistry } from '../exchange/ExchangeRegistry'
import { ExchangeID } from '../exchange/ExchangeTypes'
import type { BondStore } from '../persistence/BondStore'
import type { UUID } from '../persistence/Entities'
import type { KeyValueStore } from '../persistence/KeyValueStore'
import type { PortfolioStore } from '../persistence/PortfolioStore'
import type { BondStrategyStore, LadderStore } from '../persistence/Stores'
import { Observable } from '../ui/Observable'
import { analyticsPosition, candidatePosition } from './AnalyticsPositions'
import { BondPortfolioViewModel } from './BondPortfolios'
import { cachedMarketList, isExchangeError } from './Bonds'
import { parseDecimal } from './Formatting'
import { UiText } from './ui/Common'

export { accruedInScheduleMoney, analyticsPosition, candidatePosition } from './AnalyticsPositions'

const MOSCOW = 'Europe/Moscow'
/** The rate moves the scenario table shows, in basis points. */
export const RATE_SHIFTS_BP = [-300, -200, -100, 100, 200, 300] as const
/** Recovery presets for the default scenario, as fractions of the face. */
export const RECOVERY_PRESETS = [0, 0.3, 0.5] as const
/** A non-government issuer above this share of the value is flagged (product owner, 2026-12-06). */
export const ISSUER_WARN_SHARE = 0.15

/** Per-portfolio analytics settings, kept in the preferences (`bonds.analytics.<portfolio id>`). */
export interface AnalyticsSettings {
  readonly account: TaxAccount
  readonly rate: (typeof TAX_RATES)[number]
  /** The monthly income goal as typed; "" = none. */
  readonly goalText: string
}

export const AnalyticsSettings = {
  DEFAULT: { account: 'BROKERAGE', rate: '0.13', goalText: '' } as AnalyticsSettings,
  key(portfolioID: UUID): string {
    return `bonds.analytics.${portfolioID}`
  },
  load(preferences: KeyValueStore, portfolioID: UUID): AnalyticsSettings {
    try {
      const raw = JSON.parse(preferences.getString(AnalyticsSettings.key(portfolioID)) ?? '{}') as Partial<AnalyticsSettings>
      return {
        account: TAX_ACCOUNTS.includes(raw.account as TaxAccount) ? (raw.account as TaxAccount) : AnalyticsSettings.DEFAULT.account,
        rate: TAX_RATES.includes(raw.rate as '0.13') ? (raw.rate as '0.13') : AnalyticsSettings.DEFAULT.rate,
        goalText: typeof raw.goalText === 'string' ? raw.goalText : '',
      }
    } catch {
      return AnalyticsSettings.DEFAULT
    }
  },
  save(preferences: KeyValueStore, portfolioID: UUID, settings: AnalyticsSettings): void {
    preferences.putString(AnalyticsSettings.key(portfolioID), JSON.stringify(settings))
  },
}

/** Everything the analytics screen shows, computed at once from the positions' metrics. */
export interface AnalyticsReport {
  readonly metrics: readonly PositionMetrics[]
  readonly summary: PortfolioSummary
  readonly categories: readonly BreakdownSlice[]
  readonly currencies: readonly BreakdownSlice[]
  readonly couponTypes: readonly BreakdownSlice[]
  readonly concentration: Concentration
  readonly redemptions: readonly YearAmount[]
  readonly riskPoints: readonly RiskPoint[]
  readonly rateShock: readonly RateShockRow[]
  /** Positions left out: no schedule yet. */
  readonly missing: readonly string[]
}

/** The coupon type groups of the breakdown. */
function couponGroup(m: PositionMetrics): string {
  if (m.position.isFloating) return 'floating'
  if (m.isEstimated) return 'unknown'
  return 'fixed'
}

export const BondAnalytics = {
  report(args: {
    positions: readonly AnalyticsPosition[]
    missing: readonly string[]
    curve: YieldCurve | null
    curveCurrency: string | null
    now: Temporal.Instant
    compounding: YieldCompounding
  }): AnalyticsReport {
    const { positions, missing, curve, curveCurrency, now, compounding } = args
    const metrics = positions.map((p) => PortfolioAnalytics.metrics(p, now, compounding))
    const points: CurvePoint[] | null = curve ? curve.points.map((p) => ({ years: p.years, yieldPercent: p.yieldPercent })) : null
    return {
      metrics,
      summary: PortfolioAnalytics.summary(metrics, now),
      categories: PortfolioAnalytics.breakdown(metrics, (m) => m.position.categoryKey),
      currencies: PortfolioAnalytics.breakdown(metrics, (m) => m.position.currencyCode),
      couponTypes: PortfolioAnalytics.breakdown(metrics, couponGroup),
      concentration: PortfolioAnalytics.concentration(metrics, ISSUER_WARN_SHARE),
      redemptions: PortfolioAnalytics.redemptionsByYear(metrics, MOSCOW),
      riskPoints: PortfolioAnalytics.riskMap(metrics, points, (m) => m.position.currencyCode === curveCurrency),
      rateShock: PortfolioAnalytics.rateShock(metrics, RATE_SHIFTS_BP, now, compounding),
      missing,
    }
  },
}

/** Before/after of adding a bond: what the preview shows. */
export interface PurchaseImpact {
  readonly before: PortfolioSummary | null
  readonly after: PortfolioSummary
  /** The candidate's issuer share and the largest issuer share, after. */
  readonly issuerShareAfter: number
  readonly topIssuerShareBefore: number | null
  readonly topIssuerShareAfter: number
  /** True when the candidate's issuer crosses the warning share. */
  readonly issuerOverweight: boolean
  /** The candidate's own yield (fraction) and duration; null when the model can't solve them. */
  readonly candidateYield: number | null
  readonly candidateDuration: number | null
}

export function purchaseImpact(
  current: readonly AnalyticsPosition[],
  candidate: AnalyticsPosition,
  now: Temporal.Instant,
  compounding: YieldCompounding,
): PurchaseImpact {
  const before = current.map((p) => PortfolioAnalytics.metrics(p, now, compounding))
  // Adding a bond already held adds to its quantity.
  const merged = current.some((p) => p.symbol === candidate.symbol)
    ? current.map((p) => (p.symbol === candidate.symbol ? { ...p, quantity: p.quantity + candidate.quantity } : p))
    : [...current, candidate]
  const after = merged.map((p) => PortfolioAnalytics.metrics(p, now, compounding))
  const concentrationAfter = PortfolioAnalytics.concentration(after, ISSUER_WARN_SHARE)
  const key = issuerKeyOf(candidate)
  const mine = PortfolioAnalytics.metrics(candidate, now, compounding)
  return {
    before: before.length > 0 ? PortfolioAnalytics.summary(before, now) : null,
    after: PortfolioAnalytics.summary(after, now),
    issuerShareAfter: concentrationAfter.issuers.find((s) => s.key === key)?.share ?? 0,
    topIssuerShareBefore: before.length > 0 ? PortfolioAnalytics.concentration(before).topShare : null,
    topIssuerShareAfter: concentrationAfter.topShare,
    issuerOverweight: concentrationAfter.overweight.includes(key),
    candidateYield: mine.yield,
    candidateDuration: mine.macaulayYears,
  }
}

/**
 * Drives the portfolio's analytics screen (web): loads the positions' schedules (through the portfolio
 * model), market prices, issuers and the government curve, then computes the report, the tax picture,
 * the income goal and the default scenario. Settings persist per portfolio in the preferences.
 */
export class BondAnalyticsViewModel extends Observable {
  readonly base: BondPortfolioViewModel
  private readonly bondStore: BondStore
  private readonly registry: ExchangeRegistry
  private readonly preferences: KeyValueStore
  private readonly portfolioID: UUID

  prices = new Map<string, BondPrice>()
  curve: YieldCurve | null = null
  isLoading = false
  isLoaded = false
  errorMessage: UiText | null = null
  settings: AnalyticsSettings
  /** The issuer the default scenario hits; null = the largest non-government one. */
  defaultIssuer: string | null = null
  recovery: number = RECOVERY_PRESETS[0]

  constructor(args: {
    portfolioID: UUID
    portfolios: PortfolioStore
    bonds: BondStore
    ladders: LadderStore
    strategies: BondStrategyStore
    registry: ExchangeRegistry
    preferences: KeyValueStore
  }) {
    super()
    this.portfolioID = args.portfolioID
    this.base = new BondPortfolioViewModel(args.portfolioID, args.portfolios, args.bonds, args.ladders, args.strategies, args.registry)
    this.bondStore = args.bonds
    this.registry = args.registry
    this.preferences = args.preferences
    this.settings = AnalyticsSettings.load(args.preferences, args.portfolioID)
  }

  get exchange(): ExchangeID {
    return this.base.exchange
  }

  private get provider(): BondProviding | null {
    return this.registry.bondProvider(this.exchange)
  }

  get compounding(): YieldCompounding {
    return this.provider?.yieldCompounding ?? 'ANNUAL'
  }

  /** Positions, schedules, then prices, issuers and the curve; a failed extra only loses its figure. */
  async load(now: Temporal.Instant = Temporal.Now.instant()): Promise<void> {
    this.isLoading = true
    this.changed()
    try {
      await this.base.reload()
      if (this.base.isMissing) return
      await this.base.loadMissingSchedules(now)
      this.errorMessage = this.base.errorMessage
      const provider = this.provider
      const symbols = this.base.positions.filter((p) => p.quantity > 0).map((p) => p.symbol)
      if (provider && symbols.length > 0) {
        await Promise.all([this.loadPrices(provider, symbols), this.loadIssuers(provider, symbols), this.loadCurve(provider)])
      }
    } finally {
      this.isLoading = false
      this.isLoaded = true
      this.changed()
    }
  }

  private async loadPrices(provider: BondProviding, symbols: string[]): Promise<void> {
    try {
      this.prices = await provider.fetchBondPrices(symbols)
    } catch (error) {
      if (!isExchangeError(error)) throw error
      this.errorMessage = UiText.of('web_analytics_error_prices')
    }
  }

  private async loadIssuers(provider: BondProviding, symbols: string[]): Promise<void> {
    if (!provider.fetchBondIssuers) return
    const unknown = symbols.filter((s) => !this.base.cachedBonds.get(s)?.issuerID)
    if (unknown.length === 0) return
    try {
      const issuers = await provider.fetchBondIssuers(unknown)
      for (const [symbol, issuer] of issuers) {
        const bond = this.base.cachedBonds.get(symbol)
        if (bond) this.base.cachedBonds.set(symbol, await this.bondStore.saveIssuer(bond, issuer.id, issuer.name))
      }
    } catch (error) {
      if (!isExchangeError(error)) throw error
    }
  }

  private async loadCurve(provider: BondProviding): Promise<void> {
    if (!provider.fetchYieldCurve) return
    try {
      this.curve = await provider.fetchYieldCurve()
    } catch (error) {
      if (!isExchangeError(error)) throw error
    }
  }

  /** The analytics positions and the names of those without a schedule yet. */
  positions(now: Temporal.Instant = Temporal.Now.instant()): { positions: AnalyticsPosition[]; missing: string[] } {
    const positions: AnalyticsPosition[] = []
    const missing: string[] = []
    for (const position of this.base.positions) {
      if (position.quantity <= 0) continue
      const mapped = analyticsPosition({
        position, bond: this.base.cachedBonds.get(position.symbol), price: this.prices.get(position.symbol), now,
      })
      if (mapped) positions.push(mapped)
      else missing.push(position.displayName)
    }
    return { positions, missing }
  }

  /** The curve applies to bonds in the exchange's own currency (the ОФЗ curve is in rubles). */
  private get curveCurrency(): string | null {
    return this.curve ? ExchangeID.info(this.exchange).currencyCode : null
  }

  report(now: Temporal.Instant = Temporal.Now.instant()): AnalyticsReport {
    const { positions, missing } = this.positions(now)
    return BondAnalytics.report({ positions, missing, curve: this.curve, curveCurrency: this.curveCurrency, now, compounding: this.compounding })
  }

  tax(report: AnalyticsReport, now: Temporal.Instant = Temporal.Now.instant()): PortfolioTaxResult {
    return PortfolioTax.calculate({
      metrics: report.metrics,
      settings: { account: this.settings.account, rate: d(this.settings.rate) },
      now,
      compounding: this.compounding,
    })
  }

  /** The coupon tax rate the income goal applies: 0 on the exempt accounts. */
  get couponTaxRate(): Decimal {
    return this.settings.account === 'BROKERAGE' || this.settings.account === 'IIS_A' ? d(this.settings.rate) : ZERO
  }

  get goal(): Decimal | null {
    const parsed = parseDecimal(this.settings.goalText)
    return parsed && parsed.gt(0) ? parsed : null
  }

  incomeGoal(report: AnalyticsReport, now: Temporal.Instant = Temporal.Now.instant()): IncomeGoalResult | null {
    const target = this.goal
    if (!target) return null
    const holdings = report.metrics.map((m) => ({ name: m.position.name, quantity: m.position.quantity, flows: m.position.flows }))
    return IncomeGoal.calculate({
      payments: BondLadder.calendar(holdings, now, MOSCOW),
      target,
      couponTaxRate: this.couponTaxRate,
      currentYield: report.summary.currentYield,
      now,
      zone: MOSCOW,
    })
  }

  /** The issuer the scenario hits: the chosen one while held, else the largest non-government one, else the largest. */
  scenarioIssuer(report: AnalyticsReport): string | null {
    const issuers = report.concentration.issuers
    if (this.defaultIssuer && issuers.some((s) => s.key === this.defaultIssuer)) return this.defaultIssuer
    return (issuers.find((s) => !s.isGovernment) ?? issuers[0])?.key ?? null
  }

  defaultScenario(report: AnalyticsReport): DefaultScenario | null {
    const issuer = this.scenarioIssuer(report)
    return issuer ? PortfolioAnalytics.issuerDefault(report.metrics, issuer, this.recovery) : null
  }

  setDefaultIssuer(key: string): void {
    this.defaultIssuer = key
    this.changed()
  }

  setRecovery(recovery: number): void {
    this.recovery = Math.min(1, Math.max(0, recovery))
    this.changed()
  }

  updateSettings(change: Partial<AnalyticsSettings>): void {
    this.settings = { ...this.settings, ...change }
    AnalyticsSettings.save(this.preferences, this.portfolioID, this.settings)
    this.changed()
  }

  /** Manual portfolios only: a strategy-created one changes through its strategy. */
  get canEditPositions(): boolean {
    return !this.base.isManaged
  }

  async setPurchaseDate(symbol: string, date: Temporal.PlainDate | null): Promise<void> {
    await this.base.setPurchaseDate(symbol, date == null ? null : date.toZonedDateTime({ timeZone: MOSCOW, plainTime: '12:00' }).toInstant())
    this.changed()
  }
}

/**
 * The add dialog's preview (web): fetches the candidate's schedule and issuer once per bond, then
 * compares the portfolio before and after for a quantity and price.
 */
export class PurchasePreviewModel extends Observable {
  private readonly registry: ExchangeRegistry
  private readonly exchange: ExchangeID
  private readonly current: (prices: ReadonlyMap<string, BondPrice>) => AnalyticsPosition[]

  /** The held bonds' market prices, from the session's market list (no request). */
  prices = new Map<string, BondPrice>()
  summary: BondSummary | null = null
  flows: BondCashFlow[] | null = null
  issuer: BondIssuer | null = null
  isLoading = false
  failed = false
  private generation = 0

  constructor(registry: ExchangeRegistry, exchange: ExchangeID, current: (prices: ReadonlyMap<string, BondPrice>) => AnalyticsPosition[]) {
    super()
    this.registry = registry
    this.exchange = exchange
    this.current = current
  }

  async select(summary: BondSummary): Promise<void> {
    const generation = ++this.generation
    this.summary = summary
    this.flows = null
    this.issuer = null
    this.failed = false
    this.isLoading = true
    this.changed()
    const provider = this.registry.bondProvider(this.exchange)
    const listed = await cachedMarketList(this.registry, this.exchange)
    if (listed) {
      this.prices = new Map(listed.filter((b) => b.lastPricePercent != null)
        .map((b) => [b.symbol, { percent: b.lastPricePercent as Decimal, changePercent: null }]))
    }
    try {
      if (!provider) throw new Error('no provider')
      const [schedule, issuers] = await Promise.all([
        provider.fetchBondSchedule(summary.symbol),
        provider.fetchBondIssuers?.([summary.symbol]).catch(() => new Map<string, BondIssuer>()) ?? Promise.resolve(new Map<string, BondIssuer>()),
      ])
      if (generation !== this.generation) return
      this.flows = schedule.flows
      this.issuer = issuers.get(summary.symbol) ?? null
    } catch (error) {
      if (generation !== this.generation) return
      if (error instanceof Error && !isExchangeError(error) && error.message !== 'no provider') throw error
      this.failed = true
    } finally {
      if (generation === this.generation) {
        this.isLoading = false
        this.changed()
      }
    }
  }

  impact(quantityText: string, priceText: string, now: Temporal.Instant = Temporal.Now.instant()): PurchaseImpact | null {
    const summary = this.summary
    const flows = this.flows
    const quantity = parseDecimal(quantityText)
    if (!summary || !flows || flows.length === 0 || quantity == null || quantity.lt(1)) return null
    const price = parseDecimal(priceText)
    const candidate = candidatePosition({
      summary, flows, issuer: this.issuer, quantity: quantity.trunc().toNumber(), price: price && price.gt(0) ? price : null, now,
    })
    const compounding = this.registry.bondProvider(this.exchange)?.yieldCompounding ?? 'ANNUAL'
    return purchaseImpact(this.current(this.prices), candidate, now, compounding)
  }
}
