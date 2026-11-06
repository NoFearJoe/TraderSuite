package com.mesterra.tradersuite.core.options

import com.mesterra.tradersuite.core.CalculationError
import com.mesterra.tradersuite.core.TradeDirection
import com.mesterra.tradersuite.core.over
import com.mesterra.tradersuite.core.toDecimal
import java.math.BigDecimal
import java.util.TreeSet

/** A payoff extreme that may be unbounded (e.g. a naked short call's loss). */
sealed interface PayoffBound {
    data class Amount(val value: BigDecimal) : PayoffBound
    data object Unlimited : PayoffBound
}

/** One point of a payoff chart. */
data class PayoffPoint(val underlying: BigDecimal, val profit: BigDecimal)

/**
 * Expiration payoff of a multi-leg option strategy. The payoff is piecewise linear with kinks only
 * at strikes, so everything here is exact decimal math.
 *
 * Price sets are [TreeSet]s: they dedupe by `compareTo`, a HashSet would keep 100 and 100.0 apart.
 */
object OptionPayoff {

    /** Total profit of the strategy if the underlying settles at [underlying]. */
    fun profit(legs: List<OptionLeg>, underlying: BigDecimal): BigDecimal =
        legs.fold(BigDecimal.ZERO) { total, leg ->
            val value = intrinsic(leg.kind, underlying)
            val perContract = when (leg.side) {
                TradeDirection.LONG -> value - leg.premium
                TradeDirection.SHORT -> leg.premium - value
            }
            total + perContract * leg.quantity.toDecimal()
        }

    /** Underlying prices where the strategy crosses zero at expiration, sorted. */
    fun breakevens(legs: List<OptionLeg>): List<BigDecimal> {
        val points = kinkPoints(legs)
        val values = points.map { profit(legs, it) }
        val roots = TreeSet<BigDecimal>()

        for (index in points.indices) {
            if (values[index].signum() == 0) roots.add(points[index])
            if (index + 1 >= points.size) continue
            val y0 = values[index]
            val y1 = values[index + 1]
            if (y0.signum() * y1.signum() < 0) {
                val x0 = points[index]
                val x1 = points[index + 1]
                val fraction = y0.negate() over (y1 - y0)
                roots.add(x0 + (x1 - x0) * fraction)
            }
        }

        // Right tail: linear with slope `rightSlope` beyond the last kink.
        val slope = rightSlope(legs)
        if (slope.signum() != 0) {
            val lastX = points.last()
            val root = lastX - (values.last() over slope)
            if (root > lastX) roots.add(root)
        }
        return roots.toList()
    }

    /** Best possible outcome at expiration (the underlying cannot go below 0). */
    fun maxProfit(legs: List<OptionLeg>): PayoffBound {
        if (rightSlope(legs).signum() > 0) return PayoffBound.Unlimited
        return PayoffBound.Amount(kinkPoints(legs).maxOf { profit(legs, it) })
    }

    /** Worst possible outcome at expiration, as a (usually negative) profit. */
    fun maxLoss(legs: List<OptionLeg>): PayoffBound {
        if (rightSlope(legs).signum() < 0) return PayoffBound.Unlimited
        return PayoffBound.Amount(kinkPoints(legs).minOf { profit(legs, it) })
    }

    /** Evenly spaced chart points over [[from], [to]]. */
    fun profile(legs: List<OptionLeg>, from: BigDecimal, to: BigDecimal, steps: Int): List<PayoffPoint> {
        if (steps < 1) throw CalculationError.InvalidInput("steps must be >= 1")
        if (to <= from) throw CalculationError.InvalidInput("to must be > from")
        val width = (to - from) over steps.toDecimal()
        return (0..steps).map { step ->
            val s = from + width * step.toDecimal()
            PayoffPoint(underlying = s, profit = profit(legs, s))
        }
    }

    /** Expiration value of one contract at underlying price [s] (before premium). */
    private fun intrinsic(kind: OptionLeg.Kind, s: BigDecimal): BigDecimal = when (kind) {
        is OptionLeg.Kind.Option -> when (kind.type) {
            OptionType.CALL -> (s - kind.strike).max(BigDecimal.ZERO)
            OptionType.PUT -> (kind.strike - s).max(BigDecimal.ZERO)
        }
        is OptionLeg.Kind.Underlying -> s - kind.entryPrice
    }

    /**
     * 0 plus every strike, deduplicated and sorted. Underlying legs are linear everywhere and add
     * no kink. Evaluating the payoff at these points (plus the tail slopes) fully determines the
     * piecewise-linear curve on S >= 0.
     */
    private fun kinkPoints(legs: List<OptionLeg>): List<BigDecimal> {
        val points = TreeSet<BigDecimal>()
        points.add(BigDecimal.ZERO)
        for (leg in legs) {
            val kind = leg.kind
            if (kind is OptionLeg.Kind.Option) points.add(kind.strike)
        }
        return points.toList()
    }

    /** d(profit)/dS above the highest strike: calls and underlying legs move 1:1, puts are flat. */
    private fun rightSlope(legs: List<OptionLeg>): BigDecimal {
        var slope = 0
        for (leg in legs) {
            val kind = leg.kind
            val moves = kind is OptionLeg.Kind.Underlying ||
                (kind is OptionLeg.Kind.Option && kind.type == OptionType.CALL)
            if (moves) slope += if (leg.side == TradeDirection.LONG) leg.quantity else -leg.quantity
        }
        return slope.toDecimal()
    }
}
