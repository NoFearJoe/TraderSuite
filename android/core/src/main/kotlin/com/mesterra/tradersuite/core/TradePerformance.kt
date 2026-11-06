package com.mesterra.tradersuite.core

import java.math.BigDecimal

/**
 * Outcome math for a *closed* trade, mirroring the sizing model: price moves in ticks
 * ([stepPrice] money per [minStep] of price) and the round-trip commission is paid once per lot.
 */
object TradePerformance {

    /** Signed money result of a closed position, commission included. Positive means profit. */
    fun profit(
        direction: TradeDirection,
        entry: BigDecimal,
        exit: BigDecimal,
        lots: Int,
        minStep: BigDecimal,
        stepPrice: BigDecimal,
        commissionRoundTripPerLot: BigDecimal,
    ): BigDecimal {
        if (minStep <= BigDecimal.ZERO || stepPrice <= BigDecimal.ZERO) {
            throw CalculationError.InvalidSpec("minStep and stepPrice must be > 0")
        }
        if (lots <= 0) throw CalculationError.InvalidSpec("lots must be > 0")
        val favorableTicks = when (direction) {
            TradeDirection.LONG -> (exit - entry) over minStep
            TradeDirection.SHORT -> (entry - exit) over minStep
        }
        return (favorableTicks * stepPrice - commissionRoundTripPerLot) * lots.toDecimal()
    }

    /**
     * R-multiple: the result expressed in units of the planned risk (profit / plannedRisk).
     * `null` when the planned risk is not positive — there is nothing to normalize by.
     */
    fun rMultiple(profit: BigDecimal, plannedRisk: BigDecimal): BigDecimal? =
        if (plannedRisk > BigDecimal.ZERO) profit over plannedRisk else null
}
