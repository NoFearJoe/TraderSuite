import { Temporal } from 'temporal-polyfill'

/** Kotlin `BondIncome.Candidate`: one pickable bond, its symbol and the months it pays in. */
export interface BondIncomeCandidate {
  readonly symbol: string
  readonly months: ReadonlySet<number>
}

/**
 * The "monthly coupon income" strategy math: which calendar months a bond pays in, and a greedy
 * pick of bonds that covers all twelve.
 */
export const BondIncome = {
  /**
   * Calendar months (1..12) in which a bond pays coupons, projected one year ahead from its next
   * coupon with the coupon period. Semiannual payers cover 2 months, quarterly 4, monthly all 12.
   */
  couponMonths(nextCoupon: Temporal.Instant, couponPeriodDays: number, zone: string): Set<number> {
    const months = new Set<number>()
    if (couponPeriodDays <= 0) return months
    let cursor = nextCoupon.toZonedDateTimeISO(zone)
    const horizon = cursor.add({ days: 366 })
    while (Temporal.ZonedDateTime.compare(cursor, horizon) < 0 && months.size < 12) {
      months.add(cursor.month)
      cursor = cursor.add({ days: couponPeriodDays })
    }
    return months
  },

  /**
   * Greedy set cover of the 12 months: repeatedly take the candidate that adds the most
   * still-uncovered months (ties: the earlier candidate, so callers can pre-sort by preference).
   * Stops when every month is covered or no candidate adds anything — full coverage is NOT
   * guaranteed, the caller shows the gaps.
   */
  greedyCover(candidates: readonly BondIncomeCandidate[]): BondIncomeCandidate[] {
    const uncovered = new Set(Array.from({ length: 12 }, (_, i) => i + 1))
    const remaining = [...candidates]
    const picked: BondIncomeCandidate[] = []

    while (uncovered.size > 0 && remaining.length > 0) {
      let bestIndex = -1
      let bestGain = 0
      remaining.forEach((candidate, index) => {
        let gain = 0
        for (const month of candidate.months) if (uncovered.has(month)) gain++
        if (gain > bestGain) {
          bestGain = gain
          bestIndex = index
        }
      })
      if (bestIndex < 0) break
      const [best] = remaining.splice(bestIndex, 1)
      picked.push(best)
      for (const month of best.months) uncovered.delete(month)
    }
    return picked
  },

  /** The months a set of bonds covers together. */
  coverage(candidates: readonly BondIncomeCandidate[]): Set<number> {
    const months = new Set<number>()
    for (const candidate of candidates) for (const month of candidate.months) months.add(month)
    return months
  },
}
