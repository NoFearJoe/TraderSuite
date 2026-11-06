package com.mesterra.tradersuite.exchange

import com.mesterra.tradersuite.core.bonds.BondCashFlow
import com.mesterra.tradersuite.core.bonds.BondMath
import com.mesterra.tradersuite.core.options.OptionPositionSizing
import com.mesterra.tradersuite.core.options.OptionType
import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private fun date(s: String): Instant = assertNotNull(MoexParsing.parseDate(s))

class MoexParsingTest {
    // Sample ISS payload (numbers chosen to be exact; values are illustrative).
    private val sample = iss(
        """
        {
          "securities": {
            "columns": ["SECID","SHORTNAME","ASSETCODE","LASTTRADEDATE","MINSTEP","STEPPRICE","INITIALMARGIN","BUYSELLFEE"],
            "data": [
              ["SiH6","Si-3.26","Si","2026-03-19",1,1,15000,1],
              ["SiM6","Si-6.26","Si","2026-06-18",1,1,15500,2],
              ["BRK6","BR-5.26","BR","2026-04-30",1,7,12000,3]
            ]
          }
        }
        """,
    )

    @Test
    fun parsesInstruments() {
        val instruments = MoexParsing.parseInstruments(sample)
        assertEquals(3, instruments.size)
        assertEquals("SiH6", instruments.first().symbol)
        assertEquals("Si", instruments.first().family)
        assertTrue(instruments.none { it.isPerpetual })
    }

    @Test
    fun parsesSpecWithMarginAndFee() {
        val spec = MoexParsing.parseSpec(sample, "SiM6")
        assertDec("1", spec.minStep)
        assertDec("1", spec.stepPrice)
        assertDec("15500", spec.initialMargin)
        assertDec("2", spec.exchangeFeePerSide)
    }

    @Test
    fun missingRequiredFieldsThrows() {
        val bad = iss("""{ "securities": { "columns": ["SECID"], "data": [["SiM6"]] } }""")
        assertFailsWith<ExchangeError> { MoexParsing.parseSpec(bad, "SiM6") }
    }

    @Test
    fun frontContractIsNearestNonExpired() {
        val instruments = MoexParsing.parseInstruments(sample)
        // SiH6 (2026-03-19) already expired; SiM6 (2026-06-18) is the front.
        val front = MoexParsing.frontContract(instruments, "Si", date("2026-06-14"))
        assertEquals("SiM6", front?.symbol)
    }

    @Test
    fun dateParsing() {
        assertNotNull(MoexParsing.parseDate("2026-06-18"))
        assertNull(MoexParsing.parseDate("nope"))
        // Stricter than Swift's Calendar, which would roll these into some other date.
        assertNull(MoexParsing.parseDate("0000-00-00"))
        assertNull(MoexParsing.parseDate("2026-02-31"))
    }

    @Test
    fun datesAreMoscowMidnights() {
        assertEquals(Instant.parse("2026-06-17T21:00:00Z"), MoexParsing.parseDate("2026-06-18"))
    }

    @Test
    fun numbersKeepTheirExactJsonText() {
        val document = iss("""{ "b": { "columns": ["V","S","N","T"], "data": [[0.1234567890123456789, "7.5", null, true]] } }""")
        val row = document.getValue("b").rows().single()
        assertDec("0.1234567890123456789", row["V"]?.decimalValue)
        assertDec("7.5", row["S"]?.decimalValue) // a number ISS returned as a string
        assertEquals(ISSValue.Null, row["N"])
        assertEquals(ISSValue.Bool(true), row["T"])
        assertNull(row["MISSING"])
    }
}

class MoexBondParsingTest {
    // Shaped like the real ISS stock/bonds `securities` block: one row per trading board (hence the
    // duplicate SECID), "0000-00-00" for "no date".
    private val bonds = iss(
        """
        {
          "securities": {
            "columns": ["SECID","ISIN","SHORTNAME","FACEVALUE","FACEUNIT","COUPONVALUE","COUPONPERCENT","COUPONPERIOD","NEXTCOUPON","MATDATE","OFFERDATE","BUYBACKPRICE","ACCRUEDINT","LISTLEVEL","SECTYPE"],
            "data": [
              ["SU26238RMFS4","RU000A1038V6","ОФЗ 26238",1000,"SUR",35.4,7.1,182,"2026-12-02","2041-05-15","0000-00-00",null,17.7,1,"3"],
              ["SU26238RMFS4","RU000A1038V6","ОФЗ 26238",1000,"SUR",35.4,7.1,182,"2026-12-02","2041-05-15","0000-00-00",null,17.7,1,"3"],
              ["RU000A105EX7","RU000A105EX7","Корп БО-01",1000,"SUR",45.2,9.0,91,"2026-08-10","2028-08-10","2026-08-10",1000,5.2,3,"8"],
              [null,"RU0","broken",1000,"SUR",null,null,null,null,null,null,null,null,null,null],
              ["NOFACE","RU1","no face value",null,"SUR",null,null,null,null,null,null,null,null,null,null]
            ]
          }
        }
        """,
    )

    // Shaped like `securities/{secid}/bondization`: lowercase columns, a floater coupon whose value
    // is not yet determined (nulls).
    private val bondization = iss(
        """
        {
          "coupons": {
            "columns": ["isin","coupondate","value","value_rub"],
            "data": [
              ["RU000A1038V6","2026-12-02",35.4,35.4],
              ["RU000A1038V6","2027-06-02",null,null],
              ["RU000A1038V6","0000-00-00",35.4,35.4]
            ]
          },
          "amortizations": {
            "columns": ["isin","amortdate","value","value_rub"],
            "data": [["RU000A1038V6","2041-05-15",1000,1000]]
          }
        }
        """,
    )

    @Test
    fun parsesBondsDeduplicatingBoardRowsAndSkippingBrokenOnes() {
        val parsed = MoexBondParsing.parseBonds(bonds)
        assertEquals(2, parsed.size)
        val ofz = parsed.first()
        assertEquals("SU26238RMFS4", ofz.symbol)
        assertEquals("RU000A1038V6", ofz.isin)
        assertEquals("ОФЗ 26238", ofz.displayName)
        assertDec("1000", ofz.faceValue)
        assertEquals("RUB", ofz.currencyCode) // ISS's legacy "SUR" is normalized
        assertEquals(1, ofz.listingLevel)
        assertEquals(BondCategory.GOVERNMENT, ofz.category)
        assertDec("35.4", ofz.couponValue)
        assertDec("7.1", ofz.couponPercent)
        assertEquals(182, ofz.couponPeriodDays)
        assertEquals(date("2026-12-02"), ofz.nextCouponDate)
        assertEquals(date("2041-05-15"), ofz.maturityDate)
        assertNull(ofz.offerDate) // "0000-00-00"
        assertDec("17.7", ofz.accruedInterest)
    }

    @Test
    fun aBondWithAnOfferKeepsItsDateAndBuybackPrice() {
        val corporate = MoexBondParsing.parseBonds(bonds).last()
        assertEquals(date("2026-08-10"), corporate.offerDate)
        assertDec("1000", corporate.buybackPrice)
        assertEquals(3, corporate.listingLevel)
        assertEquals(BondCategory.CORPORATE, corporate.category)
    }

    @Test
    fun marketPricesMergeIntoTheSummaries() {
        val document = iss(
            """
            {
              "securities": {
                "columns": ["SECID","ISIN","SHORTNAME","FACEVALUE","FACEUNIT"],
                "data": [
                  ["SU26238RMFS4","RU000A1038V6","ОФЗ 26238",1000,"SUR"],
                  ["RU000A105EX7","RU000A105EX7","Корп БО-01",1000,"SUR"]
                ]
              },
              "marketdata": {
                "columns": ["SECID","LAST","MARKETPRICE","LASTTOPREVPRICE"],
                "data": [
                  ["SU26238RMFS4",54.7,54.5,0.12],
                  ["SU26238RMFS4",null,54.6,null],
                  ["RU000A105EX7",null,null,null]
                ]
              }
            }
            """,
        )
        val parsed = MoexBondParsing.parseBonds(document)
        val ofz = parsed.first { it.symbol == "SU26238RMFS4" }
        assertDec("54.7", ofz.lastPricePercent) // first priced row wins, LAST over MARKETPRICE
        assertDec("0.12", ofz.priceChangePercent)
        assertNull(parsed.first { it.symbol == "RU000A105EX7" }.lastPricePercent)
    }

    @Test
    fun secTypeCodesMapOntoCoarseCategories() {
        assertEquals(BondCategory.GOVERNMENT, MoexBondParsing.category("3"))
        assertEquals(BondCategory.REGIONAL, MoexBondParsing.category("4"))
        assertEquals(BondCategory.REGIONAL, MoexBondParsing.category("C"))
        assertEquals(BondCategory.CORPORATE, MoexBondParsing.category("6"))
        assertEquals(BondCategory.CORPORATE, MoexBondParsing.category("7"))
        assertEquals(BondCategory.CORPORATE, MoexBondParsing.category("8"))
        assertNull(MoexBondParsing.category("1"))
        assertNull(MoexBondParsing.category(null))
    }

    @Test
    fun undeterminedFloaterCouponsAreEstimatedFromLastKnownValue() {
        val page = MoexBondParsing.parseCashFlows(bondization)
        assertEquals(3, page.rowCount) // the raw page size drives pagination...
        assertEquals(3, page.flows.size) // ...dated flows survive: known + ESTIMATED + principal
        assertEquals(1, page.undeterminedCoupons)
        assertDec("35.4", page.lastKnownCouponValue)

        val estimated = page.flows.first { it.isEstimated }
        assertDec("35.4", estimated.amount)
        assertEquals(date("2027-06-02"), estimated.date)
        assertEquals(BondCashFlow.Kind.COUPON, estimated.kind)

        val coupon = page.flows.first { it.kind == BondCashFlow.Kind.COUPON }
        assertDec("35.4", coupon.amount)
        assertEquals(date("2026-12-02"), coupon.date)

        val principal = page.flows.first { it.kind == BondCashFlow.Kind.PRINCIPAL }
        assertDec("1000", principal.amount)
        assertEquals(date("2041-05-15"), principal.date)
    }

    @Test
    fun estimationSeedCarriesAcrossPages() {
        val onlyNulls = iss("""{ "coupons": { "columns": ["coupondate","value","value_rub"], "data": [["2027-01-01",null,null]] } }""")
        // First page of a floater with nothing known yet: no basis to estimate.
        val unseeded = MoexBondParsing.parseCashFlows(onlyNulls)
        assertTrue(unseeded.flows.isEmpty())
        assertEquals(1, unseeded.undeterminedCoupons)

        // A later page continues from the previous page's last known value.
        val seeded = MoexBondParsing.parseCashFlows(onlyNulls, previousKnownCouponValue = d("14"))
        assertEquals(true, seeded.flows.firstOrNull()?.isEstimated)
        assertDec("14", seeded.flows.first().amount)
    }

    @Test
    fun parsedFlowsFeedBondMathDirectly() {
        val page = MoexBondParsing.parseCashFlows(bondization)
        val ytm = BondMath.yieldToMaturity(d("550"), page.flows, date("2026-07-04"))
        assertTrue(ytm.signum() > 0)
    }

    @Test
    fun emptyDocumentParsesToNothing() {
        val empty = iss("{}")
        assertTrue(MoexBondParsing.parseBonds(empty).isEmpty())
        val page = MoexBondParsing.parseCashFlows(empty)
        assertTrue(page.flows.isEmpty())
        assertEquals(0, page.rowCount)
        assertEquals(0, page.undeterminedCoupons)
    }
}

class MoexOptionParsingTest {
    // Shaped like the real ISS futures/options `securities` block (margined options on AFLT futures).
    private val chain = iss(
        """
        {
          "securities": {
            "columns": ["SECID","SHORTNAME","OPTIONTYPE","STRIKE","UNDERLYINGASSET","ASSETCODE","LASTTRADEDATE","MINSTEP","STEPPRICE","IMBUY","IMNP","BUYSELLFEE","EXERCISEFEE"],
            "data": [
              ["AF1500BI6","AFLT-9.26M160926CA1500","C",1500.0,"AFU6","AFLT","2026-09-16",1.0,1.0,1002.02,1049.41,0.28,0.10],
              ["AF1500BU6","AFLT-9.26M160926PA1500","P",1500.0,"AFU6","AFLT","2026-09-16",1.0,1.0,0.98,105.87,0.02,0.10],
              ["BADTYPE","weird","X",1500.0,"AFU6","AFLT","2026-09-16",1.0,1.0,null,null,0,0],
              ["NOSTRIKE","no strike","C",null,"AFU6","AFLT","2026-09-16",1.0,1.0,null,null,0,0]
            ]
          }
        }
        """,
    )

    @Test
    fun parsesChainSkippingRowsWithoutTypeOrStrike() {
        val parsed = MoexOptionParsing.parseOptionChain(chain)
        assertEquals(2, parsed.size)
        val call = parsed.first()
        assertEquals("AF1500BI6", call.symbol)
        assertEquals(OptionType.CALL, call.type)
        assertDec("1500", call.strike)
        assertEquals("AFU6", call.underlyingSymbol)
        assertEquals("AFLT", call.underlyingFamily)
        assertEquals(date("2026-09-16"), call.expiration)
        assertDec("1", call.minStep)
        assertDec("1", call.stepPrice)
        assertDec("1002.02", call.marginBuy)
        assertDec("1049.41", call.marginSell)
        assertDec("0.28", call.exchangeFeePerSide)
        assertDec("0.10", call.exerciseFee)

        val put = parsed.last()
        assertEquals(OptionType.PUT, put.type)
        assertDec("0.98", put.marginBuy)
    }

    @Test
    fun parsedOptionsFeedTheCoreCalculators() {
        val call = MoexOptionParsing.parseOptionChain(chain).first { it.type == OptionType.CALL }
        // Size a purchase of this option using its exchange margin and fee.
        val sizing = OptionPositionSizing.long(
            deposit = d("100000"),
            riskPercent = d("0.05"),
            premiumPerContract = d("2006"),
            commissionRoundTripPerContract = (call.exchangeFeePerSide + call.exerciseFee) * d("2"),
            marginPerContract = assertNotNull(call.marginBuy),
        )
        assertEquals(2, sizing.lotsByRisk)
        assertEquals(2, sizing.recommendedLots)
    }

    @Test
    fun emptyDocumentParsesToEmptyChain() {
        assertTrue(MoexOptionParsing.parseOptionChain(iss("{}")).isEmpty())
    }

    // Shaped like the real single-security FORTS document (verified live 2026-07-06): marketdata
    // carries LAST, securities the settlement prices.
    @Test
    fun underlyingPricePrefersLiveLastOverSettlement() {
        val document = iss(
            """
            {
              "securities": { "columns": ["SECID","LASTSETTLEPRICE","PREVSETTLEPRICE"], "data": [["SiU6", 79134, 79130]] },
              "marketdata": { "columns": ["SECID","LAST"], "data": [["SiU6", 78104]] }
            }
            """,
        )
        assertDec("78104", MoexOptionParsing.parseUnderlyingPrice(document))
    }

    @Test
    fun aNullLastFallsBackToSettlement() {
        val document = iss(
            """
            {
              "securities": { "columns": ["SECID","LASTSETTLEPRICE","PREVSETTLEPRICE"], "data": [["SiU6", null, 79130]] },
              "marketdata": { "columns": ["SECID","LAST"], "data": [["SiU6", null]] }
            }
            """,
        )
        assertDec("79130", MoexOptionParsing.parseUnderlyingPrice(document))
    }

    @Test
    fun noPriceAnywhereParsesToNull() {
        assertNull(MoexOptionParsing.parseUnderlyingPrice(iss("{}")))
    }

    // Premium-style options sit on SPOT underlyings; those documents use CURRENTVALUE (indices) or
    // PREVPRICE (shares/currency) instead.
    @Test
    fun anIndexDocumentReadsCurrentValue() {
        val document = iss(
            """
            {
              "securities": { "columns": ["SECID","BOARDID"], "data": [["IMOEX", "SNDX"]] },
              "marketdata": { "columns": ["SECID","BOARDID","CURRENTVALUE"], "data": [["IMOEX", "SNDX", 2189.6]] }
            }
            """,
        )
        assertDec("2189.6", MoexOptionParsing.parseUnderlyingPrice(document))
    }

    @Test
    fun aSpotDocumentSkipsNullRowsAndFallsBackToPrevPrice() {
        val document = iss(
            """
            {
              "securities": {
                "columns": ["SECID","BOARDID","PREVPRICE"],
                "data": [["USD000UTSTOM", "LICU", null], ["USD000UTSTOM", "CETS", 78.32]]
              },
              "marketdata": { "columns": ["SECID","BOARDID","LAST"], "data": [["USD000UTSTOM", "LICU", null]] }
            }
            """,
        )
        assertDec("78.32", MoexOptionParsing.parseUnderlyingPrice(document))
    }

    private fun option(symbol: String, family: String, expiration: Instant) = OptionSummary(
        symbol = symbol, displayName = symbol, type = OptionType.CALL, strike = d("100"),
        underlyingSymbol = family, underlyingFamily = family, expiration = expiration,
        minStep = d("1"), stepPrice = d("1"), marginBuy = null, marginSell = null,
        exchangeFeePerSide = d("0"), exerciseFee = d("0"),
    )

    @Test
    fun boardGroupsFamiliesByOptionCountWithNearestLiveSeries() {
        val now = Instant.ofEpochSecond(1_780_000_000)
        val past = Instant.ofEpochSecond(1_770_000_000)
        val near = Instant.ofEpochSecond(1_790_000_000)
        val far = Instant.ofEpochSecond(1_800_000_000)
        val underlyings = MoexOptionParsing.underlyings(
            listOf(
                option("SI1", "Si", near),
                option("SI2", "Si", far),
                option("SI0", "Si", past),
                option("RI1", "RTS", far),
            ),
            now,
        )
        assertEquals(listOf("Si", "RTS"), underlyings.map { it.family })
        assertEquals(3, underlyings[0].optionCount)
        assertEquals(3, underlyings[0].expirationCount)
        assertEquals(near, underlyings[0].nearestExpiration) // the past series is skipped
        assertEquals(1, underlyings[1].optionCount)
    }

    @Test
    fun equalCountsOrderByFamilyCode() {
        val at = Instant.ofEpochSecond(1_790_000_000)
        val underlyings = MoexOptionParsing.underlyings(
            listOf(option("B", "B", at), option("A", "A", at)),
            Instant.ofEpochSecond(1_780_000_000),
        )
        assertFalse(underlyings.first().family == "B")
    }
}
