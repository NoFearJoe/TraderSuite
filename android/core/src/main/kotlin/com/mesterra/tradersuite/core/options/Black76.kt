package com.mesterra.tradersuite.core.options

import com.mesterra.tradersuite.core.CalculationError
import com.mesterra.tradersuite.core.toModelDecimal
import java.math.BigDecimal
import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.sqrt

/** Sensitivities of one option contract (Black-76). */
data class OptionGreeks(
    /** Price change per 1.0 move of the futures price. */
    val delta: BigDecimal,
    /** Delta change per 1.0 move of the futures price. */
    val gamma: BigDecimal,
    /** Price change per 1.00 (100 percentage points) of volatility; divide by 100 for "per 1 vol point". */
    val vega: BigDecimal,
    /** Time decay per calendar day (negative for a bought option). */
    val thetaPerDay: BigDecimal,
    /** Price change per 1.00 of the risk-free rate. */
    val rho: BigDecimal,
)

/**
 * Black-76: European options on futures — the model matching FORTS options. MOEX margined options
 * are American, but on futures without dividends the European price is the standard first-order
 * estimate.
 *
 * EXCEPTION to the "all money in decimal" rule: ln/exp/sqrt/normal CDF have no closed decimal
 * form, so internals run in Double; only the API boundary is BigDecimal. A model price is an
 * estimate, not an accounting value.
 */
object Black76 {

    /**
     * Theoretical premium per contract, in the same units as [futures]/[strike].
     * [rate] defaults to 0 — correct for MOEX margined (futures-style) options.
     */
    fun price(
        type: OptionType,
        futures: BigDecimal,
        strike: BigDecimal,
        timeToExpiryYears: BigDecimal,
        volatility: BigDecimal,
        rate: BigDecimal = BigDecimal.ZERO,
    ): BigDecimal =
        priceDouble(type, inputs(futures, strike, timeToExpiryYears, volatility, rate)).toModelDecimal()

    fun greeks(
        type: OptionType,
        futures: BigDecimal,
        strike: BigDecimal,
        timeToExpiryYears: BigDecimal,
        volatility: BigDecimal,
        rate: BigDecimal = BigDecimal.ZERO,
    ): OptionGreeks {
        val v = inputs(futures, strike, timeToExpiryYears, volatility, rate)
        val pdf = normPDF(v.d1)
        val price = priceDouble(type, v)

        val delta = when (type) {
            OptionType.CALL -> v.discount * normCDF(v.d1)
            OptionType.PUT -> -v.discount * normCDF(-v.d1)
        }
        val gamma = v.discount * pdf / (v.f * v.sigma * v.sqrtT)
        val vega = v.f * v.discount * pdf * v.sqrtT
        val thetaPerYear = -v.f * v.discount * pdf * v.sigma / (2 * v.sqrtT) + v.r * price
        val rho = -v.t * price

        return OptionGreeks(
            delta = delta.toModelDecimal(),
            gamma = gamma.toModelDecimal(),
            vega = vega.toModelDecimal(),
            thetaPerDay = (thetaPerYear / 365).toModelDecimal(),
            rho = rho.toModelDecimal(),
        )
    }

    // Double-domain internals (shared with the implied-vol solver)

    internal class Inputs(val f: Double, val k: Double, val t: Double, val sigma: Double, val r: Double) {
        val sqrtT = sqrt(t)
        val d1 = (ln(f / k) + sigma * sigma * t / 2) / (sigma * sqrtT)
        val d2 = d1 - sigma * sqrtT
        val discount = exp(-r * t)
    }

    internal fun inputs(
        futures: BigDecimal,
        strike: BigDecimal,
        timeToExpiryYears: BigDecimal,
        volatility: BigDecimal,
        rate: BigDecimal,
    ): Inputs {
        if (futures <= BigDecimal.ZERO || strike <= BigDecimal.ZERO) {
            throw CalculationError.InvalidInput("futures and strike must be > 0")
        }
        if (timeToExpiryYears <= BigDecimal.ZERO) {
            throw CalculationError.InvalidInput("timeToExpiryYears must be > 0")
        }
        if (volatility <= BigDecimal.ZERO) {
            throw CalculationError.InvalidInput("volatility must be > 0")
        }
        return Inputs(
            f = futures.toDouble(),
            k = strike.toDouble(),
            t = timeToExpiryYears.toDouble(),
            sigma = volatility.toDouble(),
            r = rate.toDouble(),
        )
    }

    internal fun priceDouble(type: OptionType, v: Inputs): Double = when (type) {
        OptionType.CALL -> v.discount * (v.f * normCDF(v.d1) - v.k * normCDF(v.d2))
        OptionType.PUT -> v.discount * (v.k * normCDF(-v.d2) - v.f * normCDF(-v.d1))
    }

    private fun normCDF(x: Double): Double = 0.5 * erfc(-x / sqrt(2.0))

    private fun normPDF(x: Double): Double = exp(-x * x / 2) / sqrt(2 * PI)
}
