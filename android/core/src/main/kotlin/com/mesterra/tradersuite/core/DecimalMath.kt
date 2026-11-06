package com.mesterra.tradersuite.core

import java.math.BigDecimal
import java.math.MathContext
import java.math.RoundingMode

/**
 * All monetary math uses [BigDecimal] to avoid binary floating-point drift.
 *
 * Two traps this file exists for:
 * - Kotlin's `/` on BigDecimal keeps the DIVIDEND's scale (`1 / 3 == 0`). Always divide with [over].
 * - `==` and data-class equality on BigDecimal include the scale (`1.0 != 1.00`). Compare values
 *   with `<`, `>` or [sameValueAs].
 */
val MoneyContext: MathContext = MathContext(38, RoundingMode.HALF_EVEN)

/** Division at [MoneyContext] precision. A zero divisor is a [CalculationError.InvalidInput]. */
infix fun BigDecimal.over(divisor: BigDecimal): BigDecimal {
    if (divisor.signum() == 0) throw CalculationError.InvalidInput("division by zero")
    return divide(divisor, MoneyContext)
}

infix fun BigDecimal.sameValueAs(other: BigDecimal): Boolean = compareTo(other) == 0

fun Int.toDecimal(): BigDecimal = BigDecimal.valueOf(toLong())

/**
 * Crosses the model boundary from Double back to decimal. A model that produced NaN or infinity
 * has no meaningful answer, so that surfaces as a calculation error.
 */
internal fun Double.toModelDecimal(): BigDecimal {
    if (!isFinite()) throw CalculationError.InvalidInput("model output is not finite")
    return BigDecimal.valueOf(this)
}

internal object DecimalMath {
    /** Floors to a non-negative whole number of lots; negative inputs clamp to 0. */
    fun floorLots(value: BigDecimal): Int {
        if (value.signum() <= 0) return 0
        return value.setScale(0, RoundingMode.DOWN).min(Int.MAX_VALUE.toDecimal()).toInt()
    }
}
