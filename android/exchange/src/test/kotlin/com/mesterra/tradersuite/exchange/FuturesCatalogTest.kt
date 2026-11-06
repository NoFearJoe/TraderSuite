package com.mesterra.tradersuite.exchange

import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val CHICAGO = "America/Chicago"
private const val BERLIN = "Europe/Berlin"
private const val SINGAPORE = "Asia/Singapore"

private fun assertSortedByExpiration(contracts: List<InstrumentSummary>) {
    val dates = contracts.mapNotNull { it.expiration }
    assertEquals(dates.sorted(), dates)
}

class CMEParsingTest {
    private val ref: Instant = assertNotNull(CMEParsing.parseExpDate("2026-01-01"))
    private val contracts = CMEParsing.generateActiveContracts(ref)

    @Test
    fun extractsProductCode() {
        mapOf(
            "ESH26" to "ES", "NQU26" to "NQ", "CLZ25" to "CL", "GCQ26" to "GC",
            "6EU26" to "6E", "RTYH26" to "RTY", "ZBZ26" to "ZB", "MESH26" to "MES",
        ).forEach { (symbol, code) -> assertEquals(code, CMEParsing.productCode(symbol)) }
    }

    @Test
    fun nullForUnrecognisedSymbol() {
        assertNull(CMEParsing.productCode("XX"))
        assertNull(CMEParsing.productCode(""))
    }

    @Test
    fun buildsSpecFromDatabase() {
        val spec = CMEParsing.parseSpec("ESH26")
        assertEquals("ESH26", spec.symbol)
        assertDec("0.25", spec.minStep)
        assertDec("12.5", spec.stepPrice)
        assertDec("1.45", spec.exchangeFeePerSide)
        assertDec("15600", spec.initialMargin)
    }

    @Test
    fun unknownSymbolThrows() {
        assertFailsWith<ExchangeError.InstrumentNotFound> { CMEParsing.parseSpec("XYZH26") }
    }

    @Test
    fun parsesDates() {
        assertNotNull(CMEParsing.parseExpDate("2026-09-18"))
        assertNotNull(CMEParsing.parseExpDate("09/18/2026"))
        assertEquals(CMEParsing.parseExpDate("09/18/2026"), CMEParsing.parseExpDate("09/18/26"))
        assertNull(CMEParsing.parseExpDate("not-a-date"))
    }

    private fun assertExpiration(iso: String, rule: CMEExpirationRule, monthCode: String) {
        assertEquals(CMEParsing.parseExpDate(iso), CMEParsing.expirationDate(rule, monthCode, 2026))
    }

    @Test
    fun thirdFriday() {
        assertExpiration("2026-03-20", CMEExpirationRule.THIRD_FRIDAY, "H")
        assertExpiration("2026-06-19", CMEExpirationRule.THIRD_FRIDAY, "M")
    }

    /** Third Wednesday = March 18, minus 2 weekdays = March 16. */
    @Test
    fun twoBeforeThirdWednesday() = assertExpiration("2026-03-16", CMEExpirationRule.TWO_BEFORE_THIRD_WEDNESDAY, "H")

    /** Feb 25 is a Wednesday, minus 3 weekdays = Feb 20 (Friday). */
    @Test
    fun thirdBeforeTwentyFifthPrior() =
        assertExpiration("2026-02-20", CMEExpirationRule.THIRD_BEFORE_TWENTY_FIFTH_PRIOR, "H")

    /** A January contract's prior month is December of the PREVIOUS year: Dec 25, 2025 is a Thursday. */
    @Test
    fun thirdBeforeTwentyFifthPriorCrossesTheYear() =
        assertExpiration("2025-12-22", CMEExpirationRule.THIRD_BEFORE_TWENTY_FIFTH_PRIOR, "F")

    /** March 1 is a Sunday: Feb 27 (Fri), Feb 26, Feb 25 (Wed). */
    @Test
    fun threeBeforeFirstOfMonth() = assertExpiration("2026-02-25", CMEExpirationRule.THREE_BEFORE_FIRST_OF_MONTH, "H")

    /** Aug 31, 2026 is a Monday: Mon 31, Fri 28, Thu 27. */
    @Test
    fun thirdToLastWeekday() = assertExpiration("2026-08-27", CMEExpirationRule.THIRD_TO_LAST_WEEKDAY, "Q")

    /** Mar 31, 2026 is a Tuesday; 7 weekdays back is Mar 20. */
    @Test
    fun seventhBeforeLastWeekday() = assertExpiration("2026-03-20", CMEExpirationRule.SEVENTH_BEFORE_LAST_WEEKDAY, "H")

    @Test
    fun generatesContractsAllInTheFuture() {
        assertTrue(contracts.isNotEmpty())
        assertTrue(contracts.all { (it.expiration ?: Instant.MAX) >= ref })
    }

    @Test
    fun eachFamilyIsCovered() {
        assertEquals(CMEParsing.supportedCodes.toSet(), contracts.map { it.family }.toSet())
    }

    @Test
    fun quarterlyProductsHave8Contracts() {
        val es = contracts.filter { it.family == "ES" }
        assertEquals(8, es.size)
        assertTrue(es.all { it.symbol[2] in "HMUZ" })
    }

    @Test
    fun monthlyProductsHave18Contracts() {
        assertEquals(18, contracts.count { it.family == "CL" })
    }

    @Test
    fun contractsAreSorted() = assertSortedByExpiration(contracts)

    @Test
    fun symbolFormat() {
        val symbol = contracts.first { it.family == "ES" }.symbol
        assertTrue(symbol.startsWith("ES"))
        assertEquals(5, symbol.length) // ES + monthCode(1) + year(2)
    }

    @Test
    fun displayNameCarriesMonthAndYear() {
        assertEquals("E-mini S&P 500 Mar '26", contracts.first { it.family == "ES" }.displayName)
    }

    @Test
    fun frontContractIsTheEarliest() {
        val es = contracts.filter { it.family == "ES" }
        val front = assertNotNull(InstrumentSelection.frontContract(es, "ES", ref))
        assertEquals(es.mapNotNull { it.expiration }.min(), front.expiration)
    }
}

class EurexParsingTest {
    private val ref = day(BERLIN, 2026, 1, 1)
    private val contracts = EurexParsing.generateActiveContracts(ref)

    @Test
    fun extractsProductCode() {
        assertEquals("FESX", EurexParsing.productCode("FESXH26"))
        assertEquals("FDAX", EurexParsing.productCode("FDAXM26"))
        assertEquals("FDXS", EurexParsing.productCode("FDXSU26"))
        assertEquals("FGBL", EurexParsing.productCode("FGBLZ26"))
        // FGBM ends in "M" (a month code) — only ONE month letter is stripped.
        assertEquals("FGBM", EurexParsing.productCode("FGBMH26"))
        assertEquals("FGBS", EurexParsing.productCode("FGBSZ25"))
    }

    @Test
    fun nullForUnrecognisedSymbol() {
        assertNull(EurexParsing.productCode("XX"))
        assertNull(EurexParsing.productCode(""))
    }

    @Test
    fun buildsSpecFromDatabase() {
        val spec = EurexParsing.parseSpec("FESXH26")
        assertEquals("FESXH26", spec.symbol)
        assertDec("1", spec.minStep)
        assertDec("10", spec.stepPrice)
        assertDec("0.50", spec.exchangeFeePerSide)
        assertDec("3500", spec.initialMargin)
    }

    @Test
    fun unknownSymbolThrows() {
        assertFailsWith<ExchangeError.InstrumentNotFound> { EurexParsing.parseSpec("FXYZH26") }
    }

    @Test
    fun thirdFriday() {
        assertEquals(day(BERLIN, 2026, 3, 20), EurexParsing.expirationDate(EurexExpirationRule.THIRD_FRIDAY, "H", 2026))
        assertEquals(day(BERLIN, 2026, 6, 19), EurexParsing.expirationDate(EurexExpirationRule.THIRD_FRIDAY, "M", 2026))
    }

    /** The 10th is a Tuesday, minus 2 weekdays = March 6 (Friday). */
    @Test
    fun twoBeforeTenth() {
        assertEquals(day(BERLIN, 2026, 3, 6), EurexParsing.expirationDate(EurexExpirationRule.TWO_BEFORE_TENTH, "H", 2026))
    }

    /** Sep 10, 2026 is a Thursday, minus 2 weekdays = Sep 8. */
    @Test
    fun twoBeforeTenthSeptember() {
        assertEquals(day(BERLIN, 2026, 9, 8), EurexParsing.expirationDate(EurexExpirationRule.TWO_BEFORE_TENTH, "U", 2026))
    }

    /** Jun 10, 2028 is a Saturday: rolls to Mon Jun 12, then back over the weekend to Fri 9, Thu 8. */
    @Test
    fun twoBeforeTenthRollsAWeekendForward() {
        assertEquals(day(BERLIN, 2028, 6, 8), EurexParsing.expirationDate(EurexExpirationRule.TWO_BEFORE_TENTH, "M", 2028))
    }

    @Test
    fun nonQuarterlyMonthHasNoExpiration() {
        assertNull(EurexParsing.expirationDate(EurexExpirationRule.THIRD_FRIDAY, "F", 2026))
    }

    @Test
    fun generatesContractsAllInTheFuture() {
        assertTrue(contracts.isNotEmpty())
        assertTrue(contracts.all { (it.expiration ?: Instant.MAX) >= ref })
    }

    @Test
    fun eachFamilyIsCovered() {
        assertEquals(EurexParsing.supportedCodes.toSet(), contracts.map { it.family }.toSet())
    }

    @Test
    fun eachProductGenerates8QuarterlyContracts() {
        val fesx = contracts.filter { it.family == "FESX" }
        assertEquals(8, fesx.size)
        assertTrue(fesx.all { it.symbol[4] in "HMUZ" })
    }

    @Test
    fun contractsAreSorted() = assertSortedByExpiration(contracts)

    @Test
    fun symbolsRoundTripThroughProductCode() {
        contracts.forEach { assertEquals(it.family, EurexParsing.productCode(it.symbol)) }
    }

    @Test
    fun frontContractIsTheEarliest() {
        val fesx = contracts.filter { it.family == "FESX" }
        assertEquals(fesx.mapNotNull { it.expiration }.min(), InstrumentSelection.frontContract(fesx, "FESX", ref)?.expiration)
    }
}

class SGXParsingTest {
    private val ref = day(SINGAPORE, 2026, 1, 1)
    private val contracts = SGXParsing.generateActiveContracts(ref)

    @Test
    fun extractsProductCode() {
        assertEquals("CN", SGXParsing.productCode("CNF26"))
        assertEquals("NK", SGXParsing.productCode("NKH26"))
        assertEquals("NK", SGXParsing.productCode("NKM26"))
        // FEF ends in "F" (a month code) — only ONE month letter is stripped.
        assertEquals("FEF", SGXParsing.productCode("FEFF26"))
        assertEquals("FEF", SGXParsing.productCode("FEFM26"))
    }

    @Test
    fun nullForUnrecognisedSymbol() {
        assertNull(SGXParsing.productCode("X"))
        assertNull(SGXParsing.productCode(""))
    }

    @Test
    fun buildsSpecFromDatabase() {
        val spec = SGXParsing.parseSpec("CNF26")
        assertEquals("CNF26", spec.symbol)
        assertDec("2.5", spec.minStep)
        assertDec("2.5", spec.stepPrice)
        assertDec("0.50", spec.exchangeFeePerSide)
        assertDec("1500", spec.initialMargin)
    }

    @Test
    fun unknownSymbolThrows() {
        assertFailsWith<ExchangeError.InstrumentNotFound> { SGXParsing.parseSpec("ZZF26") }
    }

    /** Month ends Tue Mar 31 (last biz day); the second-last is Mon Mar 30. */
    @Test
    fun secondLastBusinessDay() {
        assertEquals(day(SINGAPORE, 2026, 3, 30), SGXParsing.expirationDate(SGXExpirationRule.SECOND_LAST_BUSINESS_DAY, "H", 2026))
    }

    @Test
    fun lastBusinessDay() {
        assertEquals(day(SINGAPORE, 2026, 3, 31), SGXParsing.expirationDate(SGXExpirationRule.LAST_BUSINESS_DAY, "H", 2026))
    }

    @Test
    fun dayBeforeSecondFriday() {
        assertEquals(day(SINGAPORE, 2026, 3, 12), SGXParsing.expirationDate(SGXExpirationRule.DAY_BEFORE_SECOND_FRIDAY, "H", 2026))
        assertEquals(day(SINGAPORE, 2026, 6, 11), SGXParsing.expirationDate(SGXExpirationRule.DAY_BEFORE_SECOND_FRIDAY, "M", 2026))
    }

    @Test
    fun generatesContractsAllInTheFuture() {
        assertTrue(contracts.isNotEmpty())
        assertTrue(contracts.all { (it.expiration ?: Instant.MAX) >= ref })
    }

    @Test
    fun eachFamilyIsCovered() {
        assertEquals(SGXParsing.supportedCodes.toSet(), contracts.map { it.family }.toSet())
    }

    @Test
    fun contractCountsBySchedule() {
        assertEquals(12, contracts.count { it.family == "CN" })
        assertEquals(8, contracts.count { it.family == "NK" })
        assertEquals(12, contracts.count { it.family == "FEF" })
        assertTrue(contracts.filter { it.family == "NK" }.all { it.symbol[2] in "HMUZ" })
    }

    @Test
    fun contractsAreSorted() = assertSortedByExpiration(contracts)

    @Test
    fun symbolsRoundTripThroughProductCode() {
        contracts.forEach { assertEquals(it.family, SGXParsing.productCode(it.symbol)) }
    }

    @Test
    fun frontContractIsTheEarliest() {
        val cn = contracts.filter { it.family == "CN" }
        assertEquals(cn.mapNotNull { it.expiration }.min(), InstrumentSelection.frontContract(cn, "CN", ref)?.expiration)
    }
}
