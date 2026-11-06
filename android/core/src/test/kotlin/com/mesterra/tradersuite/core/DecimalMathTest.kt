package com.mesterra.tradersuite.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class DecimalMathTest {

    @Test
    fun `over keeps precision where the slash operator would truncate`() {
        assertEquals(0, (1.d / 3.d).signum())
        assertApprox(d("0.333333333333"), 1.d over 3.d, "0.000000000001")
    }

    @Test
    fun `over rejects a zero divisor as a calculation error`() {
        assertFailsWith<CalculationError.InvalidInput> { 1.d over d("0.00") }
    }

    @Test
    fun `sameValueAs ignores the scale, equals does not`() {
        assertTrue(d("1.0") sameValueAs d("1.00"))
        assertFalse(d("1.0") == d("1.00"))
    }

    @Test
    fun `floorLots floors and clamps`() {
        assertEquals(2, DecimalMath.floorLots(d("2.999")))
        assertEquals(0, DecimalMath.floorLots(d("-2.5")))
        assertEquals(Int.MAX_VALUE, DecimalMath.floorLots(d("1e30")))
    }

    @Test
    fun `non-finite model output is a calculation error`() {
        assertFailsWith<CalculationError.InvalidInput> { Double.NaN.toModelDecimal() }
        assertFailsWith<CalculationError.InvalidInput> { Double.POSITIVE_INFINITY.toModelDecimal() }
    }
}
