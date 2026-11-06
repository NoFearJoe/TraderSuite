package com.mesterra.tradersuite.core

import java.math.BigDecimal
import kotlin.test.assertTrue

/** Exact decimal literal (avoids Double imprecision in tests). */
fun d(s: String): BigDecimal = BigDecimal(s)

val Int.d: BigDecimal get() = toDecimal()

/** Value equality: unlike `assertEquals`, ignores the scale, so 1.0 matches 1.00. */
fun assertDec(expected: BigDecimal, actual: BigDecimal?) {
    assertTrue(actual != null && expected.compareTo(actual) == 0, "expected $expected, got $actual")
}

fun assertDec(expected: Int, actual: BigDecimal?) = assertDec(expected.d, actual)

fun assertDecs(expected: List<Int>, actual: List<BigDecimal>) {
    assertTrue(
        expected.size == actual.size && expected.zip(actual).all { (e, a) -> e.d.compareTo(a) == 0 },
        "expected $expected, got $actual",
    )
}

fun assertApprox(expected: BigDecimal, actual: BigDecimal, tolerance: String) {
    assertTrue((actual - expected).abs() <= d(tolerance), "expected $expected ± $tolerance, got $actual")
}

fun assertApprox(expected: Int, actual: BigDecimal, tolerance: String) = assertApprox(expected.d, actual, tolerance)
