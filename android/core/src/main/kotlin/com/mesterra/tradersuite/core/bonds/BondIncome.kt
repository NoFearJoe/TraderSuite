package com.mesterra.tradersuite.core.bonds

import java.time.Instant
import java.time.ZoneId

/**
 * The "monthly coupon income" strategy math: which calendar months a bond pays in, and a greedy
 * pick of bonds that covers all twelve.
 */
object BondIncome {

    /**
     * Calendar months (1..12) in which a bond pays coupons, projected one year ahead from its next
     * coupon with the coupon period. Semiannual payers cover 2 months, quarterly 4, monthly all 12.
     */
    fun couponMonths(nextCoupon: Instant, couponPeriodDays: Int, zone: ZoneId): Set<Int> {
        if (couponPeriodDays <= 0) return emptySet()
        val months = mutableSetOf<Int>()
        var cursor = nextCoupon.atZone(zone)
        val horizon = cursor.plusDays(366)
        while (cursor < horizon && months.size < 12) {
            months.add(cursor.monthValue)
            cursor = cursor.plusDays(couponPeriodDays.toLong())
        }
        return months
    }

    /** One pickable bond: its symbol and the months it pays in. */
    data class Candidate(val symbol: String, val months: Set<Int>)

    /**
     * Greedy set cover of the 12 months: repeatedly take the candidate that adds the most
     * still-uncovered months (ties: the earlier candidate, so callers can pre-sort by preference).
     * Stops when every month is covered or no candidate adds anything — full coverage is NOT
     * guaranteed, the caller shows the gaps.
     */
    fun greedyCover(candidates: List<Candidate>): List<Candidate> {
        val uncovered = (1..12).toMutableSet()
        val remaining = candidates.toMutableList()
        val picked = mutableListOf<Candidate>()

        while (uncovered.isNotEmpty() && remaining.isNotEmpty()) {
            var bestIndex = -1
            var bestGain = 0
            remaining.forEachIndexed { index, candidate ->
                val gain = candidate.months.count { it in uncovered }
                if (gain > bestGain) {
                    bestGain = gain
                    bestIndex = index
                }
            }
            if (bestIndex < 0) break
            val best = remaining.removeAt(bestIndex)
            picked.add(best)
            uncovered.removeAll(best.months)
        }
        return picked
    }

    /** The months a set of bonds covers together. */
    fun coverage(candidates: List<Candidate>): Set<Int> = candidates.flatMapTo(mutableSetOf()) { it.months }
}
