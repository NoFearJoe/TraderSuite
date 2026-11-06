package com.mesterra.tradersuite.core.options

import com.mesterra.tradersuite.core.CalculationError
import com.mesterra.tradersuite.core.assertApprox
import com.mesterra.tradersuite.core.d
import java.math.BigDecimal
import kotlin.test.Test
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class Black76Test {

    // Price

    @Test
    fun `ATM call reference value (F=K=100, T=1, vol=20 pct, r=0)`() {
        val price = Black76.price(OptionType.CALL, 100.d, 100.d, 1.d, d("0.2"))
        // Textbook value: 100 * (N(0.1) - N(-0.1)) = 7.965567.
        assertApprox(d("7.965567"), price, "0.0001")
    }

    @Test
    fun `ATM put equals the ATM call when r=0`() {
        val call = Black76.price(OptionType.CALL, 100.d, 100.d, 1.d, d("0.2"))
        val put = Black76.price(OptionType.PUT, 100.d, 100.d, 1.d, d("0.2"))
        assertApprox(put, call, "0.000000001")
    }

    @Test
    fun `Put-call parity - C - P = e^(-rT)(F - K)`() {
        val call = Black76.price(OptionType.CALL, 110.d, 100.d, d("0.5"), d("0.25"), rate = d("0.05"))
        val put = Black76.price(OptionType.PUT, 110.d, 100.d, d("0.5"), d("0.25"), rate = d("0.05"))
        // e^{-0.025} * 10 = 9.7530991.
        assertApprox(d("9.7530991"), call - put, "0.000001")
    }

    @Test
    fun `Price is increasing in volatility and above intrinsic`() {
        val lowVol = Black76.price(OptionType.CALL, 120.d, 100.d, d("0.25"), d("0.1"))
        val highVol = Black76.price(OptionType.CALL, 120.d, 100.d, d("0.25"), d("0.4"))
        assertTrue(highVol > lowVol)
        assertTrue(lowVol > 20.d) // above intrinsic F - K
    }

    @Test
    fun `Invalid inputs throw`() {
        assertFailsWith<CalculationError> { Black76.price(OptionType.CALL, 100.d, 100.d, 0.d, d("0.2")) }
        assertFailsWith<CalculationError> { Black76.price(OptionType.CALL, 100.d, 100.d, 1.d, 0.d) }
        assertFailsWith<CalculationError> { Black76.price(OptionType.CALL, (-5).d, 100.d, 1.d, d("0.2")) }
    }

    // Greeks

    @Test
    fun `ATM greeks reference values`() {
        val greeks = Black76.greeks(OptionType.CALL, 100.d, 100.d, 1.d, d("0.2"))
        assertApprox(d("0.539828"), greeks.delta, "0.0001")
        assertApprox(d("0.0198476"), greeks.gamma, "0.00001")
        assertApprox(d("39.6953"), greeks.vega, "0.001")
        // Theta per year = -3.96953 -> per day.
        assertApprox(d("-0.0108754"), greeks.thetaPerDay, "0.00001")
        // r = 0: rho = -T * price.
        assertApprox(d("-7.965567"), greeks.rho, "0.001")
    }

    @Test
    fun `Put delta is negative and mirrors the call`() {
        val call = Black76.greeks(OptionType.CALL, 100.d, 100.d, 1.d, d("0.2"))
        val put = Black76.greeks(OptionType.PUT, 100.d, 100.d, 1.d, d("0.2"))
        assertTrue(put.delta < BigDecimal.ZERO)
        // With r = 0: delta_call - delta_put = 1.
        assertApprox(1, call.delta - put.delta, "0.000001")
        // Gamma and vega are side-independent.
        assertApprox(put.gamma, call.gamma, "0.000000001")
        assertApprox(put.vega, call.vega, "0.000000001")
    }

    // Implied volatility

    @Test
    fun `Implied volatility round-trips the model price`() {
        val price = Black76.price(OptionType.PUT, 90.d, 100.d, d("0.25"), d("0.35"))
        val vol = ImpliedVolatility.solve(OptionType.PUT, 90.d, 100.d, d("0.25"), optionPrice = price)
        assertApprox(d("0.35"), vol, "0.0001")
    }

    @Test
    fun `Price outside no-arbitrage bounds throws noSolution`() {
        // Above the discounted futures price — no vol can produce it.
        assertFailsWith<CalculationError> {
            ImpliedVolatility.solve(OptionType.CALL, 100.d, 100.d, 1.d, optionPrice = 200.d)
        }
        // Below intrinsic (F=120, K=100, intrinsic 20).
        assertFailsWith<CalculationError> {
            ImpliedVolatility.solve(OptionType.CALL, 120.d, 100.d, 1.d, optionPrice = 15.d)
        }
    }
}
