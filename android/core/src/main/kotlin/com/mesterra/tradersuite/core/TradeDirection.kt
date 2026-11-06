package com.mesterra.tradersuite.core

import java.math.BigDecimal

/** Direction of a futures position. */
enum class TradeDirection {
    LONG,
    SHORT;

    /**
     * Signed adverse move from [entry] to [stop], expressed in ticks.
     *
     * Positive => the leg LOSES money at [stop] (stop is on the loss side of entry).
     * Negative => the leg is in PROFIT at [stop] (e.g. when averaging up).
     */
    internal fun adverseTicks(entry: BigDecimal, stop: BigDecimal, minStep: BigDecimal): BigDecimal =
        when (this) {
            LONG -> (entry - stop) over minStep
            SHORT -> (stop - entry) over minStep
        }
}
