import type { Temporal } from 'temporal-polyfill'
import { CalculationError, type Decimal, ONE, ZERO, d, over, toModelDecimal } from '../decimal'
import type { BondCashFlow } from './BondCashFlow'

/**
 * How a quoted yield compounds. Markets disagree: MOEX quotes effective ANNUAL yields; the US
 * Treasury market quotes bond-equivalent yields (SEMIANNUAL compounding) — the same bond has
 * visibly different YTM numbers in the two conventions, so calculators must match the market they
 * show.
 */
export const YIELD_COMPOUNDINGS = ['ANNUAL', 'SEMIANNUAL'] as const
export type YieldCompounding = (typeof YIELD_COMPOUNDINGS)[number]

/** Kotlin `YieldCompounding.periodsPerYear`. */
export function periodsPerYear(compounding: YieldCompounding): number {
  return compounding === 'ANNUAL' ? 1 : 2
}

/** Discount factor for [t] years at yield [y] under [compounding]: (1 + y/m)^(m·t). */
function discount(y: number, t: number, compounding: YieldCompounding): number {
  const m = periodsPerYear(compounding)
  return Math.pow(1 + y / m, m * t)
}

/** Ascending by date; a stable sort, as Kotlin's `sortedBy`. */
function sortedByDate(flows: BondCashFlow[]): BondCashFlow[] {
  return flows.sort((a, b) => (a.date.epochNanoseconds < b.date.epochNanoseconds ? -1 : a.date.epochNanoseconds > b.date.epochNanoseconds ? 1 : 0))
}

function priceDouble(
  y: number,
  flows: readonly BondCashFlow[],
  settlement: Temporal.Instant,
  compounding: YieldCompounding,
): number {
  let sum = 0
  for (const flow of flows) {
    sum += flow.amount.toNumber() / discount(y, BondMath.yearFraction(settlement, flow.date), compounding)
  }
  return sum
}

/** Arguments shared by the schedule-based yield functions. Compounding defaults to ANNUAL. */
interface ScheduleArgs {
  flows: readonly BondCashFlow[]
  settlement: Temporal.Instant
  compounding?: YieldCompounding
}

/**
 * Bond yield/price/duration math over an explicit cash-flow schedule. Day count is ACT/365; yields
 * are fractions (0.08 = 8%) in the chosen [YieldCompounding] convention (effective annual by
 * default).
 *
 * EXCEPTION to the "all money in decimal" rule: discounting and yield solving need `pow` with
 * fractional exponents, which has no closed decimal form. Internals run in `number` and only the
 * API boundary is Decimal — a model yield/duration is an estimate, not an accounting value. Never
 * feed these outputs back into ledger-style money math that expects exact decimals.
 */
export const BondMath = {
  /** ACT/365 year fraction between two instants. */
  yearFraction(from: Temporal.Instant, to: Temporal.Instant): number {
    const nanos = to.epochNanoseconds - from.epochNanoseconds
    const seconds = nanos / 1_000_000_000n
    const nano = nanos % 1_000_000_000n
    return (Number(seconds) + Number(nano) / 1e9) / (86_400.0 * 365)
  },

  /** Accrued coupon income (НКД) per bond: the elapsed part of the current coupon. */
  accruedInterest(couponValue: Decimal, couponPeriodDays: number, daysSinceCouponStart: number): Decimal {
    if (couponPeriodDays <= 0) throw CalculationError.invalidInput('couponPeriodDays must be > 0')
    if (daysSinceCouponStart < 0 || daysSinceCouponStart > couponPeriodDays) {
      throw CalculationError.invalidInput('daysSinceCouponStart must be within the coupon period')
    }
    return over(couponValue.times(daysSinceCouponStart), d(couponPeriodDays))
  },

  /** Full ("dirty") price per bond: quoted percent of face + accrued coupon. */
  dirtyPrice(cleanPricePercent: Decimal, faceValue: Decimal, accruedInterest: Decimal): Decimal {
    return over(faceValue.times(cleanPricePercent), d(100)).plus(accruedInterest)
  },

  /** Coupon income per year divided by the clean price paid (money, not percent). */
  currentYield(annualCoupon: Decimal, cleanPrice: Decimal): Decimal {
    if (cleanPrice.lte(0)) throw CalculationError.invalidInput('cleanPrice must be > 0')
    return over(annualCoupon, cleanPrice)
  },

  /** Flows strictly after [settlement], sorted by date. */
  futureFlows(flows: readonly BondCashFlow[], settlement: Temporal.Instant): BondCashFlow[] {
    return sortedByDate(flows.filter((f) => f.date.epochNanoseconds > settlement.epochNanoseconds))
  },

  /**
   * Schedule truncated at an offer (put) date: coupons up to the offer plus the buyback price as
   * principal on the offer date. Feeding the result to [yieldToMaturity] gives the yield to offer.
   */
  flowsToOffer(flows: readonly BondCashFlow[], offerDate: Temporal.Instant, offerPrice: Decimal): BondCashFlow[] {
    return sortedByDate([
      ...flows.filter((f) => f.kind === 'COUPON' && f.date.epochNanoseconds <= offerDate.epochNanoseconds),
      { date: offerDate, amount: offerPrice, kind: 'PRINCIPAL', isEstimated: false },
    ])
  },

  /**
   * Simple (non-compounding) annual yield: total payout over the dirty price, spread over the
   * years to the last flow.
   */
  simpleYield(dirtyPrice: Decimal, flows: readonly BondCashFlow[], settlement: Temporal.Instant): Decimal {
    if (dirtyPrice.lte(0)) throw CalculationError.invalidInput('dirtyPrice must be > 0')
    const future = BondMath.futureFlows(flows, settlement)
    const last = future.at(-1)
    if (last == null) throw CalculationError.invalidInput('no cash flows after settlement')
    const years = BondMath.yearFraction(settlement, last.date)
    if (years <= 0) throw CalculationError.invalidInput('last flow is not in the future')
    const total = future.reduce((sum, f) => sum.plus(f.amount), ZERO)
    return over(over(total.minus(dirtyPrice), dirtyPrice), toModelDecimal(years))
  },

  /** Model dirty price for a given yield: Σ CF / (1+y/m)^(m·t). */
  price(args: ScheduleArgs & { yieldRate: Decimal }): Decimal {
    const { yieldRate, flows, settlement, compounding = 'ANNUAL' } = args
    if (yieldRate.lte(-1)) throw CalculationError.invalidInput('yield must be > -100%')
    return toModelDecimal(
      priceDouble(yieldRate.toNumber(), BondMath.futureFlows(flows, settlement), settlement, compounding),
    )
  },

  /**
   * Yield to maturity in the chosen compounding convention: the `y` that reprices the schedule to
   * [dirtyPrice]. Solved by bisection (price is strictly decreasing in `y`). Pass [flowsToOffer]
   * to get the yield to offer instead.
   */
  yieldToMaturity(args: ScheduleArgs & { dirtyPrice: Decimal }): Decimal {
    const { dirtyPrice, flows, settlement, compounding = 'ANNUAL' } = args
    if (dirtyPrice.lte(0)) throw CalculationError.invalidInput('dirtyPrice must be > 0')
    const future = BondMath.futureFlows(flows, settlement)
    if (future.length === 0) throw CalculationError.invalidInput('no cash flows after settlement')

    const target = dirtyPrice.toNumber()
    const priceAt = (y: number) => priceDouble(y, future, settlement, compounding)

    let low = -0.95
    let high = 10.0
    if (!(priceAt(low) >= target && priceAt(high) <= target)) {
      throw CalculationError.noSolution('yield outside [-95%, +1000%]')
    }
    for (let i = 0; i < 200; i++) {
      const mid = (low + high) / 2
      if (priceAt(mid) > target) low = mid
      else high = mid
    }
    return toModelDecimal((low + high) / 2)
  },

  /**
   * Macaulay duration in years: PV-weighted average time of the flows, discounted at [yieldRate]
   * (normally the bond's YTM, in the SAME convention).
   */
  macaulayDuration(args: ScheduleArgs & { yieldRate: Decimal }): Decimal {
    const { yieldRate, flows, settlement, compounding = 'ANNUAL' } = args
    const future = BondMath.futureFlows(flows, settlement)
    if (future.length === 0) throw CalculationError.invalidInput('no cash flows after settlement')
    const y = yieldRate.toNumber()
    if (y <= -1) throw CalculationError.invalidInput('yield must be > -100%')

    let priceSum = 0.0
    let weighted = 0.0
    for (const flow of future) {
      const t = BondMath.yearFraction(settlement, flow.date)
      const pv = flow.amount.toNumber() / discount(y, t, compounding)
      priceSum += pv
      weighted += t * pv
    }
    if (priceSum <= 0) throw CalculationError.invalidInput('flows discount to zero')
    return toModelDecimal(weighted / priceSum)
  },

  /**
   * Modified duration: percent price change per 1.00 of yield change,
   * D_mac / (1 + y/m) for the yield's compounding convention.
   */
  modifiedDuration(
    macaulayDuration: Decimal,
    yieldRate: Decimal,
    compounding: YieldCompounding = 'ANNUAL',
  ): Decimal {
    return over(macaulayDuration, ONE.plus(over(yieldRate, d(periodsPerYear(compounding)))))
  },

  /**
   * Convexity (discrete compounding, m periods/year): Σ t·(t + 1/m)·CF/(1+y/m)^(m·t+2) / price —
   * the m=1 case is the familiar Σ t(t+1)·CF/(1+y)^(t+2) / price.
   */
  convexity(args: ScheduleArgs & { yieldRate: Decimal }): Decimal {
    const { yieldRate, flows, settlement, compounding = 'ANNUAL' } = args
    const future = BondMath.futureFlows(flows, settlement)
    if (future.length === 0) throw CalculationError.invalidInput('no cash flows after settlement')
    const y = yieldRate.toNumber()
    if (y <= -1) throw CalculationError.invalidInput('yield must be > -100%')
    const m = periodsPerYear(compounding)

    let priceSum = 0.0
    let weighted = 0.0
    for (const flow of future) {
      const t = BondMath.yearFraction(settlement, flow.date)
      const cf = flow.amount.toNumber()
      priceSum += cf / discount(y, t, compounding)
      weighted += (t * (t + 1 / m) * cf) / Math.pow(1 + y / m, m * t + 2)
    }
    if (priceSum <= 0) throw CalculationError.invalidInput('flows discount to zero')
    return toModelDecimal(weighted / priceSum)
  },

  /**
   * Second-order estimate of the price move for a yield move: ΔP ≈ P·(−D·Δy + C·Δy²/2).
   * Answers "what if rates move by X".
   */
  priceChangeEstimate(args: {
    price: Decimal
    modifiedDuration: Decimal
    convexity: Decimal
    yieldChange: Decimal
  }): Decimal {
    const { price, modifiedDuration, convexity, yieldChange } = args
    return price.times(
      modifiedDuration
        .neg()
        .times(yieldChange)
        .plus(over(convexity.times(yieldChange).times(yieldChange), d(2))),
    )
  },
}
