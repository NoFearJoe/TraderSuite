package com.mesterra.tradersuite.exchange

import com.mesterra.tradersuite.core.ContractSpec
import com.mesterra.tradersuite.core.bonds.YieldCompounding
import java.time.Duration
import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.test.runTest
import okhttp3.HttpUrl.Companion.toHttpUrl

/** Answers by URL; records every request. */
private class FakeTransport(private val respond: (url: String, attempt: Int) -> HttpResponse) : HttpTransport {
    val requests = ArrayList<String>()
    val headers = ArrayList<Map<String, String>>()

    override suspend fun get(url: String, headers: Map<String, String>): HttpResponse {
        requests += url
        this.headers += headers
        return respond(url, requests.size)
    }
}

private fun ok(body: String) = HttpResponse(200, body)

/** Adapter over a fixed list, relying on the interface's default front-contract resolution. */
private class ListAdapter(private val instruments: List<InstrumentSummary>) : ExchangeAdapter {
    override val exchangeID = ExchangeID.MOEX
    override suspend fun fetchInstruments() = instruments
    override suspend fun fetchSpec(symbol: String) = ContractSpec(symbol, d("1"), d("1"), d("1"))
}

class FrontInstrumentTest {
    private val moscow = "Europe/Moscow"
    private val adapter = ListAdapter(
        listOf(
            InstrumentSummary("SiM6", "Si", "Si-6.26", false, day(moscow, 2026, 6, 18)),
            InstrumentSummary("SiU6", "Si", "Si-9.26", false, day(moscow, 2026, 9, 18)),
            InstrumentSummary("RIU6", "RTS", "RTS-9.26", false, day(moscow, 2026, 9, 18)),
        ),
    )

    @Test
    fun picksTheNearestNonExpiredContract() = runTest {
        assertEquals("SiM6", adapter.frontInstrument("Si", day(moscow, 2026, 6, 14)).symbol)
    }

    @Test
    fun skipsAnExpiredFrontAndRollsToTheNext() = runTest {
        assertEquals("SiU6", adapter.frontInstrument("Si", day(moscow, 2026, 6, 19)).symbol)
    }

    @Test
    fun unknownFamilyThrows() = runTest {
        val error = assertFailsWith<ExchangeError.InstrumentNotFound> { adapter.frontInstrument("ZZ", day(moscow, 2026, 6, 14)) }
        assertEquals(ExchangeError.InstrumentNotFound("ZZ"), error)
    }

    @Test
    fun perpetualsNeverRoll() {
        val perpetual = InstrumentSummary("BTCUSDT", "BTC", "BTC perp", true, null)
        assertNull(InstrumentSelection.frontContract(listOf(perpetual), "BTC", Instant.EPOCH))
    }
}

class ExchangeRegistryTest {
    @Test
    fun registerAndResolve() {
        val registry = ExchangeRegistry()
        registry.register(MoexAdapter())
        assertEquals(ExchangeID.MOEX, registry.adapter(ExchangeID.MOEX)?.exchangeID)
        assertEquals(listOf(ExchangeID.MOEX), registry.registeredExchanges)
        assertNull(registry.adapter(ExchangeID.SGX))
    }

    @Test
    fun capabilitiesFollowTheAdapters() {
        val registry = ExchangeRegistry(listOf(MoexAdapter(), CMEAdapter(), EurexAdapter(), SGXAdapter()))
        assertNotNull(registry.bondProvider(ExchangeID.MOEX))
        assertNotNull(registry.optionChainProvider(ExchangeID.MOEX))
        assertNotNull(registry.bondProvider(ExchangeID.CME))
        assertNotNull(registry.optionChainProvider(ExchangeID.CME))
        assertNotNull(registry.bondProvider(ExchangeID.EUREX))
        assertNull(registry.optionChainProvider(ExchangeID.EUREX))
        assertNull(registry.bondProvider(ExchangeID.SGX))
        assertNull(registry.optionChainProvider(ExchangeID.SGX))
    }

    @Test
    fun yieldConventionPerMarket() {
        val registry = ExchangeRegistry(listOf(MoexAdapter(), CMEAdapter(), EurexAdapter()))
        assertEquals(YieldCompounding.ANNUAL, registry.bondProvider(ExchangeID.MOEX)?.yieldCompounding)
        assertEquals(YieldCompounding.SEMIANNUAL, registry.bondProvider(ExchangeID.CME)?.yieldCompounding)
        assertEquals(YieldCompounding.ANNUAL, registry.bondProvider(ExchangeID.EUREX)?.yieldCompounding)
    }

    @Test
    fun generatedExpirationsAreMidnightsOfTheExchangesOwnZone() {
        val now = Instant.ofEpochSecond(1_780_000_000)
        val lists = mapOf(
            ExchangeID.CME to CMEParsing.generateActiveContracts(now).map { it.expiration },
            ExchangeID.EUREX to EurexParsing.generateActiveContracts(now).map { it.expiration },
            ExchangeID.SGX to SGXParsing.generateActiveContracts(now).map { it.expiration },
            ExchangeID.MOEX to listOf(MoexParsing.parseDate("2026-06-18")),
        )
        lists.forEach { (exchange, expirations) ->
            assertTrue(expirations.isNotEmpty())
            expirations.forEach { expiration ->
                assertEquals(0, assertNotNull(expiration).atZone(exchange.zone).toLocalTime().toSecondOfDay(), "$exchange")
            }
        }
    }

    @Test
    fun exchangeIdentity() {
        assertEquals("RUB", ExchangeID.MOEX.currencyCode)
        assertEquals(ExchangeID.EUREX, ExchangeID.fromRawValue("eurex"))
        assertNull(ExchangeID.fromRawValue("nyse"))
    }
}

class MoexAdapterTest {
    private fun adapter(transport: HttpTransport) = MoexAdapter(ISSClient(transport))

    private val bondization = "securities/X/bondization.json"

    private fun couponPage(count: Int, value: String): String {
        val rows = (1..count).joinToString(",") { """["2030-01-${it.toString().padStart(2, '0')}",$value,$value]""" }
        return """{"coupons":{"columns":["coupondate","value","value_rub"],"data":[$rows]}}"""
    }

    @Test
    fun schedulePagesUntilAShortPageAndCarriesTheEstimationSeed() = runTest {
        val transport = FakeTransport { _, attempt ->
            ok(
                when (attempt) {
                    1 -> {
                        // A full page of 100 rows: 28 dated days repeated is enough for the parser.
                        val rows = (1..100).joinToString(",") { """["2030-01-${(it % 28 + 1).toString().padStart(2, '0')}",14,14]""" }
                        """{"coupons":{"columns":["coupondate","value","value_rub"],"data":[$rows]}}"""
                    }
                    else -> couponPage(1, "null")
                },
            )
        }
        val schedule = adapter(transport).fetchBondSchedule("X")

        assertEquals(2, transport.requests.size)
        assertTrue(transport.requests.all { bondization in it })
        assertEquals("0", transport.requests[0].toHttpUrl().queryParameter("start"))
        assertEquals("100", transport.requests[1].toHttpUrl().queryParameter("start"))
        assertEquals(101, schedule.flows.size)
        assertTrue(schedule.hasUndeterminedCoupons)
        assertDec("14", schedule.flows.single { it.isEstimated }.amount)
        assertEquals(schedule.flows.map { it.date }.sorted(), schedule.flows.map { it.date })
    }

    @Test
    fun theOptionBoardIsFetchedOnceForUnderlyingsAndChains() = runTest {
        val transport = FakeTransport { _, _ ->
            ok(
                """{"securities":{"columns":["SECID","OPTIONTYPE","STRIKE","UNDERLYINGASSET","ASSETCODE"],
                "data":[["A","C",1,"SiU6","Si"],["B","P",1,"RIU6","RTS"]]}}""",
            )
        }
        val moex = adapter(transport)
        assertEquals(2, moex.fetchOptionUnderlyings().size)
        assertEquals(listOf("A"), moex.fetchOptionChain("Si").map { it.symbol })
        assertEquals(listOf("B"), moex.fetchOptionChain("RTS").map { it.symbol })
        assertEquals(1, transport.requests.size)
    }

    @Test
    fun underlyingPriceProbesMarketsAndSurvivesAFailingOne() = runTest {
        val transport = FakeTransport { url, _ ->
            when {
                "forts" in url -> HttpResponse(500, "")
                "TQBR" in url -> ok("""{"marketdata":{"columns":["SECID","LAST"],"data":[["SBER",null]]}}""")
                "CETS" in url -> ok("""{"marketdata":{"columns":["SECID","LAST"],"data":[["SBER",250.5]]}}""")
                else -> error("must stop at the first market with a price: $url")
            }
        }
        assertDec("250.5", adapter(transport).fetchUnderlyingPrice("SBER"))
        assertEquals(3, transport.requests.size)
    }

    @Test
    fun underlyingPriceDoesNotSwallowCancellation() = runTest {
        val transport = HttpTransport { _, _ -> throw CancellationException("cancelled") }
        assertFailsWith<CancellationException> { adapter(transport).fetchUnderlyingPrice("SBER") }
    }

    @Test
    fun noSymbolsMeansNoRequest() = runTest {
        val transport = FakeTransport { _, _ -> error("no request expected") }
        assertTrue(adapter(transport).fetchBondPrices(emptyList()).isEmpty())
    }

    @Test
    fun httpFailureAndBadJsonAreTypedErrors() = runTest {
        assertEquals(
            ExchangeError.Network("HTTP 503"),
            assertFailsWith<ExchangeError.Network> { adapter { _, _ -> HttpResponse(503, "") }.fetchInstruments() },
        )
        assertFailsWith<ExchangeError.Decoding> { adapter { _, _ -> ok("<html>") }.fetchInstruments() }
    }

    private fun adapter(transport: suspend (String, Map<String, String>) -> HttpResponse) =
        MoexAdapter(ISSClient(HttpTransport(transport)))
}

class OptionBoardCacheTest {
    private val option = OptionSummary(
        "A", "A", com.mesterra.tradersuite.core.options.OptionType.CALL, d("1"), "S", "S", null,
        d("1"), d("1"), null, null, d("0"), d("0"),
    )

    @Test
    fun servesFreshRefetchesStaleAndDoesNotCacheFailures() = runTest {
        var now = Instant.EPOCH
        val cache = OptionBoardCache(Duration.ofMinutes(5)) { now }
        var fetches = 0
        val fetch: suspend () -> List<OptionSummary> = { fetches += 1; listOf(option) }

        cache.board(fetch)
        now += Duration.ofMinutes(4)
        cache.board(fetch)
        assertEquals(1, fetches)

        now += Duration.ofMinutes(2)
        assertFailsWith<ExchangeError.Network> { cache.board { throw ExchangeError.Network("down") } }
        assertEquals(listOf(option), cache.board(fetch)) // the failure left nothing behind
        assertEquals(2, fetches)
    }
}

class RetryPolicyTest {
    @Test
    fun firdsRetries5xxAndTransportFailuresThenSucceeds() = runTest {
        val transport = FakeTransport { _, attempt ->
            when (attempt) {
                1 -> HttpResponse(504, "")
                2 -> throw ExchangeError.Network("timeout")
                else -> ok("""{"response":{"docs":[{"isin":"DE1"}]}}""")
            }
        }
        assertEquals("DE1", FIRDSClient(transport).fetchBond("DE1").single().isin)
        assertEquals(3, transport.requests.size)
    }

    @Test
    fun firdsGivesUpAfterThreeAttempts() = runTest {
        val transport = FakeTransport { _, _ -> HttpResponse(502, "") }
        assertEquals(ExchangeError.Network("HTTP 502"), assertFailsWith<ExchangeError.Network> { FIRDSClient(transport).fetchBond("DE1") })
        assertEquals(3, transport.requests.size)
    }

    @Test
    fun clientErrorsAreFinal() = runTest {
        val transport = FakeTransport { _, _ -> HttpResponse(400, "") }
        assertFailsWith<ExchangeError.Network> { FIRDSClient(transport).fetchBond("DE1") }
        assertEquals(1, transport.requests.size)
    }

    @Test
    fun bundesbank404IsNoPricesAnd5xxRetriesOnce() = runTest {
        val notTracked = FakeTransport { _, _ -> HttpResponse(404, "") }
        assertEquals("", BundesbankClient(notTracked).fetchCleanPrices(listOf("DE1"), "2026-07-01"))
        assertEquals(1, notTracked.requests.size)

        val flaky = FakeTransport { _, _ -> HttpResponse(500, "") }
        assertFailsWith<ExchangeError.Network> { BundesbankClient(flaky).fetchCleanPrices(listOf("DE1"), "2026-07-01") }
        assertEquals(2, flaky.requests.size)
    }
}

class RequestShapeTest {
    /** `+` ORs ISINs in the SDMX key, so it must reach the server unescaped. */
    @Test
    fun bundesbankKeyAndAcceptHeader() = runTest {
        val transport = FakeTransport { _, _ -> ok("") }
        BundesbankClient(transport).fetchCleanPrices(listOf("DE1", "DE2"), "2026-07-01")
        assertTrue("/BBSSY/D.KCP.EUR..DE1+DE2.?startPeriod=2026-07-01" in transport.requests.single())
        assertEquals("application/vnd.sdmx.data+csv;version=1.0.0", transport.headers.single()["Accept"])
    }

    @Test
    fun firdsListQueryUsesAnExplicitInstantAndGrouping() = runTest {
        val transport = FakeTransport { _, _ -> ok("""{"grouped":{"isin":{"groups":[{"doclist":{"docs":[{"isin":"DE1"}]}}]}}}""") }
        val docs = FIRDSClient(transport).fetchIssuerBonds("LEI", Instant.parse("2026-07-07T10:00:00.123Z"))
        assertEquals("DE1", docs.single().isin)
        val url = transport.requests.single().toHttpUrl()
        assertEquals("lei:LEI AND type_s:parent AND bnd_maturity_date:[2026-07-07T10:00:00Z TO *]", url.queryParameter("q"))
        assertEquals("isin", url.queryParameter("group.field"))
    }

    @Test
    fun cboeKeepsTheIndexPrefixAnd404IsNotFound() = runTest {
        val transport = FakeTransport { url, _ ->
            if ("NOPE" in url) HttpResponse(404, "") else ok("""{"data":{"current_price":7503.85}}""")
        }
        val cme = CMEAdapter(transport)
        assertDec("7503.85", cme.fetchUnderlyingPrice("_SPX"))
        assertEquals("https://cdn.cboe.com/api/global/delayed_quotes/quotes/_SPX.json", transport.requests.single())
        assertFailsWith<ExchangeError.InstrumentNotFound> { cme.fetchUnderlyingPrice("NOPE") }
    }

    @Test
    fun treasuryHasNoPricesAndTheOfflineExchangesMakeNoRequests() = runTest {
        val transport = FakeTransport { _, _ -> error("no request expected") }
        assertTrue(CMEAdapter(transport).fetchBondPrices(listOf("X")).isEmpty())
        assertTrue(CMEAdapter(transport).fetchInstruments().isNotEmpty())
        assertTrue(EurexAdapter(transport).fetchInstruments().isNotEmpty())
        assertDec("15600", CMEAdapter(transport).fetchSpec("ESH26").initialMargin)
        assertFailsWith<ExchangeError.InstrumentNotFound> { CMEAdapter(transport).fetchSpec("X") }
        assertDec("3500", EurexAdapter(transport).fetchSpec("FESXH26").initialMargin)
        assertFalse(SGXAdapter().fetchInstruments().isEmpty())
    }

    @Test
    fun treasuryScheduleUsesTheLatestIssueOfTheCusip() = runTest {
        val body = """
            [{"cusip":"C","securityType":"Note","interestRate":"4.0","maturityDate":"2090-05-15T00:00:00",
              "datedDate":"2086-05-15T00:00:00","issueDate":"2086-05-15T00:00:00","tips":"No","unknownField":"x"},
             {"cusip":"C","securityType":"Note","interestRate":"9.0","maturityDate":"2090-05-15T00:00:00",
              "datedDate":"2086-05-15T00:00:00","issueDate":"2085-05-15T00:00:00","tips":"No"}]
        """
        val schedule = CMEAdapter(FakeTransport { _, _ -> ok(body) }).fetchBondSchedule("C")
        assertDec("2", schedule.flows.first().amount) // the 4% record: 4/2 per 100 face
        assertEquals(8 + 1, schedule.flows.size)
    }

    @Test
    fun treasuryScheduleOfAnUnknownCusipIsNotFound() = runTest {
        val cme = CMEAdapter(FakeTransport { _, _ -> ok("[]") })
        assertFailsWith<ExchangeError.InstrumentNotFound> { cme.fetchBondSchedule("C") }
    }
}
