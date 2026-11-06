package com.mesterra.tradersuite.core.bonds

import com.mesterra.tradersuite.core.CalculationError
import com.mesterra.tradersuite.core.assertApprox
import com.mesterra.tradersuite.core.assertDec
import com.mesterra.tradersuite.core.bonds.BondCashFlow.Kind.COUPON
import com.mesterra.tradersuite.core.bonds.BondCashFlow.Kind.PRINCIPAL
import com.mesterra.tradersuite.core.d
import java.time.Duration
import java.time.LocalDate
import java.time.ZoneId
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class BondPlanningTest {

    // Tax & deposit comparison

    @Test
    fun `Net holding result taxes coupons and the principal gain`() {
        val flows = listOf(BondCashFlow(days(365), 50.d, COUPON), BondCashFlow(days(365), 1000.d, PRINCIPAL))
        val result = BondTax.holdingResult(950.d, flows = flows, settlement = settlement, taxRate = d("0.13"))
        // Gross = 1050 - 950 = 100; taxable = 50 coupon + 50 gain; tax = 13.
        assertDec(100, result.grossIncome)
        assertDec(13, result.tax)
        assertDec(87, result.netIncome)
        assertApprox(d("0.0915789"), result.netAnnualYield, "0.000001")
    }

    @Test
    fun `A negative principal gain is not taxed`() {
        val flows = listOf(BondCashFlow(days(365), 50.d, COUPON), BondCashFlow(days(365), 1000.d, PRINCIPAL))
        val result = BondTax.holdingResult(1050.d, flows = flows, settlement = settlement, taxRate = d("0.13"))
        // Only the coupon is taxed: 50 * 13% = 6.5.
        assertDec(d("6.5"), result.tax)
        assertDec(d("-6.5"), result.netIncome)
    }

    @Test
    fun `Purchase commission increases the cost basis`() {
        val flows = listOf(BondCashFlow(days(365), 1000.d, PRINCIPAL))
        val result = BondTax.holdingResult(
            950.d, purchaseCommission = 50.d, flows = flows, settlement = settlement, taxRate = d("0.13"),
        )
        assertDec(0, result.grossIncome)
        assertDec(0, result.tax)
    }

    @Test
    fun `Advantage over a deposit is a plain spread`() {
        val spread = BondTax.advantageOverDeposit(d("0.0915789"), d("0.08"))
        assertApprox(d("0.0115789"), spread, "0.0000001")
    }

    // Sizing

    @Test
    fun `Budget sizing floors by dirty price plus percent commission`() {
        val result = BondSizing.calculate(100_000.d, d("1017.7"), d("0.003"))
        // Cost per bond = 1017.7 * 1.003 = 1020.7531 -> 97 bonds.
        assertDec(d("1020.7531"), result.costPerBond)
        assertEquals(97, result.quantity)
        assertDec(d("99013.0507"), result.totalCost)
        assertDec(d("986.9493"), result.remainingBudget)
    }

    @Test
    fun `Sizing validates inputs`() {
        assertFailsWith<CalculationError.NonPositiveDeposit> { BondSizing.calculate(0.d, 1000.d) }
        assertFailsWith<CalculationError> { BondSizing.calculate(1000.d, 0.d) }
    }

    // Ladder

    @Test
    fun `Ladder calendar merges holdings by payment date`() {
        val bondA = BondHolding(
            "A", 10,
            listOf(BondCashFlow(days(30), 30.d, COUPON), BondCashFlow(days(400), 1000.d, PRINCIPAL)),
        )
        val bondB = BondHolding("B", 5, listOf(BondCashFlow(days(30), 40.d, COUPON)))
        val calendar = BondLadder.calendar(listOf(bondA, bondB), settlement)
        assertEquals(2, calendar.size)
        assertEquals(days(30), calendar[0].date)
        assertDec(500, calendar[0].amount) // 10*30 + 5*40
        assertEquals(listOf("A", "B"), calendar[0].sources)
        assertDec(10_000, calendar[1].amount)
        assertEquals(listOf("A"), calendar[1].sources)
    }

    @Test
    fun `Weekend payouts shift to the next business day and merge there`() {
        val moscow = ZoneId.of("Europe/Moscow")
        fun mskDay(y: Int, m: Int, day: Int) = LocalDate.of(y, m, day).atStartOfDay(moscow).toInstant()
        // 2026-07-05 is a Sunday, 2026-07-06 the following Monday.
        val sundayBond = BondHolding("Воскресная", 10, listOf(BondCashFlow(mskDay(2026, 7, 5), 10.d, COUPON)))
        val mondayBond = BondHolding("Понедельничная", 1, listOf(BondCashFlow(mskDay(2026, 7, 6), 50.d, COUPON)))

        // "Now" is Sunday midday: the Sunday-dated coupon actually pays on Monday, so it must stay
        // in the calendar, merged with Monday's.
        val now = mskDay(2026, 7, 5).plus(Duration.ofHours(12))
        val payments = BondLadder.calendar(listOf(sundayBond, mondayBond), now, shiftingToBusinessDays = moscow)
        assertEquals(1, payments.size)
        assertEquals(mskDay(2026, 7, 6), payments[0].date)
        assertDec(150, payments[0].amount)
        assertEquals(listOf("Воскресная", "Понедельничная"), payments[0].sources)

        // Without the shift the Sunday coupon would be silently dropped.
        val unshifted = BondLadder.calendar(listOf(sundayBond, mondayBond), now)
        assertEquals(1, unshifted.size)
        assertDec(50, unshifted[0].amount)
    }

    @Test
    fun `Payments split coupon and principal money, and carry the estimate flag`() {
        val amortizing = BondHolding(
            "Амортизируемая", 100,
            listOf(
                BondCashFlow(days(370), d("13.71"), COUPON, isEstimated = true),
                BondCashFlow(days(370), 100.d, PRINCIPAL),
            ),
        )
        val payments = BondLadder.calendar(listOf(amortizing), settlement)
        assertEquals(1, payments.size)
        assertDec(1371, payments[0].couponAmount)
        assertDec(10_000, payments[0].principalAmount)
        assertDec(11_371, payments[0].amount)
        assertTrue(payments[0].isEstimated)
    }

    @Test
    fun `Ladder calendar drops payments on or before the start date`() {
        val bond = BondHolding(
            "A", 1,
            listOf(BondCashFlow(settlement, 30.d, COUPON), BondCashFlow(days(-5), 30.d, COUPON)),
        )
        assertTrue(BondLadder.calendar(listOf(bond), settlement).isEmpty())
    }

    @Test
    fun `Even allocation splits the budget per rung`() {
        // Each rung gets 100,000.
        assertEquals(listOf(100, 66, 50), BondLadder.evenAllocation(300_000.d, listOf(1000.d, 1500.d, 2000.d)))
    }

    @Test
    fun `Even allocation validates costs`() {
        assertFailsWith<CalculationError> { BondLadder.evenAllocation(1000.d, emptyList()) }
        assertFailsWith<CalculationError> { BondLadder.evenAllocation(1000.d, listOf(100.d, 0.d)) }
    }

    // Reinvestment into the same bond

    @Test
    fun `Coupons buy more bonds, later payouts scale with the grown position`() {
        // 10 bonds at 1000: the 100-per-bond coupon at 6 months buys 1 more bond; at maturity 11
        // bonds pay coupon + principal.
        val flows = listOf(
            BondCashFlow(days(182), 100.d, COUPON),
            BondCashFlow(days(365), 100.d, COUPON),
            BondCashFlow(days(365), 1000.d, PRINCIPAL),
        )
        val result = BondReinvestment.simulate(10, 1000.d, flows, settlement)
        assertDec(10_000, result.initialInvestment)
        assertEquals(11, result.finalQuantity)
        assertEquals(1, result.purchasedQuantity)
        assertDec(12_100, result.finalCapital) // 11 × (100 + 1000)
        assertDec(12_000, result.finalCapitalWithoutReinvestment)
        // 10,000 -> 12,100 over exactly one year.
        assertApprox(d("0.21"), result.effectiveAnnualYield, "0.000001")
    }

    @Test
    fun `A coupon smaller than the price just piles up as cash`() {
        val flows = listOf(
            BondCashFlow(days(182), 50.d, COUPON),
            BondCashFlow(days(365), 50.d, COUPON),
            BondCashFlow(days(365), 1000.d, PRINCIPAL),
        )
        val result = BondReinvestment.simulate(1, 950.d, flows, settlement)
        assertEquals(1, result.finalQuantity)
        assertDec(1100, result.finalCapital)
        assertDec(result.finalCapitalWithoutReinvestment, result.finalCapital)
    }

    @Test
    fun `Reinvestment simulation validates its inputs`() {
        val flows = listOf(BondCashFlow(days(365), 1000.d, PRINCIPAL))
        assertFailsWith<CalculationError> { BondReinvestment.simulate(0, 1000.d, flows, settlement) }
        assertFailsWith<CalculationError> { BondReinvestment.simulate(1, 0.d, flows, settlement) }
        assertFailsWith<CalculationError> { BondReinvestment.simulate(1, 1000.d, emptyList(), settlement) }
    }

    // Compound interest

    @Test
    fun `Compound future value is exact decimal`() {
        assertDec(161_051, Reinvestment.futureValue(100_000.d, ratePerPeriod = d("0.1"), periods = 5))
    }

    @Test
    fun `Annual-rate convenience compounds per period`() {
        // (1 + 0.08)^2 = 1.1664.
        val value = Reinvestment.futureValue(100_000.d, annualRate = d("0.16"), compoundingsPerYear = 2, years = 1)
        assertDec(116_640, value)
    }

    @Test
    fun `Zero periods returns the principal unchanged`() {
        assertDec(500, Reinvestment.futureValue(500.d, ratePerPeriod = d("0.1"), periods = 0))
    }
}
