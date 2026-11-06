package com.mesterra.tradersuite.exchange

import java.math.BigDecimal
import java.time.LocalDate
import java.time.ZoneId
import java.time.Instant
import kotlin.test.assertTrue

fun d(s: String): BigDecimal = BigDecimal(s)

/** Value equality: unlike `assertEquals`, ignores the scale, so 1.0 matches 1.00. */
fun assertDec(expected: String, actual: BigDecimal?) {
    assertTrue(actual != null && d(expected).compareTo(actual) == 0, "expected $expected, got $actual")
}

fun day(zone: String, year: Int, month: Int, dayOfMonth: Int): Instant =
    LocalDate.of(year, month, dayOfMonth).atStartOfDay(ZoneId.of(zone)).toInstant()

internal fun iss(json: String): ISSDocument = parseISSDocument(json)
