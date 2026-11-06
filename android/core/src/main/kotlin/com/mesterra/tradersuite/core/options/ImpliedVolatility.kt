package com.mesterra.tradersuite.core.options

import com.mesterra.tradersuite.core.CalculationError
import com.mesterra.tradersuite.core.toModelDecimal
import java.math.BigDecimal
import kotlin.math.max

/**
 * Inverse of Black-76: the volatility that reproduces an observed premium
 * (e.g. a quote the trader read in their broker's terminal).
 */
object ImpliedVolatility {

    /** Solved by bisection on sigma in [0.01%, 500%] — the price is strictly increasing in volatility. */
    fun solve(
        type: OptionType,
        futures: BigDecimal,
        strike: BigDecimal,
        timeToExpiryYears: BigDecimal,
        rate: BigDecimal = BigDecimal.ZERO,
        optionPrice: BigDecimal,
    ): BigDecimal {
        if (optionPrice <= BigDecimal.ZERO) {
            throw CalculationError.InvalidInput("optionPrice must be > 0")
        }
        // Validates futures/strike/time; the probe volatility is arbitrary.
        val probe = Black76.inputs(futures, strike, timeToExpiryYears, BigDecimal.ONE, rate)
        val target = optionPrice.toDouble()

        // No-arbitrage bounds: discounted intrinsic below, discounted F (call) or K (put) above.
        // Outside them no volatility can match the price.
        val intrinsic: Double
        val upper: Double
        when (type) {
            OptionType.CALL -> {
                intrinsic = probe.discount * max(0.0, probe.f - probe.k)
                upper = probe.discount * probe.f
            }
            OptionType.PUT -> {
                intrinsic = probe.discount * max(0.0, probe.k - probe.f)
                upper = probe.discount * probe.k
            }
        }
        if (!(target > intrinsic && target < upper)) {
            throw CalculationError.NoSolution("price is outside no-arbitrage bounds")
        }

        fun priceAt(sigma: Double): Double =
            Black76.priceDouble(type, Black76.Inputs(probe.f, probe.k, probe.t, sigma, probe.r))

        var low = 0.0001
        var high = 5.0
        if (!(priceAt(low) <= target && priceAt(high) >= target)) {
            throw CalculationError.NoSolution("implied volatility outside [0.01%, 500%]")
        }
        repeat(200) {
            val mid = (low + high) / 2
            if (priceAt(mid) < target) low = mid else high = mid
        }
        return ((low + high) / 2).toModelDecimal()
    }
}
