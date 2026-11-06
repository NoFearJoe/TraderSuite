package com.mesterra.tradersuite.core.options

import com.mesterra.tradersuite.core.TradeDirection
import com.mesterra.tradersuite.core.toDecimal
import java.math.BigDecimal

/**
 * "What if": model P/L of a multi-leg position at a future moment BEFORE expiration — the
 * underlying moved, time passed, volatility changed. Option legs are repriced with Black-76;
 * underlying legs are linear.
 */
object OptionScenario {

    /**
     * Profit of the whole position under the scenario. [volatility] applies to every option leg
     * (a single-vol simplification; reprice legs individually with [Black76.price] when per-leg
     * vols matter). With `timeToExpiryYears <= 0` this is exactly the expiration payoff.
     */
    fun profit(
        legs: List<OptionLeg>,
        futures: BigDecimal,
        timeToExpiryYears: BigDecimal,
        volatility: BigDecimal,
        rate: BigDecimal = BigDecimal.ZERO,
    ): BigDecimal {
        if (timeToExpiryYears <= BigDecimal.ZERO) return OptionPayoff.profit(legs, futures)
        var total = BigDecimal.ZERO
        for (leg in legs) {
            val value = when (val kind = leg.kind) {
                is OptionLeg.Kind.Option ->
                    Black76.price(kind.type, futures, kind.strike, timeToExpiryYears, volatility, rate)
                is OptionLeg.Kind.Underlying -> futures - kind.entryPrice
            }
            val perContract = when (leg.side) {
                TradeDirection.LONG -> value - leg.premium
                TradeDirection.SHORT -> leg.premium - value
            }
            total += perContract * leg.quantity.toDecimal()
        }
        return total
    }
}
