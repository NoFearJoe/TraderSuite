package com.mesterra.tradersuite.core.options

import com.mesterra.tradersuite.core.CalculationError
import com.mesterra.tradersuite.core.TradeDirection
import com.mesterra.tradersuite.core.TradeDirection.LONG
import com.mesterra.tradersuite.core.TradeDirection.SHORT
import com.mesterra.tradersuite.core.assertApprox
import com.mesterra.tradersuite.core.assertDec
import com.mesterra.tradersuite.core.assertDecs
import com.mesterra.tradersuite.core.d
import java.math.BigDecimal
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs
import kotlin.test.assertTrue

private fun leg(kind: OptionLeg.Kind, side: TradeDirection, premium: BigDecimal, quantity: Int = 1) =
    OptionLeg(kind, side, premium, quantity)

private fun call(strike: Int) = OptionLeg.Kind.Option(OptionType.CALL, strike.d)
private fun put(strike: Int) = OptionLeg.Kind.Option(OptionType.PUT, strike.d)
private fun underlying(entry: Int) = OptionLeg.Kind.Underlying(entry.d)

private fun assertAmount(expected: Int, bound: PayoffBound) =
    assertDec(expected, assertIs<PayoffBound.Amount>(bound).value)

class OptionPayoffTest {

    private val straddle = listOf(leg(call(100), LONG, 5.d), leg(put(100), LONG, 4.d))

    @Test
    fun `Long straddle - worst case at the strike, wings recover`() {
        assertDec(-9, OptionPayoff.profit(straddle, 100.d))
        assertDec(11, OptionPayoff.profit(straddle, 120.d))
        assertDec(11, OptionPayoff.profit(straddle, 80.d))
    }

    @Test
    fun `Long straddle - breakevens at strike plus-minus total premium`() {
        assertDecs(listOf(91, 109), OptionPayoff.breakevens(straddle))
    }

    @Test
    fun `Long straddle - bounded loss, unlimited profit`() {
        assertAmount(-9, OptionPayoff.maxLoss(straddle))
        assertEquals(PayoffBound.Unlimited, OptionPayoff.maxProfit(straddle))
    }

    @Test
    fun `Bull call spread - capped on both sides`() {
        val spread = listOf(leg(call(100), LONG, 6.d), leg(call(110), SHORT, 2.d))
        assertDecs(listOf(104), OptionPayoff.breakevens(spread))
        assertAmount(6, OptionPayoff.maxProfit(spread))
        assertAmount(-4, OptionPayoff.maxLoss(spread))
        assertDec(6, OptionPayoff.profit(spread, 150.d))
    }

    @Test
    fun `Covered call - underlying leg caps the upside, keeps downside`() {
        val covered = listOf(leg(underlying(100), LONG, 0.d), leg(call(110), SHORT, 3.d))
        val breakevens = OptionPayoff.breakevens(covered)
        assertEquals(1, breakevens.size)
        assertApprox(97, breakevens[0], "0.000000000001")
        assertAmount(13, OptionPayoff.maxProfit(covered))
        assertAmount(-97, OptionPayoff.maxLoss(covered)) // at S = 0
    }

    @Test
    fun `Short put - premium is the cap, floor at S = 0`() {
        val short = listOf(leg(put(90), SHORT, 4.d))
        val breakevens = OptionPayoff.breakevens(short)
        assertEquals(1, breakevens.size)
        assertApprox(86, breakevens[0], "0.000000000001")
        assertAmount(4, OptionPayoff.maxProfit(short))
        assertAmount(-86, OptionPayoff.maxLoss(short))
    }

    @Test
    fun `Naked short call - unlimited loss`() {
        val naked = listOf(leg(call(100), SHORT, 5.d))
        assertEquals(PayoffBound.Unlimited, OptionPayoff.maxLoss(naked))
        assertAmount(5, OptionPayoff.maxProfit(naked))
        assertDecs(listOf(105), OptionPayoff.breakevens(naked))
    }

    @Test
    fun `Quantity scales the payoff linearly`() {
        val tripled = listOf(leg(call(100), LONG, 5.d, 3), leg(put(100), LONG, 4.d, 3))
        assertDec(-27, OptionPayoff.profit(tripled, 100.d))
    }

    @Test
    fun `Profile spans the range inclusively`() {
        val points = OptionPayoff.profile(straddle, 80.d, 120.d, steps = 4)
        assertEquals(5, points.size)
        assertDec(80, points[0].underlying)
        assertDec(100, points[2].underlying)
        assertDec(-9, points[2].profit)
        assertDec(120, points[4].underlying)
    }

    @Test
    fun `Profile validates its range`() {
        assertFailsWith<CalculationError> { OptionPayoff.profile(straddle, 100.d, 80.d, steps = 4) }
        assertFailsWith<CalculationError> { OptionPayoff.profile(straddle, 80.d, 120.d, steps = 0) }
    }

    @Test
    fun `Strikes differing only in scale are one kink and one breakeven`() {
        val legs = listOf(
            leg(OptionLeg.Kind.Option(OptionType.CALL, d("100.0")), LONG, 5.d),
            leg(OptionLeg.Kind.Option(OptionType.PUT, d("100.00")), LONG, 4.d),
        )
        assertDecs(listOf(91, 109), OptionPayoff.breakevens(legs))
    }
}

class OptionScenarioTest {

    @Test
    fun `At expiry the scenario equals the payoff`() {
        val legs = listOf(leg(call(100), LONG, 5.d))
        val scenario = OptionScenario.profit(legs, 112.d, timeToExpiryYears = 0.d, volatility = d("0.2"))
        assertDec(OptionPayoff.profit(legs, 112.d), scenario)
    }

    @Test
    fun `Buying at the model price and changing nothing is P-L zero`() {
        val premium = Black76.price(OptionType.CALL, 100.d, 100.d, 1.d, d("0.2"))
        val legs = listOf(leg(call(100), LONG, premium))
        val profit = OptionScenario.profit(legs, 100.d, timeToExpiryYears = 1.d, volatility = d("0.2"))
        assertApprox(0, profit, "0.000000001")
    }

    @Test
    fun `A rally helps the long call, time decay hurts it`() {
        val legs = listOf(leg(call(100), LONG, d("7.97")))
        val rally = OptionScenario.profit(legs, 115.d, timeToExpiryYears = d("0.5"), volatility = d("0.2"))
        assertTrue(rally > BigDecimal.ZERO)
        val decay = OptionScenario.profit(legs, 100.d, timeToExpiryYears = d("0.1"), volatility = d("0.2"))
        assertTrue(decay < BigDecimal.ZERO)
    }

    @Test
    fun `Underlying legs are linear in the scenario`() {
        val legs = listOf(leg(underlying(100), LONG, 0.d, 2))
        val profit = OptionScenario.profit(legs, 105.d, timeToExpiryYears = d("0.5"), volatility = d("0.2"))
        assertDec(10, profit)
    }
}

class OptionPositionSizingTest {

    @Test
    fun `Long options - the premium is the risk`() {
        val result = OptionPositionSizing.long(
            1_000_000.d, d("0.02"), premiumPerContract = 4000.d, commissionRoundTripPerContract = 20.d,
        )
        // Risk budget 20,000 / (4000 + 20) = 4 contracts.
        assertDec(4020, result.riskPerLot)
        assertEquals(4, result.lotsByRisk)
        assertEquals(4, result.recommendedLots)
        assertEquals(false, result.limitedByMargin)
        assertDec(16_080, result.totalRisk)
    }

    @Test
    fun `Margined options cap by the buyer's margin`() {
        val result = OptionPositionSizing.long(
            10_000.d, d("0.5"), premiumPerContract = 1000.d, marginPerContract = 3000.d,
        )
        assertEquals(5, result.lotsByRisk)
        assertEquals(3, result.lotsByMargin)
        assertEquals(3, result.recommendedLots)
        assertEquals(true, result.limitedByMargin)
    }

    @Test
    fun `Short options size against a premium stop`() {
        val result = OptionPositionSizing.short(
            1_000_000.d, d("0.02"),
            premiumReceivedPerContract = 3000.d,
            stopPremiumPerContract = 5000.d,
            commissionRoundTripPerContract = 20.d,
            marginPerContract = 15_000.d,
        )
        // Risk per contract = 2000 + 20; budget 20,000 -> 9 contracts.
        assertEquals(9, result.lotsByRisk)
        assertEquals(66, result.lotsByMargin)
        assertEquals(9, result.recommendedLots)
    }

    @Test
    fun `Short sizing validates the stop and the margin`() {
        assertFailsWith<CalculationError.StopOnWrongSide> {
            OptionPositionSizing.short(
                1_000_000.d, d("0.02"),
                premiumReceivedPerContract = 3000.d, stopPremiumPerContract = 2000.d,
                marginPerContract = 15_000.d,
            )
        }
        assertFailsWith<CalculationError> {
            OptionPositionSizing.short(
                1_000_000.d, d("0.02"),
                premiumReceivedPerContract = 3000.d, stopPremiumPerContract = 5000.d,
                marginPerContract = 0.d,
            )
        }
    }
}
