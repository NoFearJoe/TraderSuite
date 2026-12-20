import type { Temporal } from 'temporal-polyfill'
import { CalculationError, type Decimal, ZERO, d, floorLots, over } from '../decimal'
import type { BondCashFlow } from './BondCashFlow'

/** A bond position inside a ladder: a per-bond schedule times a quantity. */
export interface BondHolding {
  /** Display label used in [LadderPayment.sources] (e.g. the bond's symbol). */
  readonly name: string
  readonly quantity: number
  readonly flows: readonly BondCashFlow[]
}

/** One combined payment date of the ladder. */
export interface LadderPayment {
  readonly date: Temporal.Instant
  /** couponAmount + principalAmount. */
  readonly amount: Decimal
  /** Coupon money paid on this date. */
  readonly couponAmount: Decimal
  /** Principal money (amortizations/redemptions) paid on this date. */
  readonly principalAmount: Decimal
  /** Names of the holdings paying on this date, sorted. */
  readonly sources: string[]
  /** True when any merged flow is an estimate (floater coupons). */
  readonly isEstimated: boolean
}

interface Accumulator {
  date: Temporal.Instant
  coupons: Decimal
  principal: Decimal
  sources: Set<string>
  estimated: boolean
}

/** Kotlin `TreeSet<String>` order: UTF-16 code-unit comparison, not locale collation. */
function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** Bond-ladder planning: merge per-bond schedules into one payment calendar and split a budget across the rungs. */
export const BondLadder = {
  /**
   * Upcoming payments across all holdings, grouped by date, sorted. Flows on or before [from] are
   * dropped.
   *
   * [shiftingToBusinessDays]: exchanges pay weekend-dated coupons on the next business day — pass
   * a zone (e.g. Moscow) to shift such dates forward before filtering and grouping. Weekends
   * only; exchange holidays are out of scope.
   */
  calendar(
    holdings: readonly BondHolding[],
    from: Temporal.Instant,
    shiftingToBusinessDays: string | null = null,
  ): LadderPayment[] {
    const byDate = new Map<bigint, Accumulator>()
    for (const holding of holdings) {
      for (const flow of holding.flows) {
        const payDate =
          shiftingToBusinessDays != null ? BondLadder.nextBusinessDay(flow.date, shiftingToBusinessDays) : flow.date
        if (payDate.epochNanoseconds <= from.epochNanoseconds) continue
        const amount = flow.amount.times(holding.quantity)
        let entry = byDate.get(payDate.epochNanoseconds)
        if (entry == null) {
          entry = { date: payDate, coupons: ZERO, principal: ZERO, sources: new Set(), estimated: false }
          byDate.set(payDate.epochNanoseconds, entry)
        }
        if (flow.kind === 'COUPON') entry.coupons = entry.coupons.plus(amount)
        else entry.principal = entry.principal.plus(amount)
        entry.sources.add(holding.name)
        entry.estimated = entry.estimated || (flow.isEstimated ?? false)
      }
    }
    return [...byDate.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, entry]) => ({
        date: entry.date,
        amount: entry.coupons.plus(entry.principal),
        couponAmount: entry.coupons,
        principalAmount: entry.principal,
        sources: [...entry.sources].sort(compareStrings),
        isEstimated: entry.estimated,
      }))
  },

  /** The date itself when it is a business day, else the next weekday. */
  nextBusinessDay(date: Temporal.Instant, zone: string): Temporal.Instant {
    let result = date.toZonedDateTimeISO(zone)
    while (result.dayOfWeek === 6 || result.dayOfWeek === 7) {
      result = result.add({ days: 1 })
    }
    return result.toInstant()
  },

  /**
   * Splits the budget into equal slices — one per rung — and floors each slice by that rung's
   * unit cost (dirty price + commission per bond).
   */
  evenAllocation(budget: Decimal, unitCosts: readonly Decimal[]): number[] {
    if (budget.lte(0)) throw CalculationError.nonPositiveDeposit()
    if (unitCosts.length === 0) throw CalculationError.invalidInput('unitCosts is empty')
    if (unitCosts.some((c) => c.lte(0))) {
      throw CalculationError.invalidInput('every unit cost must be > 0')
    }
    const slice = over(budget, d(unitCosts.length))
    return unitCosts.map((c) => floorLots(over(slice, c)))
  },
}
