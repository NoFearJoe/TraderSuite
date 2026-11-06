package com.mesterra.tradersuite.core.bonds

import com.mesterra.tradersuite.core.CalculationError
import com.mesterra.tradersuite.core.over
import com.mesterra.tradersuite.core.toDecimal
import com.mesterra.tradersuite.core.toModelDecimal
import java.math.BigDecimal
import java.time.Duration
import java.time.Instant
import kotlin.math.pow

/**
 * How a quoted yield compounds. Markets disagree: MOEX quotes effective ANNUAL yields; the US
 * Treasury market quotes bond-equivalent yields (SEMIANNUAL compounding) — the same bond has
 * visibly different YTM numbers in the two conventions, so calculators must match the market they
 * show.
 */
enum class YieldCompounding(internal val periodsPerYear: Int) {
    ANNUAL(1),
    SEMIANNUAL(2),
}

/**
 * Bond yield/price/duration math over an explicit cash-flow schedule. Day count is ACT/365; yields
 * are fractions (0.08 = 8%) in the chosen [YieldCompounding] convention (effective annual by
 * default).
 *
 * EXCEPTION to the "all money in decimal" rule: discounting and yield solving need `pow` with
 * fractional exponents, which has no closed decimal form. Internals run in Double and only the API
 * boundary is BigDecimal — a model yield/duration is an estimate, not an accounting value. Never
 * feed these outputs back into ledger-style money math that expects exact decimals.
 */
object BondMath {

    /** ACT/365 year fraction between two instants. */
    internal fun yearFraction(from: Instant, to: Instant): Double {
        val between = Duration.between(from, to)
        return (between.seconds + between.nano / 1e9) / (86_400.0 * 365)
    }

    /** Discount factor for [t] years at yield [y] under [compounding]: (1 + y/m)^(m·t). */
    private fun discount(y: Double, t: Double, compounding: YieldCompounding): Double {
        val m = compounding.periodsPerYear.toDouble()
        return (1 + y / m).pow(m * t)
    }

    /** Accrued coupon income (НКД) per bond: the elapsed part of the current coupon. */
    fun accruedInterest(couponValue: BigDecimal, couponPeriodDays: Int, daysSinceCouponStart: Int): BigDecimal {
        if (couponPeriodDays <= 0) throw CalculationError.InvalidInput("couponPeriodDays must be > 0")
        if (daysSinceCouponStart !in 0..couponPeriodDays) {
            throw CalculationError.InvalidInput("daysSinceCouponStart must be within the coupon period")
        }
        return (couponValue * daysSinceCouponStart.toDecimal()) over couponPeriodDays.toDecimal()
    }

    /** Full ("dirty") price per bond: quoted percent of face + accrued coupon. */
    fun dirtyPrice(cleanPricePercent: BigDecimal, faceValue: BigDecimal, accruedInterest: BigDecimal): BigDecimal =
        ((faceValue * cleanPricePercent) over 100.toDecimal()) + accruedInterest

    /** Coupon income per year divided by the clean price paid (money, not percent). */
    fun currentYield(annualCoupon: BigDecimal, cleanPrice: BigDecimal): BigDecimal {
        if (cleanPrice <= BigDecimal.ZERO) throw CalculationError.InvalidInput("cleanPrice must be > 0")
        return annualCoupon over cleanPrice
    }

    /** Flows strictly after [settlement], sorted by date. */
    fun futureFlows(flows: List<BondCashFlow>, settlement: Instant): List<BondCashFlow> =
        flows.filter { it.date > settlement }.sortedBy { it.date }

    /**
     * Schedule truncated at an offer (put) date: coupons up to the offer plus the buyback price as
     * principal on the offer date. Feeding the result to [yieldToMaturity] gives the yield to offer.
     */
    fun flowsToOffer(flows: List<BondCashFlow>, offerDate: Instant, offerPrice: BigDecimal): List<BondCashFlow> =
        (flows.filter { it.kind == BondCashFlow.Kind.COUPON && it.date <= offerDate } +
            BondCashFlow(offerDate, offerPrice, BondCashFlow.Kind.PRINCIPAL))
            .sortedBy { it.date }

    /**
     * Simple (non-compounding) annual yield: total payout over the dirty price, spread over the
     * years to the last flow.
     */
    fun simpleYield(dirtyPrice: BigDecimal, flows: List<BondCashFlow>, settlement: Instant): BigDecimal {
        if (dirtyPrice <= BigDecimal.ZERO) throw CalculationError.InvalidInput("dirtyPrice must be > 0")
        val future = futureFlows(flows, settlement)
        val last = future.lastOrNull() ?: throw CalculationError.InvalidInput("no cash flows after settlement")
        val years = yearFraction(settlement, last.date)
        if (years <= 0) throw CalculationError.InvalidInput("last flow is not in the future")
        val total = future.sumOf { it.amount }
        return ((total - dirtyPrice) over dirtyPrice) over years.toModelDecimal()
    }

    /** Model dirty price for a given yield: Σ CF / (1+y/m)^(m·t). */
    fun price(
        yieldRate: BigDecimal,
        flows: List<BondCashFlow>,
        settlement: Instant,
        compounding: YieldCompounding = YieldCompounding.ANNUAL,
    ): BigDecimal {
        if (yieldRate <= (-1).toDecimal()) throw CalculationError.InvalidInput("yield must be > -100%")
        return priceDouble(yieldRate.toDouble(), futureFlows(flows, settlement), settlement, compounding)
            .toModelDecimal()
    }

    /**
     * Yield to maturity in the chosen compounding convention: the `y` that reprices the schedule to
     * [dirtyPrice]. Solved by bisection (price is strictly decreasing in `y`). Pass [flowsToOffer]
     * to get the yield to offer instead.
     */
    fun yieldToMaturity(
        dirtyPrice: BigDecimal,
        flows: List<BondCashFlow>,
        settlement: Instant,
        compounding: YieldCompounding = YieldCompounding.ANNUAL,
    ): BigDecimal {
        if (dirtyPrice <= BigDecimal.ZERO) throw CalculationError.InvalidInput("dirtyPrice must be > 0")
        val future = futureFlows(flows, settlement)
        if (future.isEmpty()) throw CalculationError.InvalidInput("no cash flows after settlement")

        val target = dirtyPrice.toDouble()
        fun priceAt(y: Double) = priceDouble(y, future, settlement, compounding)

        var low = -0.95
        var high = 10.0
        if (!(priceAt(low) >= target && priceAt(high) <= target)) {
            throw CalculationError.NoSolution("yield outside [-95%, +1000%]")
        }
        repeat(200) {
            val mid = (low + high) / 2
            if (priceAt(mid) > target) low = mid else high = mid
        }
        return ((low + high) / 2).toModelDecimal()
    }

    /**
     * Macaulay duration in years: PV-weighted average time of the flows, discounted at [yieldRate]
     * (normally the bond's YTM, in the SAME convention).
     */
    fun macaulayDuration(
        yieldRate: BigDecimal,
        flows: List<BondCashFlow>,
        settlement: Instant,
        compounding: YieldCompounding = YieldCompounding.ANNUAL,
    ): BigDecimal {
        val future = futureFlows(flows, settlement)
        if (future.isEmpty()) throw CalculationError.InvalidInput("no cash flows after settlement")
        val y = yieldRate.toDouble()
        if (y <= -1) throw CalculationError.InvalidInput("yield must be > -100%")

        var priceSum = 0.0
        var weighted = 0.0
        for (flow in future) {
            val t = yearFraction(settlement, flow.date)
            val pv = flow.amount.toDouble() / discount(y, t, compounding)
            priceSum += pv
            weighted += t * pv
        }
        if (priceSum <= 0) throw CalculationError.InvalidInput("flows discount to zero")
        return (weighted / priceSum).toModelDecimal()
    }

    /**
     * Modified duration: percent price change per 1.00 of yield change,
     * D_mac / (1 + y/m) for the yield's compounding convention.
     */
    fun modifiedDuration(
        macaulayDuration: BigDecimal,
        yieldRate: BigDecimal,
        compounding: YieldCompounding = YieldCompounding.ANNUAL,
    ): BigDecimal =
        macaulayDuration over (BigDecimal.ONE + (yieldRate over compounding.periodsPerYear.toDecimal()))

    /**
     * Convexity (discrete compounding, m periods/year): Σ t·(t + 1/m)·CF/(1+y/m)^(m·t+2) / price —
     * the m=1 case is the familiar Σ t(t+1)·CF/(1+y)^(t+2) / price.
     */
    fun convexity(
        yieldRate: BigDecimal,
        flows: List<BondCashFlow>,
        settlement: Instant,
        compounding: YieldCompounding = YieldCompounding.ANNUAL,
    ): BigDecimal {
        val future = futureFlows(flows, settlement)
        if (future.isEmpty()) throw CalculationError.InvalidInput("no cash flows after settlement")
        val y = yieldRate.toDouble()
        if (y <= -1) throw CalculationError.InvalidInput("yield must be > -100%")
        val m = compounding.periodsPerYear.toDouble()

        var priceSum = 0.0
        var weighted = 0.0
        for (flow in future) {
            val t = yearFraction(settlement, flow.date)
            val cf = flow.amount.toDouble()
            priceSum += cf / discount(y, t, compounding)
            weighted += t * (t + 1 / m) * cf / (1 + y / m).pow(m * t + 2)
        }
        if (priceSum <= 0) throw CalculationError.InvalidInput("flows discount to zero")
        return (weighted / priceSum).toModelDecimal()
    }

    /**
     * Second-order estimate of the price move for a yield move: ΔP ≈ P·(−D·Δy + C·Δy²/2).
     * Answers "what if rates move by X".
     */
    fun priceChangeEstimate(
        price: BigDecimal,
        modifiedDuration: BigDecimal,
        convexity: BigDecimal,
        yieldChange: BigDecimal,
    ): BigDecimal =
        price * (modifiedDuration.negate() * yieldChange + ((convexity * yieldChange * yieldChange) over 2.toDecimal()))

    private fun priceDouble(
        y: Double,
        flows: List<BondCashFlow>,
        settlement: Instant,
        compounding: YieldCompounding,
    ): Double = flows.sumOf { flow ->
        flow.amount.toDouble() / discount(y, yearFraction(settlement, flow.date), compounding)
    }
}
