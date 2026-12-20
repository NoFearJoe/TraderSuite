import { Temporal } from 'temporal-polyfill'
import { CalculationError, type Decimal, ONE, ZERO, d, over, toModelDecimal } from '../decimal'
import type { LadderPayment } from './BondLadder'

/** One month of coupon income against the goal. */
export interface IncomeGoalMonth {
  readonly month: Temporal.PlainYearMonth
  /** Coupons after tax (principal coming back is capital, not income). */
  readonly income: Decimal
  readonly isEstimated: boolean
  readonly meetsGoal: boolean
}

export interface IncomeGoalResult {
  readonly target: Decimal
  /** The next 12 months, the current one first. */
  readonly months: readonly IncomeGoalMonth[]
  /** Their income over 12. */
  readonly averageMonthly: Decimal
  /** averageMonthly / target, 0..∞. */
  readonly progress: number
  /** target − averageMonthly when short, else 0. */
  readonly shortfall: Decimal
  /**
   * Money to add at the portfolio's current yield (after tax) to close the shortfall; null when the
   * yield is unknown or zero, 0 when the goal is met.
   */
  readonly extraCapital: Decimal | null
  readonly monthsBelowGoal: number
}

/**
 * "I want N a month from coupons" (web): the coming year's coupons month by month after tax, the
 * average against the goal, and how much more money at the current yield would close the gap.
 */
export const IncomeGoal = {
  calculate(args: {
    payments: readonly LadderPayment[]
    target: Decimal
    /** The tax rate on coupons (0 when exempt). */
    couponTaxRate: Decimal
    /** The portfolio's current yield before tax as a fraction (coupons a year over the clean price). */
    currentYield: number | null
    now: Temporal.Instant
    zone: string
  }): IncomeGoalResult {
    const { payments, target, couponTaxRate, currentYield, now, zone } = args
    if (target.lte(0)) throw CalculationError.invalidInput('target must be > 0')
    const keep = ONE.minus(couponTaxRate)
    const first = Temporal.PlainYearMonth.from(now.toZonedDateTimeISO(zone))
    const months = Array.from({ length: 12 }, (_, i) => first.add({ months: i }))
    const income = new Map(months.map((m) => [m.toString(), { amount: ZERO, estimated: false }]))
    for (const payment of payments) {
      const key = Temporal.PlainYearMonth.from(payment.date.toZonedDateTimeISO(zone)).toString()
      const entry = income.get(key)
      if (!entry || payment.couponAmount.lte(0)) continue
      entry.amount = entry.amount.plus(payment.couponAmount.times(keep))
      entry.estimated ||= payment.isEstimated
    }
    const rows = months.map((month) => {
      const entry = income.get(month.toString()) ?? { amount: ZERO, estimated: false }
      return { month, income: entry.amount, isEstimated: entry.estimated, meetsGoal: entry.amount.gte(target) }
    })
    const averageMonthly = over(rows.reduce((total, r) => total.plus(r.income), ZERO), d(12))
    const shortfall = averageMonthly.gte(target) ? ZERO : target.minus(averageMonthly)
    const netYield = currentYield != null && currentYield > 0 ? toModelDecimal(currentYield).times(keep) : null
    return {
      target,
      months: rows,
      averageMonthly,
      progress: averageMonthly.toNumber() / target.toNumber(),
      shortfall,
      extraCapital: shortfall.isZero() ? ZERO : netYield == null || netYield.lte(0) ? null : over(shortfall.times(12), netYield),
      monthsBelowGoal: rows.filter((r) => !r.meetsGoal).length,
    }
  },
}
