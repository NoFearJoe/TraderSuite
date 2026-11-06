package com.mesterra.tradersuite.exchange

import com.mesterra.tradersuite.core.bonds.BondCashFlow
import com.mesterra.tradersuite.core.over
import java.math.BigDecimal
import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.builtins.ListSerializer

class TreasuryParsingTest {
    private fun record(
        cusip: String = "91282CQQ7",
        type: String = "Note",
        rate: String? = "4.375000",
        maturity: String? = "2036-05-15T00:00:00",
        dated: String? = "2026-05-15T00:00:00",
        issue: String? = "2026-05-15T00:00:00",
        tips: String = "No",
    ) = TDSecurityRecord(cusip, type, rate, maturity, dated, issue, tips)

    private fun date(s: String): Instant = assertNotNull(TreasuryParsing.parseDate(s))
    private val now = date("2026-08-15T00:00:00")

    @Test
    fun reopeningsDedupeByCusipAndMaturedAndTipsDrop() {
        val records = listOf(
            record(issue = "2026-05-15T00:00:00"),
            record(issue = "2026-07-15T00:00:00"), // reopening, newer
            record(cusip = "MATURED", maturity = "2026-05-15T00:00:00"), // in the past
            record(cusip = "LINKER", tips = "Yes"), // inflation-linked
            record(cusip = "NORATE", rate = ""), // no fixed coupon
            record(
                cusip = "912810TX1", type = "Bond", rate = "4.750000",
                maturity = "2054-11-15T00:00:00", dated = "2024-11-15T00:00:00", issue = "2024-11-15T00:00:00",
            ),
        )
        // Maturity ascending.
        assertEquals(listOf("91282CQQ7", "912810TX1"), TreasuryParsing.summaries(records, now).map { it.symbol })
    }

    @Test
    fun aNoteMapsToASemiannualGovernmentBondOnFace100Usd() {
        val summary = TreasuryParsing.summaries(listOf(record()), now).single()
        assertEquals("T-Note 4.375% · 05/2036", summary.displayName)
        assertDec("100", summary.faceValue)
        assertEquals("USD", summary.currencyCode)
        assertDec("4.375", summary.couponPercent)
        assertDec("2.1875", summary.couponValue)
        assertEquals(182, summary.couponPeriodDays)
        assertEquals(BondCategory.GOVERNMENT, summary.category)
        assertNull(summary.listingLevel)
        assertNull(summary.isin)
        assertEquals(date("2026-11-15T00:00:00"), summary.nextCouponDate)
        assertNull(summary.offerDate)
    }

    @Test
    fun scheduleIs20SemiannualCouponsPlusPrincipal() {
        val schedule = TreasuryParsing.schedule(date("2036-05-15T00:00:00"), date("2026-05-15T00:00:00"), d("4.375"))
        val coupons = schedule.flows.filter { it.kind == BondCashFlow.Kind.COUPON }
        val principal = schedule.flows.filter { it.kind == BondCashFlow.Kind.PRINCIPAL }
        assertEquals(20, coupons.size)
        assertEquals(date("2026-11-15T00:00:00"), coupons.first().date)
        assertEquals(date("2036-05-15T00:00:00"), coupons.last().date)
        coupons.forEach { assertDec("2.1875", it.amount) }
        assertEquals(1, principal.size)
        assertDec("100", principal[0].amount)
        assertEquals(date("2036-05-15T00:00:00"), principal[0].date)
        assertFalse(schedule.hasUndeterminedCoupons)
    }

    @Test
    fun aMonthEndMaturityPaysOnMonthEndsWithoutDrifting() {
        fun coupons(maturity: String, dated: String) =
            TreasuryParsing.schedule(date("${maturity}T00:00:00"), date("${dated}T00:00:00"), d("4")).flows
                .filter { it.kind == BondCashFlow.Kind.COUPON }.map { it.date }
        fun dates(vararg days: String) = days.map { date("${it}T00:00:00") }

        assertEquals(dates("2027-02-28", "2027-08-31", "2028-02-29", "2028-08-31"), coupons("2028-08-31", "2026-08-31"))
        assertEquals(dates("2026-10-31", "2027-04-30", "2027-10-31", "2028-04-30"), coupons("2028-04-30", "2026-04-30"))
        // A short month's last day is a month end too.
        assertEquals(dates("2026-08-31", "2027-02-28"), coupons("2027-02-28", "2026-02-28"))
    }

    @Test
    fun aNonMonthEndDaySurvivesAShortMonthInsteadOfStickingToIt() {
        val coupons = TreasuryParsing.schedule(date("2028-08-30T00:00:00"), date("2027-08-30T00:00:00"), d("4")).flows
            .filter { it.kind == BondCashFlow.Kind.COUPON }.map { it.date }
        assertEquals(listOf(date("2028-02-29T00:00:00"), date("2028-08-30T00:00:00")), coupons)
    }

    /** Period 2027-04-30 -> 2027-10-31 is 184 days; 31 elapsed by May 31. */
    @Test
    fun accruedInterestRunsOverTheRealMonthEndPeriod() {
        val note = record(maturity = "2028-04-30T00:00:00", dated = "2026-04-30T00:00:00")
        val summary = TreasuryParsing.summaries(listOf(note), date("2027-05-31T00:00:00")).single()
        assertDec(((d("2.1875") * d("31")) over d("184")).toPlainString(), summary.accruedInterest)
    }

    /** 2026-05-15 -> 2026-11-15 is 184 days; 92 elapsed by Aug 15: half of the 2.1875 coupon. */
    @Test
    fun accruedInterestIsTheElapsedFractionOfTheRunningCoupon() {
        assertDec("1.09375", TreasuryParsing.summaries(listOf(record()), now).single().accruedInterest)
    }

    /** The period crosses both DST transitions; whole calendar days keep the fraction exact. */
    @Test
    fun accruedInterestCountsCalendarDaysAcrossDst() {
        val summary = TreasuryParsing.summaries(listOf(record()), date("2026-11-14T00:00:00")).single()
        // 183 of 184 days into the 2026-05-15 -> 2026-11-15 coupon.
        assertDec((d("2.1875") * d("183") over d("184")).toPlainString(), summary.accruedInterest)
    }
}

class GermanBondParsingTest {
    private fun doc(
        isin: String? = "DE0001102341",
        name: String? = "DBR 2 1/2 08/15/46",
        maturity: String? = "2046-08-15T00:00:00Z",
        rate: BigDecimal? = d("2.5"),
        published: String? = "2026-07-01T00:00:00.000Z",
    ) = FIRDSBondDoc(isin, name, maturity, rate, published)

    private fun date(s: String): Instant = assertNotNull(GermanBondParsing.parseDate(s))
    private val now = date("2026-07-07T00:00:00Z")

    @Test
    fun venueDuplicatesDedupeAndStripsLinkersAndBillsDrop() {
        val docs = listOf(
            doc(published = "2026-06-01T00:00:00.000Z"),
            doc(name = "BUND DEUTSCHLAN/ DBR 2.5", published = "2026-07-01T00:00:00.000Z"),
            doc(isin = "MATURED", maturity = "2026-01-01T00:00:00Z"),
            doc(isin = "STRIP1", name = "DBRR 0 08/15/46 BOND"),
            doc(isin = "STRIP2", name = "Bundesrep.Deutschland Anl.v.24 (15.08.54)o.Zinssch."),
            doc(isin = "STRIP3", name = "Bundesrep.Deutschland Kupons per 15.5.2047"),
            doc(isin = "LINKER", name = "DBRi 0.1 04/15/33"),
            doc(isin = "BILL", name = "BUBILL 15.10.26"),
            doc(isin = "BILL2", name = "Bundesrep.Deutschland Unv.Schatz.A.25/08 f.15.07.26"),
            doc(isin = "DE000BU22064", name = "BKO 2.7 09/26", maturity = "2026-09-10T00:00:00Z", rate = d("2.7")),
        )
        // Maturity ascending.
        assertEquals(listOf("DE000BU22064", "DE0001102341"), GermanBondParsing.summaries(docs, now).map { it.symbol })
    }

    /** Names and rates as the live feed carries them (2026-11-04). */
    @Test
    fun onlyPlainFederalBondsPassJudgedByNameAndCoupon() {
        listOf(
            "DBR 2.500 15/08/46" to "2.5", "DBR 0 15/08/30 G" to "0", "OBL 0 16/04/27 #185" to "0",
            "BKO 3 12/13/28" to "3", "DBR 3.4 05/15/47 BOND" to "3.4",
            "Bund 41" to "2.6", "Bundesrep.Deutschland Bundesobl.Ser.187 v.2022(27)" to "1.3",
        ).forEach { (name, rate) -> assertTrue(GermanBondParsing.isPlainFederalBond(name, d(rate)), name) }
        listOf(
            "DEGV  IO Str 01/04/27" to "0", "DEGV  PO Str 08/15/27" to "0", "Bund STRIP 27" to "0",
            "BUND Strip 27" to "0", "Bund Kapitalstrip 40" to "0", "Bundesrepublik Deutschland  Bond" to "0",
            "NRW 2 1/8 05/26/28" to "2.125", "NRW  5/25/27 (URegS,FRN)" to "0",
            "Kreditanstalt Fur Wiederaufbau62028-12-07USD" to "6",
            "Thuga Holding GmbH & Co.KGaA  Nachr.Anl.v.13(18/unb.)" to "4.5",
            "hkw Personalkonzepte GmbH Anleihe v.2011(2012/2016)" to "8.25",
            "DBRi 0.1 04/15/33" to "0.1", "BUBILL 0 11/24/21" to "0",
        ).forEach { (name, rate) -> assertFalse(GermanBondParsing.isPlainFederalBond(name, d(rate)), name) }
    }

    @Test
    fun aBundMapsToAnAnnualCouponEurGovernmentBondOnFace100() {
        val summary = GermanBondParsing.summaries(listOf(doc()), now).single()
        assertEquals("Bund 2.5% · 08/2046", summary.displayName)
        assertEquals("DE0001102341", summary.isin)
        assertDec("100", summary.faceValue)
        assertEquals("EUR", summary.currencyCode)
        assertDec("2.5", summary.couponPercent)
        assertDec("2.5", summary.couponValue)
        assertEquals(365, summary.couponPeriodDays)
        assertEquals(BondCategory.GOVERNMENT, summary.category)
        assertEquals(date("2026-08-15T00:00:00Z"), summary.nextCouponDate)
    }

    @Test
    fun boblAndSchatzGetTheirOwnDisplayNames() {
        val bobl = doc(
            isin = "DE0001030740", name = "Bundesrep.Deutschland Bundesobl.Ser.187 v.2022(27)",
            maturity = "2027-10-15T00:00:00Z", rate = d("1.3"),
        )
        assertEquals("Bobl 1.3% · 10/2027", GermanBondParsing.summaries(listOf(bobl), now).single().displayName)
        val schatz = doc(isin = "DE000BU22064", name = "BKO 2.7 09/26", maturity = "2026-09-10T00:00:00Z", rate = d("2.7"))
        assertEquals("Schatz 2.7% · 09/2026", GermanBondParsing.summaries(listOf(schatz), now).single().displayName)
    }

    @Test
    fun schedulePaysOneAnnualCouponOnTheMaturityAnniversary() {
        val schedule = GermanBondParsing.schedule(date("2046-08-15T00:00:00Z"), d("2.5"), now)
        val coupons = schedule.flows.filter { it.kind == BondCashFlow.Kind.COUPON }
        // Reaches ~400 days back: the 2025-08-15 coupon anchors НКД.
        assertEquals(date("2025-08-15T00:00:00Z"), coupons.first().date)
        assertEquals(date("2046-08-15T00:00:00Z"), coupons.last().date)
        assertEquals(22, coupons.size)
        coupons.forEach { assertDec("2.5", it.amount) }
        val principal = schedule.flows.filter { it.kind == BondCashFlow.Kind.PRINCIPAL }
        assertEquals(1, principal.size)
        assertDec("100", principal[0].amount)
    }

    @Test
    fun aZeroCouponBundIsJustThePrincipalWithZeroAccrued() {
        val zero = doc(isin = "DE0001102572", name = "DBR 0 15/08/52", maturity = "2052-08-15T00:00:00Z", rate = d("0"))
        val summary = GermanBondParsing.summaries(listOf(zero), now).single()
        assertNull(summary.couponValue)
        assertDec("0", summary.couponPercent)
        assertNull(summary.nextCouponDate)
        assertDec("0", summary.accruedInterest)

        val flows = GermanBondParsing.schedule(date("2052-08-15T00:00:00Z"), d("0"), now).flows
        assertEquals(BondCashFlow.Kind.PRINCIPAL, flows.single().kind)
    }

    /** Period 2025-08-15 -> 2026-08-15 is 365 days; 326 elapsed by Jul 7. */
    @Test
    fun accruedInterestIsTheElapsedFractionOfTheAnnualCoupon() {
        val expected = (d("2.5") * d("326")) over d("365")
        assertDec(expected.toPlainString(), GermanBondParsing.summaries(listOf(doc()), now).single().accruedInterest)
    }

    @Test
    fun docsDecodeTheRateFromANumberOrAString() {
        val docs = ExchangeJson.decodeFromString(
            ListSerializer(FIRDSBondDocSerializer),
            """
            [
              {"isin":"DE0001102341","gnr_full_name":"DBR 2 1/2 08/15/46",
               "bnd_maturity_date":"2046-08-15T00:00:00Z","bnd_fixed_rate":2.5,
               "publication_date":"2026-07-01T00:00:00.000Z"},
              {"isin":"DE000BU22064","gnr_full_name":"BKO 2.7 09/26",
               "bnd_maturity_date":"2026-09-10T00:00:00Z","bnd_fixed_rate":"2.7",
               "publication_date":"2026-07-01T00:00:00.000Z"},
              {"isin":"BROKEN","bnd_fixed_rate":["weird"]},
              {"isin":12345,"gnr_full_name":null}
            ]
            """,
        )
        assertDec("2.5", docs[0].fixedRate)
        assertDec("2.7", docs[1].fixedRate)
        assertNull(docs[2].fixedRate) // malformed field, doc survives
        assertNull(docs[3].isin)

        val summaries = GermanBondParsing.summaries(docs, now)
        assertEquals(listOf("DE000BU22064", "DE0001102341"), summaries.map { it.symbol })
        assertDec("2.7", summaries[0].couponPercent)
    }

    @Test
    fun pricesLatestCleanWinsHolidaysSkipChangeIsRelative() {
        val csv = """
            ${'﻿'}DATAFLOW;BBK_STD_FREQ;BBK_SEIS_ITEM;BBK_STD_CURRENCY;BBK_SEIS_SECURITY_CLASS;BBK_SEIS_ISIN;BBK_SEIS_RATING;TIME_PERIOD;OBS_VALUE
            BBK:BBSSY(1.0);D;KCP;EUR;A607;DE0001102341;A;2026-07-03;86.830
            BBK:BBSSY(1.0);D;KCP;EUR;A607;DE0001102341;A;2026-07-04;.
            BBK:BBSSY(1.0);D;KCP;EUR;A607;DE0001102341;A;2026-07-06;86.780
            BBK:BBSSY(1.0);D;KCP;EUR;A607;DE0001102341;A;2026-07-07;86.170
            BBK:BBSSY(1.0);D;KDP;EUR;A607;DE0001102341;A;2026-07-07;88.4166
            BBK:BBSSY(1.0);D;KCP;EUR;A610;DE000BU22064;A;2026-07-07;100.071
        """.trimIndent()
        val prices = GermanBondParsing.parsePrices(csv)
        assertEquals(2, prices.size)
        val bund = prices.getValue("DE0001102341")
        assertDec("86.170", bund.percent)
        // (86.170 − 86.780) / 86.780 × 100 ≈ −0.703%.
        assertTrue((assertNotNull(bund.changePercent) - d("-0.7030")).abs() < d("0.001"))
        assertNull(prices.getValue("DE000BU22064").changePercent) // single observation
    }

    @Test
    fun csvWithWindowsLineEndingsAndNoKnownColumns() {
        val csv = "BBK_SEIS_ITEM;BBK_SEIS_ISIN;TIME_PERIOD;OBS_VALUE\r\nKCP;DE1;2026-07-07;100.5\r\n"
        assertDec("100.5", GermanBondParsing.parsePrices(csv).getValue("DE1").percent)
        assertTrue(GermanBondParsing.parsePrices("").isEmpty())
        assertTrue(GermanBondParsing.parsePrices("A;B\n1;2").isEmpty())
    }
}
