package com.mesterra.tradersuite.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** A simple MOEX-like contract: 1 point = 1 step, 1 RUB per step. */
private val siSpec = ContractSpec("Si-3.25", minStep = 1.d, stepPrice = 1.d, initialMargin = 15_000.d)
private val noFees = CommissionModel(exchangeFeePerSide = 0.d, brokerFeePerSide = 0.d)

class PositionSizingTest {

    @Test
    fun `Risk-limited long with no commission`() {
        val r = PositionSizing.calculate(
            1_000_000.d, d("0.02"), TradeDirection.LONG, entry = 90_000.d, stop = 89_000.d, siSpec, noFees,
        )
        // 2% of 1,000,000 = 20,000 budget; loss per lot = 1000 -> 20 lots.
        assertEquals(20, r.lotsByRisk)
        assertEquals(20, r.recommendedLots)
        assertFalse(r.limitedByMargin)
        assertDec(20_000, r.totalRisk)
    }

    @Test
    fun `Commission reduces the lot count`() {
        val fees = CommissionModel(d("2.5"), d("2.5"))
        val r = PositionSizing.calculate(
            1_000_000.d, d("0.02"), TradeDirection.LONG, 90_000.d, 89_000.d, siSpec, fees,
        )
        // round-trip per lot = (2.5 + 2.5) * 2 = 10.
        // riskPerLot = 1000 + 10 = 1010 -> floor(20000/1010) = 19.
        assertDec(1010, r.riskPerLot)
        assertEquals(19, r.recommendedLots)
    }

    @Test
    fun `Margin can be the binding constraint`() {
        val tightMargin = ContractSpec("X", minStep = 1.d, stepPrice = 1.d, initialMargin = 60_000.d)
        val r = PositionSizing.calculate(
            1_000_000.d, d("0.02"), TradeDirection.LONG, 90_000.d, 89_000.d, tightMargin, noFees,
        )
        // Risk allows 20 lots, but margin allows floor(1,000,000/60,000) = 16.
        assertEquals(20, r.lotsByRisk)
        assertEquals(16, r.lotsByMargin)
        assertEquals(16, r.recommendedLots)
        assertTrue(r.limitedByMargin)
    }

    @Test
    fun `Short sizing mirrors long`() {
        val r = PositionSizing.calculate(
            1_000_000.d, d("0.02"), TradeDirection.SHORT,
            entry = 90_000.d,
            stop = 91_000.d, // stop above entry = loss side for a short
            siSpec, noFees,
        )
        assertEquals(20, r.recommendedLots)
    }

    @Test
    fun `Stop on the wrong side throws`() {
        assertFailsWith<CalculationError.StopOnWrongSide> {
            PositionSizing.calculate(
                1_000_000.d, d("0.02"), TradeDirection.LONG,
                entry = 90_000.d,
                stop = 91_000.d, // above entry: a long does not lose here
                siSpec, noFees,
            )
        }
    }
}
