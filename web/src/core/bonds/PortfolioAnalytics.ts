import type { Temporal } from 'temporal-polyfill'
import { CalculationError, Decimal, ZERO, d, over, toModelDecimal } from '../decimal'
import type { BondCashFlow } from './BondCashFlow'
import { BondMath, type YieldCompounding } from './BondMath'

/**
 * Portfolio analytics (web): what a bond portfolio is worth, yields and risks, built from each
 * position's cached schedule and a price. Pure and deterministic: the caller passes `now`.
 *
 * Money (values, flows, losses) stays Decimal. Yields, durations and the rate-shock repricing are
 * model math in `number` (see `BondMath`): estimates, shown with "≈", never fed back into exact money.
 */

/** Where a position's price came from: the exchange, the price the user paid, or the face (100 %). */
export const PRICE_SOURCES = ['MARKET', 'PURCHASE', 'FACE'] as const
export type PriceSource = (typeof PRICE_SOURCES)[number]

/** One position as the analytics sees it. Amounts are per bond unless named otherwise. */
export interface AnalyticsPosition {
  readonly symbol: string
  readonly name: string
  readonly quantity: number
  /** The whole cached schedule (past flows are ignored). */
  readonly flows: readonly BondCashFlow[]
  /** Current face per bond in the face currency. */
  readonly faceValue: Decimal
  /** Market clean price in percent of face; null when the market has none. */
  readonly marketPricePercent: Decimal | null
  /** Accrued coupon per bond in the SCHEDULE's money (see `scheduleNotional`); null = unknown (taken as 0). */
  readonly accruedInterest: Decimal | null
  /** What the user paid per bond, in the portfolio's money; null = not entered. */
  readonly purchasePrice: Decimal | null
  /** When the bonds were bought. */
  readonly purchaseDate: Temporal.Instant
  /** Opaque keys the breakdowns group by ("" = unknown). */
  readonly categoryKey: string
  readonly currencyCode: string
  readonly issuerID: string
  readonly issuerName: string
  /** True for bonds of the state (no credit concentration warning for them). */
  readonly isGovernment: boolean
  /** True for floaters and linkers: their price hardly moves with rates. */
  readonly isFloating: boolean
  /** A put/call offer the bond is valued to, with its buyback price per bond. */
  readonly offerDate: Temporal.Instant | null
  readonly buybackPrice: Decimal | null
}

/** Per-position figures. */
export interface PositionMetrics {
  readonly position: AnalyticsPosition
  /** Dirty price per bond in the schedule's money. */
  readonly dirtyPrice: Decimal
  readonly priceSource: PriceSource
  /** dirtyPrice × quantity. */
  readonly value: Decimal
  /** purchasePrice × quantity; null when the price wasn't entered. */
  readonly cost: Decimal | null
  /** The flows the bond is valued to: up to the offer when it has one, else to maturity. */
  readonly horizonFlows: readonly BondCashFlow[]
  /** The last horizon date: the offer or maturity; null when nothing is left to pay. */
  readonly horizonDate: Temporal.Instant | null
  readonly toOffer: boolean
  /** False for a bond whose horizon returns no face (a perpetual): no yield, duration or horizon date. */
  readonly redeems: boolean
  /** Yield to the horizon as a fraction (0.15 = 15 %); null when the model can't solve it. */
  readonly yield: number | null
  readonly macaulayYears: number | null
  readonly modifiedDuration: number | null
  readonly convexity: number | null
  /** Coupons of the next 12 months over the clean price (fraction); null when unknown. */
  readonly currentYield: number | null
  /** True when some horizon flow is an estimate (an unset floater coupon). */
  readonly isEstimated: boolean
  /** More than one principal payment ahead: the face is repaid in parts. */
  readonly isAmortizing: boolean
}

const DAY_MS = 86_400_000
const YEAR_MS = 365 * DAY_MS

const after = (flow: BondCashFlow, now: Temporal.Instant) => flow.date.epochNanoseconds > now.epochNanoseconds

/** A model figure, or null when the model has no answer. */
function attempt<T>(block: () => T): T | null {
  try {
    return block()
  } catch (error) {
    if (error instanceof CalculationError) return null
    throw error
  }
}

function sum<T>(items: readonly T[], amount: (item: T) => Decimal): Decimal {
  return items.reduce((total, item) => total.plus(amount(item)), ZERO)
}

/** Value-weighted average of a model figure over the metrics that have it; null when none do. */
function weighted(metrics: readonly PositionMetrics[], figure: (m: PositionMetrics) => number | null): number | null {
  let weight = 0
  let total = 0
  for (const m of metrics) {
    const value = figure(m)
    const w = m.value.toNumber()
    if (value == null || !Number.isFinite(value) || w <= 0) continue
    weight += w
    total += value * w
  }
  return weight > 0 ? total / weight : null
}

/**
 * The money of a bond's remaining face in the schedule's currency: the sum of its future principal
 * flows. MOEX pays currency bonds' flows in rubles (`value_rub`) while the face is quoted in the face
 * currency, so a price in percent of face is applied to THIS amount. Falls back to the face when the schedule shows no principal (a truncated schedule).
 */
function scheduleNotional(position: AnalyticsPosition, now: Temporal.Instant): Decimal {
  const principal = sum(position.flows.filter((f) => f.kind === 'PRINCIPAL' && after(f, now)), (f) => f.amount)
  return principal.gt(0) ? principal : position.faceValue
}

/** Dirty price per bond: the market price, else the price paid, else the face. */
function dirtyPrice(position: AnalyticsPosition, now: Temporal.Instant): { price: Decimal; source: PriceSource } {
  const notional = scheduleNotional(position, now)
  const accrued = position.accruedInterest ?? ZERO
  if (position.marketPricePercent != null && position.marketPricePercent.gt(0)) {
    return { price: over(notional.times(position.marketPricePercent), d(100)).plus(accrued), source: 'MARKET' }
  }
  if (position.purchasePrice != null && position.purchasePrice.gt(0)) return { price: position.purchasePrice, source: 'PURCHASE' }
  return { price: notional.plus(accrued), source: 'FACE' }
}

/** Flows to the offer (coupons up to it + the buyback) when the bond has a future one, else all future flows. */
function horizon(position: AnalyticsPosition, now: Temporal.Instant): { flows: BondCashFlow[]; toOffer: boolean } {
  const future = BondMath.futureFlows(position.flows, now)
  const offer = position.offerDate
  if (offer != null && offer.epochNanoseconds > now.epochNanoseconds) {
    const last = future.at(-1)
    if (last == null || offer.epochNanoseconds < last.date.epochNanoseconds) {
      // MOEX `BUYBACKPRICE` is in percent of face (verified live 2026-12-06: 100 on a 1000 face).
      const notional = scheduleNotional(position, now)
      const buyback = position.buybackPrice != null && position.buybackPrice.gt(0)
        ? over(notional.times(position.buybackPrice), d(100))
        : notional
      return { flows: BondMath.flowsToOffer(future, offer, buyback), toOffer: true }
    }
  }
  return { flows: future, toOffer: false }
}

export const PortfolioAnalytics = {
  /** The figures of one position at [now]. */
  metrics(position: AnalyticsPosition, now: Temporal.Instant, compounding: YieldCompounding = 'ANNUAL'): PositionMetrics {
    const { price, source } = dirtyPrice(position, now)
    const { flows, toOffer } = horizon(position, now)
    const settlement = now
    // A perpetual (no maturity, no amortization, no offer) never returns its face: the schedule ISS
    // publishes stops at some coupon, and a yield over it would read as losing the face. No yield then.
    const redeems = flows.some((f) => f.kind === 'PRINCIPAL')
    const ytm = redeems && price.gt(0)
      ? attempt(() => BondMath.yieldToMaturity({ dirtyPrice: price, flows, settlement, compounding }))
      : null
    const macaulay = ytm == null ? null : attempt(() => BondMath.macaulayDuration({ yieldRate: ytm, flows, settlement, compounding }))
    const modified = ytm == null || macaulay == null ? null : attempt(() => BondMath.modifiedDuration(macaulay, ytm, compounding))
    const convexity = ytm == null ? null : attempt(() => BondMath.convexity({ yieldRate: ytm, flows, settlement, compounding }))
    const yearAhead = now.add({ hours: 365 * 24 })
    const coupons12 = sum(
      position.flows.filter((f) => f.kind === 'COUPON' && after(f, now) && f.date.epochNanoseconds <= yearAhead.epochNanoseconds),
      (f) => f.amount,
    )
    const clean = price.minus(position.accruedInterest ?? ZERO)
    const principalsAhead = position.flows.filter((f) => f.kind === 'PRINCIPAL' && after(f, now)).length
    return {
      position,
      dirtyPrice: price,
      priceSource: source,
      value: price.times(position.quantity),
      cost: position.purchasePrice != null && position.purchasePrice.gt(0) ? position.purchasePrice.times(position.quantity) : null,
      horizonFlows: flows,
      horizonDate: redeems ? flows.at(-1)?.date ?? null : null,
      redeems,
      toOffer,
      yield: ytm?.toNumber() ?? null,
      macaulayYears: macaulay?.toNumber() ?? null,
      modifiedDuration: modified?.toNumber() ?? null,
      convexity: convexity?.toNumber() ?? null,
      currentYield: clean.gt(0) && coupons12.gt(0) ? coupons12.toNumber() / clean.toNumber() : null,
      isEstimated: flows.some((f) => f.isEstimated === true),
      isAmortizing: principalsAhead > 1,
    }
  },

  /** The portfolio's totals and value-weighted averages. */
  summary(metrics: readonly PositionMetrics[], now: Temporal.Instant): PortfolioSummary {
    const value = sum(metrics, (m) => m.value)
    const priced = metrics.filter((m) => m.cost != null)
    const cost = priced.length > 0 ? sum(priced, (m) => m.cost ?? ZERO) : null
    const share = (pick: (m: PositionMetrics) => boolean) =>
      value.gt(0) ? sum(metrics.filter(pick), (m) => m.value).toNumber() / value.toNumber() : 0
    return {
      positionCount: metrics.length,
      value,
      cost,
      /** Gain over the positions that have a price paid: their value minus what they cost. */
      unrealizedGain: cost == null ? null : sum(priced, (m) => m.value).minus(cost),
      yield: weighted(metrics, (m) => m.yield),
      macaulayYears: weighted(metrics, (m) => m.macaulayYears),
      modifiedDuration: weighted(metrics, (m) => m.modifiedDuration),
      currentYield: weighted(metrics, (m) => m.currentYield),
      yearsToRedemption: weighted(metrics, (m) =>
        m.horizonDate == null ? null : Math.max(0, (m.horizonDate.epochMilliseconds - now.epochMilliseconds) / YEAR_MS)),
      floatingShare: share((m) => m.position.isFloating),
      offerShare: share((m) => m.toOffer),
      amortizingShare: share((m) => m.isAmortizing),
      estimatedShare: share((m) => m.isEstimated),
      marketPricedShare: share((m) => m.priceSource === 'MARKET'),
      isEstimated: metrics.some((m) => m.isEstimated || m.priceSource !== 'MARKET'),
    }
  },

  /** Value by a key, largest first; [label] names a group (the first position's). */
  breakdown(
    metrics: readonly PositionMetrics[],
    key: (m: PositionMetrics) => string,
    label: (m: PositionMetrics) => string = key,
  ): BreakdownSlice[] {
    const total = sum(metrics, (m) => m.value)
    const groups = new Map<string, { label: string; value: Decimal; symbols: string[] }>()
    for (const m of metrics) {
      const k = key(m)
      const group = groups.get(k) ?? { label: label(m), value: ZERO, symbols: [] }
      group.value = group.value.plus(m.value)
      group.symbols.push(m.position.symbol)
      groups.set(k, group)
    }
    return [...groups.entries()]
      .map(([k, g]) => ({
        key: k,
        label: g.label,
        value: g.value,
        share: total.gt(0) ? g.value.toNumber() / total.toNumber() : 0,
        symbols: g.symbols,
      }))
      .sort((a, b) => b.value.comparedTo(a.value) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  },

  /**
   * Issuer concentration. Bonds with an unknown issuer group by their own symbol (each is its own
   * debtor as far as we know). [warnAbove]: a non-government issuer above this share is flagged.
   */
  concentration(metrics: readonly PositionMetrics[], warnAbove = 0.15): Concentration {
    const issuerKey = (m: PositionMetrics) => m.position.issuerID || `symbol:${m.position.symbol}`
    const issuers = PortfolioAnalytics.breakdown(metrics, issuerKey, (m) => m.position.issuerName || m.position.name)
    const government = new Set(metrics.filter((m) => m.position.isGovernment).map(issuerKey))
    const hhi = issuers.reduce((total, slice) => total + slice.share * slice.share, 0)
    return {
      issuers: issuers.map((slice) => ({ ...slice, isGovernment: government.has(slice.key) })),
      topShare: issuers[0]?.share ?? 0,
      top5Share: issuers.slice(0, 5).reduce((total, slice) => total + slice.share, 0),
      herfindahl: hhi,
      effectiveIssuers: hhi > 0 ? 1 / hhi : 0,
      overweight: issuers.filter((slice) => !government.has(slice.key) && slice.share > warnAbove).map((slice) => slice.key),
      warnAbove,
    }
  },

  /**
   * Principal coming back per calendar year (in [zone]), to the horizon: an offer bond returns its
   * face at the offer. Amortizations spread over their years. Ascending by year.
   */
  redemptionsByYear(metrics: readonly PositionMetrics[], zone: string): YearAmount[] {
    const byYear = new Map<number, { amount: Decimal; symbols: Set<string> }>()
    for (const m of metrics) {
      for (const flow of m.horizonFlows) {
        if (flow.kind !== 'PRINCIPAL') continue
        const year = flow.date.toZonedDateTimeISO(zone).year
        const entry = byYear.get(year) ?? { amount: ZERO, symbols: new Set<string>() }
        entry.amount = entry.amount.plus(flow.amount.times(m.position.quantity))
        entry.symbols.add(m.position.name)
        byYear.set(year, entry)
      }
    }
    return [...byYear.entries()]
      .sort(([a], [b]) => a - b)
      .map(([year, entry]) => ({ year, amount: entry.amount, names: [...entry.symbols].sort() }))
  },

  /** The curve's yield (percent) at [years]: linear between points, flat beyond the ends. */
  curveYield(curve: readonly CurvePoint[], years: number): number | null {
    if (curve.length === 0 || !Number.isFinite(years)) return null
    if (years <= curve[0].years) return curve[0].yieldPercent
    const last = curve[curve.length - 1]
    if (years >= last.years) return last.yieldPercent
    for (let i = 1; i < curve.length; i++) {
      const right = curve[i]
      if (years <= right.years) {
        const left = curve[i - 1]
        const t = (years - left.years) / (right.years - left.years)
        return left.yieldPercent + t * (right.yieldPercent - left.yieldPercent)
      }
    }
    return last.yieldPercent
  },

  /**
   * Points of the risk/yield map: duration (Macaulay, years) against yield (percent), and the spread
   * over [curve] in basis points when one is given and [onCurve] says the bond belongs to it.
   */
  riskMap(
    metrics: readonly PositionMetrics[],
    curve: readonly CurvePoint[] | null,
    onCurve: (m: PositionMetrics) => boolean = () => true,
  ): RiskPoint[] {
    const points: RiskPoint[] = []
    for (const m of metrics) {
      if (m.yield == null || m.macaulayYears == null) continue
      const yieldPercent = m.yield * 100
      const curveAt = curve && onCurve(m) ? PortfolioAnalytics.curveYield(curve, m.macaulayYears) : null
      points.push({
        symbol: m.position.symbol,
        name: m.position.name,
        years: m.macaulayYears,
        yieldPercent,
        spreadBp: curveAt == null ? null : Math.round((yieldPercent - curveAt) * 100),
        share: 0,
        isEstimated: m.isEstimated || m.priceSource !== 'MARKET',
      })
    }
    const total = metrics.reduce((t, m) => t + m.value.toNumber(), 0)
    return points.map((p) => {
      const m = metrics.find((it) => it.position.symbol === p.symbol)
      return { ...p, share: m && total > 0 ? m.value.toNumber() / total : 0 }
    })
  },

  /**
   * Every rate moves by [shiftsBp]: each fixed-coupon bond is repriced EXACTLY over its horizon flows
   * at its yield + the shift (not the duration approximation). Floaters and linkers reset their
   * coupons with rates and are taken as unchanged. Positions the model can't price are left out.
   */
  rateShock(metrics: readonly PositionMetrics[], shiftsBp: readonly number[], now: Temporal.Instant, compounding: YieldCompounding = 'ANNUAL'): RateShockRow[] {
    const total = sum(metrics, (m) => m.value)
    return shiftsBp.map((shift) => {
      let change = ZERO
      const byPosition: { symbol: string; change: Decimal }[] = []
      for (const m of metrics) {
        if (m.yield == null || m.position.isFloating) continue
        const shifted = m.yield + shift / 10_000
        if (shifted <= -0.95) continue
        const price = attempt(() =>
          BondMath.price({ yieldRate: toModelDecimal(shifted), flows: m.horizonFlows, settlement: now, compounding }))
        if (price == null) continue
        // The model reprices the dirty price at the bond's own yield exactly: the move is the difference.
        const base = attempt(() =>
          BondMath.price({ yieldRate: toModelDecimal(m.yield ?? 0), flows: m.horizonFlows, settlement: now, compounding }))
        if (base == null) continue
        const delta = price.minus(base).times(m.position.quantity)
        change = change.plus(delta)
        byPosition.push({ symbol: m.position.symbol, change: delta })
      }
      return {
        shiftBp: shift,
        change,
        changeShare: total.gt(0) ? change.toNumber() / total.toNumber() : 0,
        byPosition: byPosition.sort((a, b) => a.change.comparedTo(b.change)),
      }
    })
  },

  /**
   * An issuer stops paying today and later returns [recovery] (0..1) of the remaining face. The
   * loss is what its bonds are worth now minus that recovery (never below zero); the income lost
   * is what its bonds would still pay to the horizon minus the recovery.
   */
  issuerDefault(metrics: readonly PositionMetrics[], issuerKey: string, recovery: number): DefaultScenario {
    const key = (m: PositionMetrics) => m.position.issuerID || `symbol:${m.position.symbol}`
    const hit = metrics.filter((m) => key(m) === issuerKey)
    const r = toModelDecimal(Math.min(1, Math.max(0, recovery)))
    const value = sum(metrics, (m) => m.value)
    const hitValue = sum(hit, (m) => m.value)
    // The face still owed: the horizon's principal, or the face of a perpetual.
    const owed = (m: PositionMetrics) => (m.redeems ? sum(m.horizonFlows.filter((f) => f.kind === 'PRINCIPAL'), (f) => f.amount) : m.position.faceValue)
    const recovered = sum(hit, (m) => owed(m).times(m.position.quantity)).times(r)
    const lossNow = Decimal.max(ZERO, hitValue.minus(recovered))
    const incomeAll = sum(metrics, (m) => sum(m.horizonFlows, (f) => f.amount).times(m.position.quantity))
    const incomeHit = sum(hit, (m) => sum(m.horizonFlows, (f) => f.amount).times(m.position.quantity))
    return {
      issuerKey,
      symbols: hit.map((m) => m.position.symbol),
      exposure: hitValue,
      exposureShare: value.gt(0) ? hitValue.toNumber() / value.toNumber() : 0,
      recovered,
      loss: lossNow,
      lossShare: value.gt(0) ? lossNow.toNumber() / value.toNumber() : 0,
      paymentsBefore: incomeAll,
      paymentsAfter: incomeAll.minus(incomeHit).plus(recovered),
    }
  },
}

export interface PortfolioSummary {
  readonly positionCount: number
  readonly value: Decimal
  /** What the positions with an entered price cost; null when none has one. */
  readonly cost: Decimal | null
  readonly unrealizedGain: Decimal | null
  /** Value-weighted model figures; null when no position has them. Yields are fractions. */
  readonly yield: number | null
  readonly macaulayYears: number | null
  readonly modifiedDuration: number | null
  readonly currentYield: number | null
  readonly yearsToRedemption: number | null
  /** Shares of the value, 0..1. */
  readonly floatingShare: number
  readonly offerShare: number
  readonly amortizingShare: number
  readonly estimatedShare: number
  readonly marketPricedShare: number
  /** True when any figure rests on an estimate (an unset coupon, or no market price). */
  readonly isEstimated: boolean
}

export interface BreakdownSlice {
  readonly key: string
  readonly label: string
  readonly value: Decimal
  /** 0..1 of the portfolio's value. */
  readonly share: number
  readonly symbols: readonly string[]
}

export interface IssuerSlice extends BreakdownSlice {
  readonly isGovernment: boolean
}

export interface Concentration {
  readonly issuers: readonly IssuerSlice[]
  readonly topShare: number
  readonly top5Share: number
  /** Σ share²: 1 = one issuer, 1/N = N equal issuers. */
  readonly herfindahl: number
  /** 1 / Herfindahl: "as diversified as N equal issuers". */
  readonly effectiveIssuers: number
  /** Keys of non-government issuers over [warnAbove]. */
  readonly overweight: readonly string[]
  readonly warnAbove: number
}

export interface YearAmount {
  readonly year: number
  readonly amount: Decimal
  readonly names: readonly string[]
}

export interface CurvePoint {
  readonly years: number
  readonly yieldPercent: number
}

export interface RiskPoint {
  readonly symbol: string
  readonly name: string
  readonly years: number
  readonly yieldPercent: number
  readonly spreadBp: number | null
  /** 0..1 of the portfolio's value: the dot's size. */
  readonly share: number
  readonly isEstimated: boolean
}

export interface RateShockRow {
  readonly shiftBp: number
  readonly change: Decimal
  /** change / portfolio value. */
  readonly changeShare: number
  /** Most negative first. */
  readonly byPosition: readonly { symbol: string; change: Decimal }[]
}

export interface DefaultScenario {
  readonly issuerKey: string
  readonly symbols: readonly string[]
  readonly exposure: Decimal
  readonly exposureShare: number
  readonly recovered: Decimal
  readonly loss: Decimal
  readonly lossShare: number
  /** Everything the portfolio still pays to the horizons, before and after the default. */
  readonly paymentsBefore: Decimal
  readonly paymentsAfter: Decimal
}

/** The key `concentration` and `issuerDefault` group a position by. */
export function issuerKeyOf(position: AnalyticsPosition): string {
  return position.issuerID || `symbol:${position.symbol}`
}

