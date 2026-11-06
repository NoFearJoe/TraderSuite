package com.mesterra.tradersuite.core.bonds

import com.mesterra.tradersuite.core.CalculationError
import com.mesterra.tradersuite.core.assertApprox
import com.mesterra.tradersuite.core.assertDec
import com.mesterra.tradersuite.core.bonds.BondCashFlow.Kind.COUPON
import com.mesterra.tradersuite.core.bonds.BondCashFlow.Kind.PRINCIPAL
import com.mesterra.tradersuite.core.d
import com.mesterra.tradersuite.core.over
import java.math.BigDecimal
import java.time.Duration
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class BondMathTest {

    // Accrued / prices / current yield

    @Test
    fun `Accrued coupon (NKD) is the elapsed fraction of the coupon`() {
        assertDec(d("17.7"), BondMath.accruedInterest(d("35.4"), 182, 91))
    }

    @Test
    fun `Accrued coupon rejects a day count outside the period`() {
        assertFailsWith<CalculationError> { BondMath.accruedInterest(30.d, 182, 200) }
        assertFailsWith<CalculationError> { BondMath.accruedInterest(30.d, 0, 0) }
    }

    @Test
    fun `Dirty price = percent of face + accrued`() {
        assertDec(d("1002.7"), BondMath.dirtyPrice(d("98.5"), 1000.d, d("17.7")))
    }

    @Test
    fun `Current yield`() {
        assertApprox(d("0.0718781"), BondMath.currentYield(d("70.8"), 985.d), "0.0000001")
    }

    // YTM

    @Test
    fun `Zero-coupon YTM over exactly one year`() {
        val flows = listOf(BondCashFlow(days(365), 1000.d, PRINCIPAL))
        // 1000 / 950 - 1 = 5.2631...%
        assertApprox(d("0.0526316"), BondMath.yieldToMaturity(950.d, flows, settlement), "0.000001")
    }

    @Test
    fun `Coupon bond priced at par yields its coupon rate`() {
        // 80 in a year, 1080 in two: at y = 8% the PV is exactly 1000.
        val flows = listOf(
            BondCashFlow(days(365), 80.d, COUPON),
            BondCashFlow(days(730), 1000.d, PRINCIPAL),
            BondCashFlow(days(730), 80.d, COUPON),
        )
        assertApprox(d("0.08"), BondMath.yieldToMaturity(1000.d, flows, settlement), "0.000001")
    }

    @Test
    fun `price() is the inverse of yieldToMaturity()`() {
        val flows = listOf(BondCashFlow(days(365), 80.d, COUPON), BondCashFlow(days(730), 1080.d, COUPON))
        assertApprox(1000, BondMath.price(d("0.08"), flows, settlement), "0.001")
    }

    @Test
    fun `Past flows are ignored`() {
        val flows = listOf(BondCashFlow(days(-10), 500.d, COUPON), BondCashFlow(days(365), 1000.d, PRINCIPAL))
        assertApprox(d("0.0526316"), BondMath.yieldToMaturity(950.d, flows, settlement), "0.000001")
    }

    @Test
    fun `Unreachable price throws noSolution`() {
        val flows = listOf(BondCashFlow(days(365), 1000.d, PRINCIPAL))
        assertFailsWith<CalculationError> { BondMath.yieldToMaturity(1_000_000.d, flows, settlement) }
    }

    @Test
    fun `Empty schedule throws`() {
        assertFailsWith<CalculationError> { BondMath.yieldToMaturity(950.d, emptyList(), settlement) }
    }

    // Simple yield / offer

    @Test
    fun `Simple yield spreads the total payout over the holding years`() {
        val flows = listOf(BondCashFlow(days(365), 50.d, COUPON), BondCashFlow(days(365), 1000.d, PRINCIPAL))
        // (1050 - 950) / 950 / 1 year.
        assertApprox(d("0.1052632"), BondMath.simpleYield(950.d, flows, settlement), "0.000001")
    }

    @Test
    fun `flowsToOffer keeps coupons up to the offer and swaps the principal`() {
        val flows = listOf(
            BondCashFlow(days(182), 40.d, COUPON),
            BondCashFlow(days(365), 40.d, COUPON),
            BondCashFlow(days(547), 40.d, COUPON),
            BondCashFlow(days(547), 1000.d, PRINCIPAL),
        )
        val toOffer = BondMath.flowsToOffer(flows, days(365), 990.d)
        assertEquals(3, toOffer.size)
        assertEquals(BondCashFlow(days(365), 990.d, PRINCIPAL), toOffer.last())
        // And the truncated schedule is a valid YTM input (yield to offer).
        assertTrue(BondMath.yieldToMaturity(1000.d, toOffer, settlement) > BigDecimal.ZERO)
    }

    // Duration / convexity

    @Test
    fun `Macaulay and modified duration of a two-flow bond`() {
        val flows = listOf(BondCashFlow(days(365), 80.d, COUPON), BondCashFlow(days(730), 1080.d, COUPON))
        val macaulay = BondMath.macaulayDuration(d("0.08"), flows, settlement)
        // (1 * 74.074 + 2 * 925.926) / 1000 = 1.925926.
        assertApprox(d("1.925926"), macaulay, "0.0001")
        assertApprox(d("1.783264"), BondMath.modifiedDuration(macaulay, d("0.08")), "0.0001")
    }

    @Test
    fun `Zero-coupon duration equals its maturity`() {
        val flows = listOf(BondCashFlow(days(730), 1000.d, PRINCIPAL))
        assertApprox(2, BondMath.macaulayDuration(d("0.1"), flows, settlement), "0.0000001")
    }

    @Test
    fun `Zero-coupon convexity at zero yield is t(t+1)`() {
        val flows = listOf(BondCashFlow(days(730), 1000.d, PRINCIPAL))
        assertApprox(6, BondMath.convexity(0.d, flows, settlement), "0.000000001")
    }

    @Test
    fun `Price change estimate - duration pulls down, convexity cushions`() {
        // 1000 * (-5 * 0.01 + 30 * 0.0001 / 2) = -48.5.
        assertDec(d("-48.5"), BondMath.priceChangeEstimate(1000.d, 5.d, 30.d, d("0.01")))
    }

    // Semiannual (US Treasury) convention

    /**
     * A 2-year 4% semiannual bond at par: coupons of 2 every half year plus the principal.
     * Half-year offsets are exactly 182.5 days so ACT/365 fractions come out at 0.5/1.0/1.5/2.0.
     */
    private val semiannualParFlows: List<BondCashFlow> = run {
        val half = Duration.ofHours(182 * 24 + 12)
        (1..4).map { BondCashFlow(settlement.plus(half.multipliedBy(it.toLong())), 2.d, COUPON) } +
            BondCashFlow(settlement.plus(half.multipliedBy(4)), 100.d, PRINCIPAL)
    }

    @Test
    fun `A par bond yields exactly its coupon rate in the semiannual convention`() {
        val ytm = BondMath.yieldToMaturity(100.d, semiannualParFlows, settlement, YieldCompounding.SEMIANNUAL)
        assertApprox(d("0.04"), ytm, "0.000001")

        // The same bond in the effective-annual convention: (1.02)² − 1.
        val annual = BondMath.yieldToMaturity(100.d, semiannualParFlows, settlement)
        assertApprox(d("0.0404"), annual, "0.000001")
    }

    @Test
    fun `Semiannual price round-trips the semiannual yield`() {
        val price = BondMath.price(d("0.04"), semiannualParFlows, settlement, YieldCompounding.SEMIANNUAL)
        assertApprox(100, price, "0.000001")
    }

    @Test
    fun `Modified duration divides by (1 + y over m) for the convention`() {
        val annual = BondMath.modifiedDuration(2.d, d("0.04"))
        val semiannual = BondMath.modifiedDuration(2.d, d("0.04"), YieldCompounding.SEMIANNUAL)
        assertApprox(2.d over d("1.04"), annual, "0.000000001")
        assertApprox(2.d over d("1.02"), semiannual, "0.000000001")
        assertTrue(semiannual < 2.d && semiannual > annual)
    }
}
