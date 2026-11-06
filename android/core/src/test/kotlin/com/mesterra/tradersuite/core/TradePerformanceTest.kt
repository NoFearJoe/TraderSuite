package com.mesterra.tradersuite.core

import kotlin.test.Test
import kotlin.test.assertFailsWith
import kotlin.test.assertNull

class TradePerformanceTest {

    @Test
    fun `Long profit - favorable ticks times step price, minus round-trip commission`() {
        // 10 points / 0.5 minStep = 20 ticks; 20 * 5 = 100 per lot, minus 4 commission.
        val profit = TradePerformance.profit(
            TradeDirection.LONG, entry = 100.d, exit = 110.d, lots = 2,
            minStep = d("0.5"), stepPrice = 5.d, commissionRoundTripPerLot = 4.d,
        )
        assertDec(192, profit)
    }

    @Test
    fun `Short profits when the price falls`() {
        val profit = TradePerformance.profit(
            TradeDirection.SHORT, entry = 110.d, exit = 100.d, lots = 1,
            minStep = 1.d, stepPrice = 10.d, commissionRoundTripPerLot = 0.d,
        )
        assertDec(100, profit)
    }

    @Test
    fun `Loss is negative and still pays commission`() {
        val profit = TradePerformance.profit(
            TradeDirection.LONG, entry = 100.d, exit = 95.d, lots = 3,
            minStep = 1.d, stepPrice = 10.d, commissionRoundTripPerLot = 2.d,
        )
        // -5 ticks * 10 = -50 per lot, minus 2 commission = -52 * 3 lots.
        assertDec(-156, profit)
    }

    @Test
    fun `Flat exit loses exactly the commission`() {
        val profit = TradePerformance.profit(
            TradeDirection.SHORT, entry = 100.d, exit = 100.d, lots = 4,
            minStep = 1.d, stepPrice = 10.d, commissionRoundTripPerLot = 3.d,
        )
        assertDec(-12, profit)
    }

    @Test
    fun `Invalid spec or lots throw`() {
        assertFailsWith<CalculationError> {
            TradePerformance.profit(
                TradeDirection.LONG, 100.d, 110.d, lots = 1,
                minStep = 0.d, stepPrice = 10.d, commissionRoundTripPerLot = 0.d,
            )
        }
        assertFailsWith<CalculationError> {
            TradePerformance.profit(
                TradeDirection.LONG, 100.d, 110.d, lots = 0,
                minStep = 1.d, stepPrice = 10.d, commissionRoundTripPerLot = 0.d,
            )
        }
    }

    @Test
    fun `R-multiple normalizes by planned risk, null when risk is not positive`() {
        assertDec(3, TradePerformance.rMultiple(300.d, plannedRisk = 100.d))
        assertDec(d("-0.5"), TradePerformance.rMultiple((-100).d, plannedRisk = 200.d))
        assertNull(TradePerformance.rMultiple(100.d, plannedRisk = 0.d))
    }
}
