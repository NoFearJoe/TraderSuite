package com.mesterra.tradersuite.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

private val siSpec = ContractSpec("Si-3.25", minStep = 1.d, stepPrice = 1.d, initialMargin = 15_000.d)
private val noFees = CommissionModel(0.d, 0.d)

class AveragingTest {

    @Test
    fun `Adds lots within the per-position budget`() {
        val r = Averaging.calculate(
            1_000_000.d, d("0.02"), TradeDirection.LONG,
            existing = listOf(ExistingPosition(90_000.d, 10)),
            newEntry = 89_000.d,
            newStop = 88_500.d,
            spec = siSpec,
            commission = noFees,
        )
        // 2 legs => budget = 1,000,000 * 0.02 * 2 = 40,000.
        // Existing loss at 88,500 = 1500 * 10 = 15,000 -> remaining 25,000.
        // riskPerNewLot = 500 -> 50 lots (margin allows 56, so risk binds).
        assertDec(40_000, r.riskBudget)
        assertDec(15_000, r.existingRisk)
        assertEquals(50, r.newLots)
        assertEquals(60, r.totalLots)
        assertFalse(r.limitedByMargin)
        assertTrue(r.canAdd)
        // Total risk at the common stop equals the full budget.
        assertDec(40_000, r.totalRiskAtStop)
        // Weighted average = (90000*10 + 89000*50) / 60.
        assertDec(d("5350000") over 60.d, r.newAveragePrice)
    }

    @Test
    fun `A leg in profit at the stop frees budget (averaging up)`() {
        val r = Averaging.calculate(
            1_000_000.d, d("0.02"), TradeDirection.LONG,
            existing = listOf(ExistingPosition(88_000.d, 10)),
            newEntry = 89_000.d,
            newStop = 88_500.d, // existing leg is +500 ticks here
            spec = siSpec,
            commission = noFees,
        )
        // Existing "risk" is negative (-5,000): it's in profit at the stop.
        assertDec(-5_000, r.existingRisk)
        // remaining = 40,000 + 5,000 = 45,000 -> riskPerNewLot 500 -> 90 lots by risk,
        // but free margin allows floor((1,000,000 - 150,000)/15,000) = 56.
        assertEquals(56, r.newLots)
        assertTrue(r.limitedByMargin)
    }

    @Test
    fun `Budget already exhausted - cannot add`() {
        val r = Averaging.calculate(
            1_000_000.d, d("0.02"), TradeDirection.LONG,
            existing = listOf(ExistingPosition(90_000.d, 100)),
            newEntry = 89_000.d,
            newStop = 88_500.d,
            spec = siSpec,
            commission = noFees,
        )
        // Existing loss = 1500 * 100 = 150,000 > budget 40,000.
        assertFalse(r.canAdd)
        assertEquals(0, r.newLots)
        assertDec(90_000, r.newAveragePrice)
    }

    @Test
    fun `Breakeven shifts by commission`() {
        val r = Averaging.calculate(
            1_000_000.d, d("0.02"), TradeDirection.LONG,
            existing = listOf(ExistingPosition(90_000.d, 10)),
            newEntry = 90_000.d,
            newStop = 89_000.d,
            spec = siSpec,
            commission = CommissionModel(d("2.5"), d("2.5")),
        )
        // Average = 90,000; round-trip per lot = (2.5+2.5)*2 = 10; stepPrice 1, minStep 1
        // -> breakeven = 90,000 + 10 = 90,010 (a long must clear fees above average).
        assertDec(90_000, r.newAveragePrice)
        assertDec(90_010, r.breakeven)
    }
}
