package com.mesterra.tradersuite.features

import com.mesterra.tradersuite.core.ContractSpec
import com.mesterra.tradersuite.core.TradeDirection
import com.mesterra.tradersuite.core.options.Black76
import com.mesterra.tradersuite.core.options.OptionType
import com.mesterra.tradersuite.core.options.PayoffBound
import com.mesterra.tradersuite.core.over
import com.mesterra.tradersuite.exchange.ExchangeAdapter
import com.mesterra.tradersuite.exchange.ExchangeError
import com.mesterra.tradersuite.exchange.ExchangeID
import com.mesterra.tradersuite.exchange.ExchangeRegistry
import com.mesterra.tradersuite.exchange.InstrumentSummary
import com.mesterra.tradersuite.exchange.OptionChainProviding
import com.mesterra.tradersuite.exchange.OptionSummary
import com.mesterra.tradersuite.exchange.OptionUnderlying
import com.mesterra.tradersuite.persistence.CalcDraftStore
import com.mesterra.tradersuite.persistence.OptionStrategyStore
import java.math.BigDecimal
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.Locale
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest

private class FakeOptionAdapter(
    override val exchangeID: ExchangeID = ExchangeID.MOEX,
    val board: List<OptionSummary> = emptyList(),
    val prices: Map<String, BigDecimal> = emptyMap(),
    val shouldThrow: Boolean = false,
    /** Holds the underlyings fetch back (race tests). */
    val gate: CompletableDeferred<Unit>? = null,
) : ExchangeAdapter, OptionChainProviding {
    override suspend fun fetchInstruments(): List<InstrumentSummary> = emptyList()
    override suspend fun fetchSpec(symbol: String): ContractSpec = throw ExchangeError.InstrumentNotFound(symbol)

    override suspend fun fetchOptionUnderlyings(): List<OptionUnderlying> {
        gate?.await()
        if (shouldThrow) throw ExchangeError.Decoding("boom")
        return board.groupBy { it.underlyingFamily }.map { (family, options) -> OptionUnderlying(family, family, options.size) }
    }

    override suspend fun fetchOptionChain(underlyingAsset: String): List<OptionSummary> {
        if (shouldThrow) throw ExchangeError.Decoding("boom")
        return board.filter { it.underlyingFamily == underlyingAsset }
    }

    override suspend fun fetchUnderlyingPrice(symbol: String): BigDecimal? {
        if (shouldThrow) throw ExchangeError.Decoding("boom")
        return prices[symbol]
    }
}

private val NOW: Instant = at(1_780_000_000)
private val NEAR: Instant = NOW.plus(Duration.ofDays(30))
private val FAR: Instant = NOW.plus(Duration.ofDays(120))
private val PAST: Instant = NOW.minus(Duration.ofDays(1))

private fun sampleOption(
    symbol: String = "SI90000",
    type: OptionType = OptionType.CALL,
    strike: String = "90000",
    underlying: String = "SiU6",
    family: String = "Si",
    expiration: Instant? = NEAR,
    minStep: String = "1",
    stepPrice: String = "1",
    marginBuy: String? = "5000",
    marginSell: String? = "12000",
    fee: String = "2.5",
) = OptionSummary(
    symbol, symbol, type, d(strike), underlying, family, expiration, d(minStep), d(stepPrice),
    marginBuy?.let(::d), marginSell?.let(::d), d(fee), d("2.5"),
)

private fun cardModel(option: OptionSummary = sampleOption(), drafts: CalcDraftStore? = null) =
    OptionCardViewModel(option, ExchangeID.MOEX, drafts, now = { NOW })

class OptionsPureTest {
    @Test
    fun regionPolicy() {
        assertEquals(ExchangeID.MOEX, OptionsRegionPolicy.defaultExchange("RU"))
        listOf("US", "DE", "").forEach { assertEquals(ExchangeID.CME, OptionsRegionPolicy.defaultExchange(it)) }
        assertFalse(OptionsRegionPolicy.showsUnsupportedRegionNotice("RU"))
        assertFalse(OptionsRegionPolicy.showsUnsupportedRegionNotice("US"))
        assertTrue(OptionsRegionPolicy.showsUnsupportedRegionNotice("DE"))
        assertTrue(OptionsRegionPolicy.showsUnsupportedRegionNotice(""))
    }

    @Test
    fun displayCodeStripsTheIndexPrefix() {
        assertEquals("SPX", displayCode("_SPX"))
        assertEquals("Si", displayCode("Si"))
    }

    @Test
    fun strikesKeepTheirDecimals() {
        val ru = Locale.forLanguageTag("ru-RU")
        assertEquals("1,125", formatStrike(d("1.125"), ru))
        assertEquals("90 000", formatStrike(d("90000"), ru))
        assertEquals("90 000", formatStrike(d("9E+4"), ru))
        assertEquals("182,5", formatStrike(d("182.50"), ru))
    }

    @Test
    fun aCboeExpirationReadsOnItsOwnDayInWinter() {
        // 16:00 in New York after DST ended is already midnight of the NEXT day in Moscow.
        val expiration = LocalDate.of(2026, 11, 6).atTime(16, 0).atZone(ZoneId.of("America/New_York")).toInstant()
        val now = LocalDate.of(2026, 11, 4).atTime(12, 0).atZone(ZoneId.of("America/New_York")).toInstant()
        assertEquals(LocalDate.of(2026, 11, 7), expiration.atZone(ZoneId.of("Europe/Moscow")).toLocalDate())
        assertEquals(LocalDate.of(2026, 11, 6), expiration.atZone(ExchangeID.CME.zone).toLocalDate())
        val model = OptionCardViewModel(sampleOption(expiration = expiration), ExchangeID.CME, now = { now })
        assertEquals(2, model.daysToExpiry)
    }

    @Test
    fun boardSearchesCodeAndFriendlyName() = runTest {
        val model = OptionsViewModel(ExchangeRegistry(listOf(FakeOptionAdapter(board = listOf(sampleOption(), sampleOption("RI1", family = "RTS"))))))
        model.load(ExchangeID.MOEX)
        assertEquals(listOf("Si"), model.families("si").map { it.family })
        assertEquals(listOf("RTS"), model.families("rts").map { it.family })
        assertEquals(2, model.families("  ").size)
        assertTrue(model.families("xyz").isEmpty())
        assertEquals(listOf("Si"), model.families("доллар") { if (it == "Si") "Доллар" else it }.map { it.family })
    }

    @Test
    fun chainsAreLazyAndCached() = runTest {
        val model = OptionsViewModel(ExchangeRegistry(listOf(FakeOptionAdapter(board = listOf(sampleOption("SI1"), sampleOption("RI1", family = "RTS"))))))
        model.load(ExchangeID.MOEX)
        assertNull(model.cachedChain("Si"))
        assertEquals(listOf("SI1"), model.loadChain("Si", ExchangeID.MOEX).map { it.symbol })
        assertEquals(listOf("SI1"), model.cachedChain("Si")?.map { it.symbol })
    }

    @Test
    fun aFailedLoadReportsAndAForcedReloadRecovers() = runTest {
        val registry = ExchangeRegistry(listOf(FakeOptionAdapter(shouldThrow = true)))
        val model = OptionsViewModel(registry)
        model.load(ExchangeID.MOEX)
        assertNotNull(model.errorMessage)
        assertTrue(model.underlyings.isEmpty())
        assertFalse(model.isLoading)

        registry.register(FakeOptionAdapter(board = listOf(sampleOption())))
        model.load(ExchangeID.MOEX, force = true)
        assertNull(model.errorMessage)
        assertEquals(1, model.underlyings.size)
    }

    @Test
    fun aSlowLoadForThePreviousExchangeIsDiscarded() = runTest {
        val gate = CompletableDeferred<Unit>()
        val registry = ExchangeRegistry(
            listOf(
                FakeOptionAdapter(board = listOf(sampleOption()), gate = gate),
                FakeOptionAdapter(ExchangeID.CME, board = listOf(sampleOption("SPX1", family = "_SPX"))),
            ),
        )
        val model = OptionsViewModel(registry)
        val moex = launch(start = CoroutineStart.UNDISPATCHED) { model.load(ExchangeID.MOEX) }
        assertTrue(model.isLoading)
        model.load(ExchangeID.CME)
        assertEquals(listOf("_SPX"), model.underlyings.map { it.family })

        gate.complete(Unit)
        moex.join()
        assertEquals(listOf("_SPX"), model.underlyings.map { it.family })
        assertFalse(model.isLoading)
    }

    @Test
    fun switchingClearsTheBoardWhileTheNewOneLoads() = runTest {
        val gate = CompletableDeferred<Unit>()
        val registry = ExchangeRegistry(
            listOf(
                FakeOptionAdapter(board = listOf(sampleOption())),
                FakeOptionAdapter(ExchangeID.CME, board = listOf(sampleOption("SPX1", family = "_SPX")), gate = gate),
            ),
        )
        val model = OptionsViewModel(registry)
        model.load(ExchangeID.MOEX)
        val cme = launch(start = CoroutineStart.UNDISPATCHED) { model.load(ExchangeID.CME) }
        assertTrue(model.underlyings.isEmpty())
        assertTrue(model.isLoading)
        gate.complete(Unit)
        cme.join()
        assertEquals(listOf("_SPX"), model.underlyings.map { it.family })
        assertFalse(model.isLoading)
    }

    @Test
    fun anExchangeWithoutOptionsIsUnsupported() = runTest {
        val model = OptionsViewModel(ExchangeRegistry())
        model.load(ExchangeID.MOEX)
        assertNotNull(model.errorMessage)
        assertFalse(model.isLoading)
    }

    private fun chain(vararg options: OptionSummary) = OptionChainViewModel("Si", ExchangeID.MOEX, options.toList(), NOW)

    @Test
    fun chainSelectsTheNearestLiveSeries() {
        val model = chain(sampleOption("A", expiration = FAR), sampleOption("B", expiration = PAST), sampleOption("C", expiration = NEAR), sampleOption("D", OptionType.PUT, expiration = NEAR))
        assertEquals(listOf(PAST, NEAR, FAR), model.expirations)
        assertEquals(NEAR, model.selectedExpiration)
    }

    @Test
    fun rowsPairCallAndPutAscending() {
        val model = chain(
            sampleOption("C91", strike = "91000"),
            sampleOption("C90", strike = "90000"),
            // The feed's scale differs: still one strike.
            sampleOption("P90", OptionType.PUT, strike = "90000.0"),
            sampleOption("OTHER", strike = "95000", expiration = FAR),
        )
        val rows = model.rows
        assertEquals(2, rows.size)
        assertEquals("C90", rows[0].call?.symbol)
        assertEquals("P90", rows[0].put?.symbol)
        assertEquals("C91", rows[1].call?.symbol)
        assertNull(rows[1].put)
        assertEquals("SiU6", model.underlyingSymbol)
    }

    @Test
    fun chainAutofillsAnEmptyFieldOnly() = runTest {
        val provider = FakeOptionAdapter(prices = mapOf("SiU6" to d("78104")))
        val empty = chain(sampleOption())
        empty.autoFillFuturesPrice(provider)
        assertEquals("78104", empty.futuresPriceText)

        val typed = chain(sampleOption())
        typed.futuresPriceText = "90000"
        typed.autoFillFuturesPrice(provider)
        assertEquals("90000", typed.futuresPriceText)

        val noQuote = chain(sampleOption())
        noQuote.autoFillFuturesPrice(FakeOptionAdapter())
        assertEquals("", noQuote.futuresPriceText)
    }

    @Test
    fun atmIsTheStrikeNearestToTheTypedPrice() {
        val model = chain(sampleOption("C90", strike = "90000"), sampleOption("C91", strike = "91000"), sampleOption("C92", strike = "92000"))
        assertNull(model.atmStrike)
        model.futuresPriceText = "90 400"
        assertDec("90000", model.atmStrike)
        model.futuresPriceText = "91 700"
        assertDec("92000", model.atmStrike)
    }

    @Test
    fun cardBasics() {
        val model = cardModel(sampleOption(minStep = "0.5"))
        assertEquals(30, model.daysToExpiry)
        assertFalse(model.isExpired)
        assertDec("2", model.pointValue)
    }

    @Test
    fun impliedVolRoundTrip() {
        val years = BigDecimal(30) over BigDecimal(365)
        val premium = Black76.price(OptionType.CALL, d("90000"), d("90000"), years, d("0.25"))
        val model = cardModel()
        model.futuresPriceText = "90000"
        model.premiumText = premium.toPlainString()
        val output = assertIs<OptionOutcome.Value<OptionCardViewModel.ModelOutput>>(model.analysis).value
        assertTrue((output.impliedVol - d("0.25")).abs() < d("0.001"))
        assertTrue(output.greeks.delta > d("0.5") && output.greeks.delta < d("0.6"))
        assertDec((d("90000") + premium).toPlainString(), output.breakeven)
    }

    @Test
    fun aPremiumOutOfBoundsIsReported() {
        val model = cardModel()
        model.futuresPriceText = "90000"
        model.premiumText = "91000"
        assertIs<OptionOutcome.Invalid>(model.analysis)
    }

    @Test
    fun anExpiredOptionBlocksTheModel() {
        val model = cardModel(sampleOption(expiration = PAST))
        assertTrue(model.isExpired)
        model.futuresPriceText = "90000"
        model.premiumText = "500"
        assertIs<OptionOutcome.Invalid>(model.analysis)
    }

    @Test
    fun whatIfAtExpiryIsThePayoff() {
        val model = cardModel()
        model.futuresPriceText = "90000"
        model.premiumText = "800"
        model.whatIfFuturesText = "92000"
        model.whatIfDaysText = "30"
        val long = assertIs<OptionOutcome.Value<OptionCardViewModel.WhatIfOutput>>(model.whatIf).value
        assertEquals(0, long.remainingDays)
        assertDec("1200", long.profitPoints)
        assertDec("1200", long.profitMoney)

        model.direction = TradeDirection.SHORT
        assertDec("-1200", assertIs<OptionOutcome.Value<OptionCardViewModel.WhatIfOutput>>(model.whatIf).value.profitPoints)
    }

    @Test
    fun whatIfBeforeExpiryRepricesWithBlack76() {
        val paid = Black76.price(OptionType.CALL, d("90000"), d("90000"), BigDecimal(30) over BigDecimal(365), d("0.25"))
        val later = Black76.price(OptionType.CALL, d("90000"), d("90000"), BigDecimal(20) over BigDecimal(365), d("0.25"))
        val model = cardModel()
        model.futuresPriceText = "90000"
        model.premiumText = paid.toPlainString()
        model.whatIfFuturesText = "90000"
        model.whatIfDaysText = "10"
        model.whatIfVolText = "25"
        val output = assertIs<OptionOutcome.Value<OptionCardViewModel.WhatIfOutput>>(model.whatIf).value
        assertEquals(20, output.remainingDays)
        assertTrue((output.profitPoints - (later - paid)).abs() < BigDecimal.ONE)
        assertTrue(output.profitPoints.signum() < 0)
    }

    @Test
    fun whatIfRejectsBadInput() {
        val model = cardModel()
        model.futuresPriceText = "90000"
        model.premiumText = "800"
        model.whatIfFuturesText = "92000"
        model.whatIfVolText = "abc"
        assertIs<OptionOutcome.Invalid>(model.whatIf)
        model.whatIfVolText = ""
        model.whatIfDaysText = "-1"
        assertIs<OptionOutcome.Invalid>(model.whatIf)
    }

    @Test
    fun longSizingRisksTheWholePremium() {
        val model = cardModel()
        model.futuresPriceText = "90000"
        model.premiumText = "800"
        val output = assertIs<OptionOutcome.Value<OptionCardViewModel.SizingOutput>>(model.sizing(d("100000"))).value
        // 1000 / (800 + 5) = 1; the margin cap is 20.
        assertEquals(1, output.result.recommendedLots)
        assertFalse(output.result.limitedByMargin)
        assertDec("5000", output.totalMargin)
    }

    @Test
    fun aPremiumStyleOptionSizesOnThePremium() {
        // Cboe: no margins at all, 100x point value.
        val model = cardModel(sampleOption(strike = "500", minStep = "0.01", stepPrice = "1", marginBuy = null, marginSell = null, fee = "0"))
        model.futuresPriceText = "500"
        model.premiumText = "5"
        val output = assertIs<OptionOutcome.Value<OptionCardViewModel.SizingOutput>>(model.sizing(d("100000"))).value
        assertEquals(2, output.result.recommendedLots)
        assertDec("1000", output.totalMargin)
    }

    @Test
    fun shortSizingNeedsAStopOnTheRightSide() {
        val model = cardModel()
        model.futuresPriceText = "90000"
        model.premiumText = "800"
        model.direction = TradeDirection.SHORT
        assertIs<OptionOutcome.Invalid>(model.sizing(d("100000")))

        model.stopPremiumText = "1200"
        val output = assertIs<OptionOutcome.Value<OptionCardViewModel.SizingOutput>>(model.sizing(d("100000"))).value
        assertEquals(2, output.result.recommendedLots)
        assertDec("24000", output.totalMargin)

        model.stopPremiumText = "700"
        assertIs<OptionOutcome.Invalid>(model.sizing(d("100000")))
    }

    @Test
    fun shortSizingNeedsASellerMargin() {
        val model = cardModel(sampleOption(marginSell = null))
        model.futuresPriceText = "90000"
        model.premiumText = "800"
        model.direction = TradeDirection.SHORT
        model.stopPremiumText = "1200"
        assertIs<OptionOutcome.Invalid>(model.sizing(d("100000")))
    }

    @Test
    fun sizingAsksForADepositAndARisk() {
        val model = cardModel()
        model.futuresPriceText = "90000"
        model.premiumText = "800"
        assertIs<OptionOutcome.Invalid>(model.sizing(null))
        model.riskChoice = RiskChoice.Custom
        assertIs<OptionOutcome.Invalid>(model.sizing(d("100000")))
        model.customRiskText = "2"
        assertIs<OptionOutcome.Value<OptionCardViewModel.SizingOutput>>(model.sizing(d("100000")))
    }

    @Test
    fun cardAutofillsAnEmptyFieldOnlyAndStaysSilentOnErrors() = runTest {
        val provider = FakeOptionAdapter(prices = mapOf("SiU6" to d("78104")))
        val empty = cardModel()
        empty.autoFillFuturesPrice(provider)
        assertEquals("78104", empty.futuresPriceText)

        val typed = cardModel()
        typed.futuresPriceText = "90000"
        typed.autoFillFuturesPrice(provider)
        assertEquals("90000", typed.futuresPriceText)

        val failing = cardModel()
        failing.autoFillFuturesPrice(FakeOptionAdapter(shouldThrow = true))
        assertEquals("", failing.futuresPriceText)
    }

    @Test
    fun aFetchedQuoteIsNotDraftedButATypedPriceIs() = runTest {
        val model = cardModel()
        model.autoFillFuturesPrice(FakeOptionAdapter(prices = mapOf("SiU6" to d("78104"))))
        assertEquals("78104", model.futuresPriceText)
        assertEquals("", model.draft.futuresPriceText)
        assertTrue(model.draft.isEmpty)
        model.futuresPriceText = "78200"
        assertEquals("78200", model.draft.futuresPriceText)
    }

    @Test
    fun onlyATypedPriceTravelsToTheCard() = runTest {
        val model = chain(sampleOption())
        model.autoFillFuturesPrice(FakeOptionAdapter(prices = mapOf("SiU6" to d("78104"))))
        assertEquals("", model.typedFuturesPriceText)
        model.futuresPriceText = "78200"
        assertEquals("78200", model.typedFuturesPriceText)
    }

    @Test
    fun draftsRoundTrip() {
        val model = cardModel()
        model.direction = TradeDirection.SHORT
        model.futuresPriceText = "90000"
        model.premiumText = "800"
        model.stopPremiumText = "1200"
        model.whatIfFuturesText = "92000"
        assertFalse(model.draft.isEmpty)

        val restored = cardModel()
        restored.apply(model.draft)
        assertEquals(TradeDirection.SHORT, restored.direction)
        assertEquals("90000", restored.futuresPriceText)
        assertEquals("1200", restored.stopPremiumText)
        assertEquals("92000", restored.whatIfFuturesText)

        val prefilled = cardModel()
        prefilled.futuresPriceText = "91500"
        prefilled.apply(model.draft, keepingFuturesPrice = true)
        assertEquals("91500", prefilled.futuresPriceText)
        assertEquals("800", prefilled.premiumText)

        assertTrue(cardModel().draft.isEmpty)
    }

    @Test
    fun theCardInputSurvivesItsRoute() {
        val option = sampleOption(strike = "1.125", marginSell = null)
        val json = DraftJson.encodeToString(OptionCardInput.serializer(), OptionCardInput.of(option, "1.1"))
        val back = DraftJson.decodeFromString(OptionCardInput.serializer(), json)
        assertEquals("1.1", back.futuresPriceText)
        assertEquals(option, back.toSummary())
    }
}

class OptionsStoreTest : DatabaseTest() {
    private val store get() = OptionStrategyStore(database)

    private val chain: List<OptionSummary>
        get() = listOf("88000", "89000", "90000", "91000", "92000").flatMap { strike ->
            listOf(OptionType.CALL, OptionType.PUT).map { type ->
                sampleOption("SI$strike${type.name.first()}", type, strike)
            }
        } + sampleOption("FARC", expiration = FAR) + sampleOption("OLDC", expiration = PAST)

    private fun call(strike: String, type: OptionType = OptionType.CALL) =
        chain.first { it.strike.compareTo(d(strike)) == 0 && it.type == type && it.expiration == NEAR }

    private suspend fun editor(chain: List<OptionSummary> = this.chain): OptionStrategyEditorViewModel =
        OptionStrategyEditorViewModel(store.create("moex", "Si", "Тест"), store, chain) { NOW }

    private suspend fun OptionStrategyEditorViewModel.price(index: Int, premium: String) =
        updateLeg(legs[index].copy(premiumText = premium))

    @Test
    fun addingALegLocksTheSeries() = runTest {
        val model = editor()
        assertEquals(listOf(NEAR, FAR), model.candidateSeries)
        model.addLeg(call("90000"), true)
        assertEquals(NEAR, model.expiration)
        assertEquals(listOf(NEAR), model.candidateSeries)
        assertDec("1", model.pointValue)
        assertEquals(30, model.daysToExpiry)

        model.removeLeg(model.legs[0])
        assertNull(model.expiration)
        assertEquals(listOf(NEAR, FAR), model.candidateSeries)
    }

    @Test
    fun aBullSpreadHasAnExactPayoff() = runTest {
        val model = editor()
        model.addLeg(call("90000"), true)
        model.addLeg(call("91000"), false)
        assertEquals(2, model.unpricedLegCount)
        assertNull(model.analysis)

        model.price(0, "800")
        model.price(1, "400")
        assertEquals(0, model.unpricedLegCount)
        val analysis = assertNotNull(model.analysis)
        assertEquals(1, analysis.breakevens.size)
        assertDec("90400", analysis.breakevens[0])
        assertDec("600", assertIs<PayoffBound.Amount>(analysis.maxProfit).value)
        assertDec("-400", assertIs<PayoffBound.Amount>(analysis.maxLoss).value)
        assertTrue(analysis.profile.isNotEmpty())
    }

    @Test
    fun aNakedShortCallHasUnlimitedLoss() = runTest {
        val model = editor()
        model.addLeg(call("90000"), false)
        model.price(0, "500")
        val analysis = assertNotNull(model.analysis)
        assertEquals(PayoffBound.Unlimited, analysis.maxLoss)
        assertDec("500", assertIs<PayoffBound.Amount>(analysis.maxProfit).value)
    }

    @Test
    fun theChartReachesTheTrueExtremeAtAStrike() = runTest {
        val model = editor()
        model.setFuturesPrice("90123")
        model.addLeg(call("90000"), true)
        model.addLeg(call("90000", OptionType.PUT), true)
        model.price(0, "900")
        model.price(1, "800")
        val analysis = assertNotNull(model.analysis)
        assertDec("-1700", assertIs<PayoffBound.Amount>(analysis.maxLoss).value)
        assertDec("-1700", analysis.profile.minOf { it.profit })
        val prices = analysis.profile.map { it.underlying }
        assertEquals(prices.sorted(), prices)
    }

    @Test
    fun theStraddleTemplateNeedsAPrice() = runTest {
        val model = editor()
        assertFalse(model.applyTemplate(StrategyTemplate.STRADDLE))
        model.setFuturesPrice("90 200")
        assertTrue(model.applyTemplate(StrategyTemplate.STRADDLE))
        assertEquals(2, model.legs.size)
        assertTrue(model.legs.all { it.strikeText == "90000" && it.isLong })
        assertEquals(setOf(StrategyLeg.Kind.CALL, StrategyLeg.Kind.PUT), model.legs.map { it.kind }.toSet())
        assertEquals(NEAR, model.expiration)
    }

    @Test
    fun theIronCondorClampsToTheGrid() = runTest {
        val model = editor()
        model.setFuturesPrice("88 100")
        assertTrue(model.applyTemplate(StrategyTemplate.IRON_CONDOR))
        assertEquals(4, model.legs.size)
        assertEquals("88000", model.legs[0].strikeText)
        assertEquals("88000", model.legs[1].strikeText)
    }

    @Test
    fun theCoveredCallEntersAtTheTypedPrice() = runTest {
        val model = editor()
        model.setFuturesPrice("90000")
        assertTrue(model.applyTemplate(StrategyTemplate.COVERED_CALL))
        assertEquals(StrategyLeg.Kind.UNDERLYING, model.legs[0].kind)
        assertEquals("90000", model.legs[0].premiumText)
        assertEquals("91000", model.legs[1].strikeText)
        assertFalse(model.legs[1].isLong)
    }

    @Test
    fun strategyWhatIfNeedsAVolBeforeExpiry() = runTest {
        val model = editor()
        model.addLeg(call("90000"), true)
        model.addLeg(call("91000"), false)
        model.price(0, "800")
        model.price(1, "400")
        model.setWhatIfFutures("92000")
        model.setWhatIfDays("30")
        val output = assertIs<OptionOutcome.Value<OptionStrategyEditorViewModel.WhatIfOutput>>(model.whatIf).value
        assertEquals(0, output.remainingDays)
        assertDec("600", output.profitPoints)
        assertDec("600", output.profitMoney)

        model.setWhatIfDays("10")
        assertIs<OptionOutcome.Invalid>(model.whatIf)
        model.setWhatIfVol("25")
        assertIs<OptionOutcome.Value<OptionStrategyEditorViewModel.WhatIfOutput>>(model.whatIf)
    }

    @Test
    fun anUnderlyingOnlyStrategyHasNoTimeAxis() = runTest {
        val model = editor()
        model.setFuturesPrice("90000")
        model.addUnderlyingLeg(true)
        model.setWhatIfFutures("91000")
        assertDec("1000", assertIs<OptionOutcome.Value<OptionStrategyEditorViewModel.WhatIfOutput>>(model.whatIf).value.profitPoints)
    }

    @Test
    fun aFetchedQuoteIsNotSavedWithTheStrategy() = runTest {
        val model = editor()
        model.addLeg(call("90000"), true)
        model.autoFillFuturesPrice(FakeOptionAdapter(prices = mapOf("SiU6" to d("78104"))))
        assertEquals("78104", model.futuresPriceText)
        model.price(0, "800") // Any save.
        assertEquals("", store.all("moex").single().decodedPayload().futuresPriceText)

        model.setFuturesPrice("78200")
        assertEquals("78200", store.all("moex").single().decodedPayload().futuresPriceText)
    }

    @Test
    fun editsPersistAndRestore() = runTest {
        val model = editor()
        model.setFuturesPrice("90100")
        model.addLeg(call("90000"), true)
        model.updateLeg(model.legs[0].copy(premiumText = "800", quantity = 3))
        model.rename("Спред")

        val stored = store.all("moex").single()
        assertEquals("Спред", stored.name)
        val restored = OptionStrategyEditorViewModel(stored, store, chain) { NOW }
        assertEquals("Спред", restored.name)
        assertEquals(model.legs, restored.legs)
        assertEquals(NEAR, restored.expiration)
        assertEquals("90100", restored.futuresPriceText)
        assertEquals(3, restored.legs[0].quantity)
    }

    @Test
    fun aBlankRenameIsIgnored() = runTest {
        val model = editor()
        model.rename("   ")
        assertEquals("Тест", model.name)
    }

    @Test
    fun theListCreatesWithAFallbackNameAndDeletes() = runTest {
        val model = OptionStrategyListViewModel(store, ExchangeID.MOEX)
        model.reload()
        assertTrue(model.strategies.isEmpty())
        assertEquals("Доллар", model.create("  ", "Si", "Доллар").name)
        val named = model.create("Кондор", "Si", "Доллар")
        assertEquals("Кондор", named.name)
        assertEquals(2, model.strategies.size)
        assertEquals(0, model.legCount(named))
        model.delete(named)
        assertEquals(listOf("Доллар"), model.strategies.map { it.name })
    }

    @Test
    fun deletingKeepsTheListOnItsExchange() = runTest {
        store.create("moex", "Si", "Московская")
        val model = OptionStrategyListViewModel(store, ExchangeID.CME)
        model.reload()
        val first = model.create("A", "_SPX", "SPX")
        model.create("B", "_SPX", "SPX")
        model.delete(first)
        assertEquals(listOf("B"), model.strategies.map { it.name })
    }

    @Test
    fun cardDraftsAreSavedAfterLoadOnlyAndAChainPriceWins() = runTest {
        val drafts = CalcDraftStore(database)
        val first = cardModel(drafts = drafts)
        first.premiumText = "800"
        first.persistDraft()
        assertNull(drafts.draft("moex", "SI90000", CalcKind.OPTION.rawValue)) // Before load: nothing.

        first.load()
        first.premiumText = "800"
        first.futuresPriceText = "90000"
        first.persistDraft()

        val second = cardModel(drafts = drafts)
        second.load("91500")
        assertEquals("800", second.premiumText)
        assertEquals("91500", second.futuresPriceText)

        second.apply(OptionCalcDraft())
        second.persistDraft()
        assertNull(drafts.draft("moex", "SI90000", CalcKind.OPTION.rawValue)) // Empty deletes.
    }
}
