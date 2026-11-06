package com.mesterra.tradersuite.core.bonds

import com.mesterra.tradersuite.core.CalculationError
import com.mesterra.tradersuite.core.DecimalMath
import com.mesterra.tradersuite.core.over
import com.mesterra.tradersuite.core.toDecimal
import java.math.BigDecimal
import java.time.DayOfWeek
import java.time.Instant
import java.time.ZoneId
import java.util.TreeSet

/** A bond position inside a ladder: a per-bond schedule times a quantity. */
data class BondHolding(
    /** Display label used in [LadderPayment.sources] (e.g. the bond's symbol). */
    val name: String,
    val quantity: Int,
    val flows: List<BondCashFlow>,
)

/** One combined payment date of the ladder. */
data class LadderPayment(
    val date: Instant,
    /** couponAmount + principalAmount. */
    val amount: BigDecimal,
    /** Coupon money paid on this date. */
    val couponAmount: BigDecimal,
    /** Principal money (amortizations/redemptions) paid on this date. */
    val principalAmount: BigDecimal,
    /** Names of the holdings paying on this date, sorted. */
    val sources: List<String>,
    /** True when any merged flow is an estimate (floater coupons). */
    val isEstimated: Boolean,
)

/** Bond-ladder planning: merge per-bond schedules into one payment calendar and split a budget across the rungs. */
object BondLadder {

    private class Accumulator {
        var coupons: BigDecimal = BigDecimal.ZERO
        var principal: BigDecimal = BigDecimal.ZERO
        val sources = TreeSet<String>()
        var estimated = false
    }

    /**
     * Upcoming payments across all holdings, grouped by date, sorted. Flows on or before [from] are
     * dropped.
     *
     * [shiftingToBusinessDays]: exchanges pay weekend-dated coupons on the next business day — pass
     * a zone (e.g. Moscow) to shift such dates forward before filtering and grouping. Weekends
     * only; exchange holidays are out of scope.
     */
    fun calendar(
        holdings: List<BondHolding>,
        from: Instant,
        shiftingToBusinessDays: ZoneId? = null,
    ): List<LadderPayment> {
        val byDate = HashMap<Instant, Accumulator>()
        for (holding in holdings) {
            for (flow in holding.flows) {
                val payDate = shiftingToBusinessDays?.let { nextBusinessDay(flow.date, it) } ?: flow.date
                if (payDate <= from) continue
                val amount = flow.amount * holding.quantity.toDecimal()
                val entry = byDate.getOrPut(payDate) { Accumulator() }
                when (flow.kind) {
                    BondCashFlow.Kind.COUPON -> entry.coupons += amount
                    BondCashFlow.Kind.PRINCIPAL -> entry.principal += amount
                }
                entry.sources.add(holding.name)
                entry.estimated = entry.estimated || flow.isEstimated
            }
        }
        return byDate
            .map { (date, entry) ->
                LadderPayment(
                    date = date,
                    amount = entry.coupons + entry.principal,
                    couponAmount = entry.coupons,
                    principalAmount = entry.principal,
                    sources = entry.sources.toList(),
                    isEstimated = entry.estimated,
                )
            }
            .sortedBy { it.date }
    }

    /** The date itself when it is a business day, else the next weekday. */
    fun nextBusinessDay(date: Instant, zone: ZoneId): Instant {
        var result = date.atZone(zone)
        while (result.dayOfWeek == DayOfWeek.SATURDAY || result.dayOfWeek == DayOfWeek.SUNDAY) {
            result = result.plusDays(1)
        }
        return result.toInstant()
    }

    /**
     * Splits the budget into equal slices — one per rung — and floors each slice by that rung's
     * unit cost (dirty price + commission per bond).
     */
    fun evenAllocation(budget: BigDecimal, unitCosts: List<BigDecimal>): List<Int> {
        if (budget <= BigDecimal.ZERO) throw CalculationError.NonPositiveDeposit()
        if (unitCosts.isEmpty()) throw CalculationError.InvalidInput("unitCosts is empty")
        if (unitCosts.any { it <= BigDecimal.ZERO }) {
            throw CalculationError.InvalidInput("every unit cost must be > 0")
        }
        val slice = budget over unitCosts.size.toDecimal()
        return unitCosts.map { DecimalMath.floorLots(slice over it) }
    }
}
