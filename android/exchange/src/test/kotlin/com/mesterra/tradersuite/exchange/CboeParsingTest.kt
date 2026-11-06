package com.mesterra.tradersuite.exchange

import com.mesterra.tradersuite.core.options.OptionType
import com.mesterra.tradersuite.core.over
import java.time.LocalDate
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class CboeParsingTest {
    private fun expirationDay(occ: CboeParsing.OCCSymbol): LocalDate = occ.expiration.atZone(CboeParsing.zone).toLocalDate()

    @Test
    fun occSymbolsParseFromTheEnd() {
        val spx = assertNotNull(CboeParsing.parseOCC("SPX260717C04575000"))
        assertEquals("SPX", spx.root)
        assertEquals(OptionType.CALL, spx.type)
        assertDec("4575", spx.strike)
        assertEquals(LocalDate.of(2026, 7, 17), expirationDay(spx))

        // Weekly root + fractional strike (SPXW, put, 200.500).
        val weekly = assertNotNull(CboeParsing.parseOCC("SPXW261218P00200500"))
        assertEquals("SPXW", weekly.root)
        assertEquals(OptionType.PUT, weekly.type)
        assertDec("200.5", weekly.strike)
        assertEquals(LocalDate.of(2026, 12, 18), expirationDay(weekly))

        assertNull(CboeParsing.parseOCC("GARBAGE"))
        assertNull(CboeParsing.parseOCC("SPX260717X04575000")) // bad type
        assertNull(CboeParsing.parseOCC("SPX261317C04575000")) // month 13
    }

    @Test
    fun aChainMapsToPremiumStyleSummariesWithA100xPointValue() {
        val document = CboeChainDocument(
            CboeChainDocument.Payload(
                listOf(
                    CboeOptionRow("SPX260717C04575000", d("2917.6"), d("2925.3"), d("0")),
                    CboeOptionRow("SPX260717P04575000", d("0"), d("0"), d("1.35")),
                    CboeOptionRow("BROKEN", d("1"), d("2"), null),
                ),
            ),
        )
        val summaries = CboeParsing.summaries("_SPX", document)
        assertEquals(2, summaries.size) // the unparseable row drops

        val call = summaries[0]
        assertEquals("_SPX", call.underlyingFamily)
        assertEquals("_SPX", call.underlyingSymbol)
        assertEquals("SPX 4575 C · 2026-07-17", call.displayName)
        // minStep 0.01 / stepPrice 1 -> point value (stepPrice/minStep) = 100.
        assertDec("100", call.stepPrice over call.minStep)
        assertNull(call.marginBuy) // premium-style: no margins
        assertNull(call.marginSell)
        assertDec("2921.45", call.referencePremium) // bid/ask mid

        assertDec("1.35", summaries[1].referencePremium) // no bid/ask: the last trade
    }

    @Test
    fun curatedBoardKeepsTheFeedPrefix() {
        val board = CboeParsing.curatedUnderlyings
        assertTrue(board.isNotEmpty())
        assertEquals("_SPX", board.first().family)
        assertTrue(board.all { it.optionCount == null }) // counts load with the chain
    }

    @Test
    fun aMalformedQuoteCellLosesOnlyItsOwnValue() {
        val document = ExchangeJson.decodeFromString<CboeChainDocument>(
            """
            {"data":{"current_price":7503.85,"options":[
              {"option":"SPX260717C04575000","bid":"oops","ask":[1],"last_trade_price":1.5,"volume":10},
              {"option":"SPX260717P04575000","bid":null,"ask":"2.5"}
            ]}}
            """,
        )
        val rows = document.data.options
        assertNull(rows[0].bid)
        assertNull(rows[0].ask)
        assertDec("1.5", rows[0].lastTradePrice)
        assertNull(rows[1].bid)
        assertDec("2.5", rows[1].ask)
    }
}
