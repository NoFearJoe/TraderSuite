package com.mesterra.tradersuite.features

import com.mesterra.tradersuite.core.ContractSpec
import com.mesterra.tradersuite.core.TradeDirection
import com.mesterra.tradersuite.core.over
import com.mesterra.tradersuite.exchange.ExchangeAdapter
import com.mesterra.tradersuite.exchange.ExchangeError
import com.mesterra.tradersuite.exchange.ExchangeID
import com.mesterra.tradersuite.exchange.ExchangeRegistry
import com.mesterra.tradersuite.exchange.InstrumentSummary
import com.mesterra.tradersuite.persistence.DepositAssetClass
import com.mesterra.tradersuite.persistence.DepositStore
import com.mesterra.tradersuite.persistence.SpecCache
import com.mesterra.tradersuite.persistence.TradeJournalStore
import com.mesterra.tradersuite.persistence.WatchlistStore
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest

private val SI_6 = InstrumentSummary("SiM6", "Si", "Si-6.26", false, mskDay(2026, 6, 18))
private val SI_9 = InstrumentSummary("SiU6", "Si", "Si-9.26", false, mskDay(2026, 9, 18))

class SpyScheduler : NotificationScheduling {
    var lastReminders: List<ExpirationNotification> = emptyList()
    override suspend fun requestAuthorization() = true
    override suspend fun replaceExpirationReminders(notifications: List<ExpirationNotification>) {
        lastReminders = notifications
    }
}

class WatchlistViewModelTest : DatabaseTest() {
    private val scheduler = SpyScheduler()
    private val adapter = ListAdapter(listOf(SI_6, SI_9))
    private val model by lazy {
        WatchlistViewModel(WatchlistStore(database), ExchangeRegistry(listOf(adapter)), scheduler)
    }

    @Test
    fun addingAFamilyResolvesAndStoresTheFrontContract() = runTest {
        assertTrue(model.addWatchlist("Si", exchange = ExchangeID.MOEX, now = mskDay(2026, 6, 14)))
        val entry = model.watchlist.single()
        assertEquals("SiM6", entry.activeSymbol)
        assertEquals(mskDay(2026, 6, 18), entry.activeExpiration)
    }

    @Test
    fun addingAnotherContractOfATrackedFamilyKeepsBoth() = runTest {
        model.addWatchlist(SI_6, ExchangeID.MOEX)
        model.addWatchlist(SI_9, ExchangeID.MOEX)
        assertEquals(setOf("SiM6", "SiU6"), model.watchlist.map { it.activeSymbol }.toSet())

        model.addWatchlist(SI_9, ExchangeID.MOEX) // re-adding does not duplicate
        assertEquals(2, model.watchlist.size)
    }

    @Test
    fun addingDoesNotScheduleRemindersUntilEnabled() = runTest {
        model.addWatchlist("Si", exchange = ExchangeID.MOEX, now = mskDay(2026, 6, 1))
        assertTrue(scheduler.lastReminders.isEmpty())
    }

    @Test
    fun enablingANotificationSchedulesAtTheChosenLeadTime() = runTest {
        model.addWatchlist("Si", exchange = ExchangeID.MOEX, now = mskDay(2026, 6, 1))
        model.setNotification(model.watchlist.single(), true, 3, mskDay(2026, 6, 1))
        assertEquals(listOf("expiry-SiM6-L3"), scheduler.lastReminders.map { it.id })
    }

    @Test
    fun anUnknownFamilyReportsAnErrorAndAddsNothing() = runTest {
        assertFalse(model.addWatchlist("ZZ", exchange = ExchangeID.MOEX, now = mskDay(2026, 6, 14)))
        assertTrue(model.watchlist.isEmpty())
        assertEquals(UiText(R.string.error_contract_not_found, listOf("ZZ")), model.errorMessage)
    }

    @Test
    fun expirationStatusReflectsTheActiveContract() = runTest {
        model.addWatchlist("Si", exchange = ExchangeID.MOEX, now = mskDay(2026, 6, 1))
        val entry = model.watchlist.single()
        assertEquals(ExpirationStatus.Active(17), model.status(entry, mskDay(2026, 6, 1)))
        assertEquals(ExpirationStatus.ExpiringSoon(3), model.status(entry, mskDay(2026, 6, 15)))
        assertEquals(ExpirationStatus.Expired, model.status(entry, mskDay(2026, 6, 19)))
    }

    @Test
    fun anSgxContractIsNotRolledOnItsLastTradingDay() = runTest {
        val zone = ExchangeID.SGX.zone
        val expiration = java.time.LocalDate.of(2026, 3, 12).atStartOfDay(zone).toInstant()
        val sgx = WatchlistViewModel(
            WatchlistStore(database),
            ExchangeRegistry(listOf(ListAdapter(emptyList(), ExchangeID.SGX))),
        )
        sgx.addWatchlist(InstrumentSummary("NKH26", "NK", "Nikkei", false, expiration), ExchangeID.SGX)
        val lastDayNoon = java.time.LocalDate.of(2026, 3, 12).atTime(12, 0).atZone(zone).toInstant()
        assertEquals(ExpirationStatus.ExpiringSoon(0), sgx.status(sgx.watchlist.single(), lastDayNoon))
        assertEquals(0, sgx.rolloverExpired(lastDayNoon))
    }

    @Test
    fun autoRolloverRollsAnExpiredEntryToTheNextContract() = runTest {
        model.addWatchlist("Si", exchange = ExchangeID.MOEX, now = mskDay(2026, 6, 14))
        assertEquals(1, model.rolloverExpired(mskDay(2026, 6, 19)))
        assertEquals("SiU6", model.watchlist.single().activeSymbol)
        assertEquals(mskDay(2026, 9, 18), model.watchlist.single().activeExpiration)
    }

    @Test
    fun autoRolloverDropsAnExpiredContractInsteadOfDuplicatingATrackedFront() = runTest {
        model.addWatchlist(SI_6, ExchangeID.MOEX)
        model.addWatchlist(SI_9, ExchangeID.MOEX)
        assertEquals(1, model.rolloverExpired(mskDay(2026, 6, 19)))
        assertEquals(listOf("SiU6"), model.watchlist.map { it.activeSymbol })
    }

    @Test
    fun aFailedAutoRolloverStaysSilent() = runTest {
        val ghost = InstrumentSummary("ZZM6", "ZZ", "ZZ-6.26", false, mskDay(2026, 6, 18))
        model.addWatchlist(ghost, ExchangeID.MOEX)
        assertEquals(0, model.rolloverExpired(mskDay(2026, 6, 19)))
        assertNull(model.errorMessage)
        assertEquals(listOf("ZZM6"), model.watchlist.map { it.activeSymbol })
    }

    @Test
    fun rolloverIsANoOpWhileTheContractIsActive() = runTest {
        model.addWatchlist("Si", exchange = ExchangeID.MOEX, now = mskDay(2026, 6, 14))
        assertEquals(0, model.rolloverExpired(mskDay(2026, 6, 14)))
        assertEquals("SiM6", model.watchlist.single().activeSymbol)
    }

    @Test
    fun startRollsOnlyOnce() = runTest {
        model.addWatchlist(SI_6, ExchangeID.MOEX)
        model.start(mskDay(2026, 6, 19))
        assertEquals("SiU6", model.watchlist.single().activeSymbol)
        val fetches = adapter.fetches
        model.start(mskDay(2026, 12, 19)) // back on the screen: just a reload
        assertEquals(fetches, adapter.fetches)
    }

    @Test
    fun countIsPerExchange() = runTest {
        model.addWatchlist(SI_6, ExchangeID.MOEX)
        model.addWatchlist(SI_9, ExchangeID.MOEX)
        model.addWatchlist(InstrumentSummary("ESM6", "ES", "E-mini", false, mskDay(2026, 6, 19)), ExchangeID.CME)
        assertEquals(3, model.watchlist.size)
        assertEquals(2, model.count(ExchangeID.MOEX))
        assertEquals(1, model.count(ExchangeID.CME))
    }

    @Test
    fun removeDeletesTheEntry() = runTest {
        model.addWatchlist("Si", exchange = ExchangeID.MOEX, now = mskDay(2026, 6, 14))
        model.remove(model.watchlist.single())
        assertTrue(model.watchlist.isEmpty())
    }

    @Test
    fun removeBySymbolIsExchangeScoped() = runTest {
        model.addWatchlist(SI_6, ExchangeID.MOEX)
        model.removeWatchlist("SiM6", ExchangeID.CME)
        assertTrue(model.isWatchlist("SiM6", ExchangeID.MOEX))
        model.removeWatchlist("SiM6", ExchangeID.MOEX)
        assertFalse(model.isWatchlist("SiM6", ExchangeID.MOEX))
    }

    @Test
    fun reorderPersistsTheNewOrder() = runTest {
        val store = WatchlistStore(database)
        store.add("moex", "Si", "SiM6", now = at(1))
        store.add("moex", "Si", "SiU6", now = at(2))
        model.reload()
        assertEquals(listOf("SiU6", "SiM6"), model.watchlist.map { it.activeSymbol }) // newest first

        model.reorder(model.watchlist.reversed())
        assertEquals(listOf("SiM6", "SiU6"), model.watchlist.map { it.activeSymbol })
    }

    @Test
    fun searchMatchesSymbolFamilyOrNameNearestExpirationFirstAndCachesTheList() = runTest {
        model.search("si", ExchangeID.MOEX)
        assertEquals(listOf("SiM6", "SiU6"), model.searchResults.map { it.symbol })
        model.search("9.26", ExchangeID.MOEX)
        assertEquals(listOf("SiU6"), model.searchResults.map { it.symbol })
        model.search("  ", ExchangeID.MOEX)
        assertTrue(model.searchResults.isEmpty())
        assertEquals(1, adapter.fetches)
    }
}

private class FakeSpecAdapter(private val result: () -> ContractSpec) : ExchangeAdapter {
    override val exchangeID = ExchangeID.MOEX
    var fetches = 0
    override suspend fun fetchInstruments(): List<InstrumentSummary> = emptyList()
    override suspend fun fetchSpec(symbol: String): ContractSpec {
        fetches += 1
        return result()
    }
}

class SpecProviderTest : DatabaseTest() {
    private val cache by lazy { SpecCache(database) }
    private val t0 = at(1000)
    private val later = t0 + SpecCache.DEFAULT_MAX_AGE + Duration.ofSeconds(1)
    private fun provider(adapter: ExchangeAdapter?) = SpecProvider(cache, ExchangeRegistry(listOfNotNull(adapter)))
    private fun offline() = FakeSpecAdapter { throw ExchangeError.Network("offline") }

    @Test
    fun aCacheMissFetchesOnceAndAFreshHitAvoidsTheNetwork() = runTest {
        val adapter = FakeSpecAdapter { spec("Si-6.26", "15000") }
        val provider = provider(adapter)
        assertDec("15000", provider.spec("Si-6.26", ExchangeID.MOEX, now = t0).initialMargin)
        provider.spec("Si-6.26", ExchangeID.MOEX, now = t0 + Duration.ofSeconds(60))
        assertEquals(1, adapter.fetches)
    }

    @Test
    fun aStaleEntryTriggersARefetch() = runTest {
        val adapter = FakeSpecAdapter { spec("Si-6.26") }
        val provider = provider(adapter)
        provider.spec("Si-6.26", ExchangeID.MOEX, now = t0)
        provider.spec("Si-6.26", ExchangeID.MOEX, now = later)
        assertEquals(2, adapter.fetches)
    }

    @Test
    fun aNetworkFailureFallsBackToTheCachedValue() = runTest {
        cache.upsert(spec("Si-6.26", "12000"), "moex", now = t0)
        val adapter = offline()
        assertDec("12000", provider(adapter).spec("Si-6.26", ExchangeID.MOEX, now = later).initialMargin)
        assertEquals(1, adapter.fetches)
    }

    @Test
    fun aNetworkFailureWithAnEmptyCacheThrows() = runTest {
        assertFailsWith<SpecProvider.ProviderError.Unavailable> { provider(offline()).spec("Si-6.26", ExchangeID.MOEX) }
    }

    @Test
    fun noRegisteredAdapterAndNoCacheThrows() = runTest {
        assertEquals(
            SpecProvider.ProviderError.NoAdapter(ExchangeID.MOEX),
            assertFailsWith<SpecProvider.ProviderError.NoAdapter> { provider(null).spec("Si-6.26", ExchangeID.MOEX) },
        )
    }

    @Test
    fun refreshBypassesAFreshCache() = runTest {
        val adapter = FakeSpecAdapter { spec("Si-6.26") }
        val provider = provider(adapter)
        provider.spec("Si-6.26", ExchangeID.MOEX, now = t0)
        provider.refreshSpec("Si-6.26", ExchangeID.MOEX, now = t0)
        assertEquals(2, adapter.fetches)
    }
}

class DepositsViewModelTest : DatabaseTest() {
    private val store by lazy { DepositStore(database) }
    private val model by lazy { DepositsViewModel(store, ExchangeID.MOEX) }

    @Test
    fun addStoresADepositInTheExchangeAndClass() = runTest {
        assertNotNull(model.addDeposit("Основной", ExchangeID.MOEX, "1 000 000"))
        val deposit = model.deposits.single()
        assertDec("1000000", deposit.balance)
        assertEquals("RUB", deposit.currencyCode)
        assertEquals("futures", deposit.assetClassRaw)
        assertNull(model.errorMessage)
    }

    @Test
    fun aBlankNameFallsBackToTheExchangeName() = runTest {
        assertEquals("MOEX", model.addDeposit("   ", ExchangeID.MOEX, "500000")?.name)
    }

    @Test
    fun rejectsANonPositiveBalance() = runTest {
        assertNull(model.addDeposit("x", ExchangeID.MOEX, "0"))
        assertTrue(model.deposits.isEmpty())
        assertEquals(UiText(R.string.error_balance_positive), model.errorMessage)
    }

    @Test
    fun updateEditsTheStoredDeposit() = runTest {
        val deposit = assertNotNull(model.addDeposit("A", ExchangeID.MOEX, "100"))
        assertTrue(model.updateDeposit(deposit, "B", "250"))
        assertEquals("B", model.deposits.single().name)
        assertDec("250", model.deposits.single().balance)
    }

    @Test
    fun deleteRemovesTheDeposit() = runTest {
        model.delete(assertNotNull(model.addDeposit("A", ExchangeID.MOEX, "100")))
        assertTrue(model.deposits.isEmpty())
    }

    @Test
    fun depositsAreScopedPerExchangeAndPerInstrumentClass() = runTest {
        model.addDeposit("Фьючерсный", ExchangeID.MOEX, "100")
        val options = DepositsViewModel(store, ExchangeID.MOEX, DepositAssetClass.OPTIONS)
        options.addDeposit("Опционный", ExchangeID.MOEX, "200")

        model.reload()
        assertEquals(listOf("Фьючерсный"), model.deposits.map { it.name })
        assertEquals(listOf("Опционный"), options.deposits.map { it.name })
        assertEquals("options", options.deposits.single().assetClassRaw)

        options.selectExchange(ExchangeID.CME)
        assertTrue(options.deposits.isEmpty())
    }
}

class TradeJournalViewModelTest : DatabaseTest() {
    private val store by lazy { TradeJournalStore(database) }
    private val model by lazy { TradeJournalViewModel(store) }

    /** 3 lots of Si at 85 000, stop 84 500, 1 point = 1 RUB, 10 RUB round-trip per lot. Risk 1 530. */
    private suspend fun addLong(symbol: String = "SiU6", exchange: String = "moex", now: Instant = at(1)) = store.add(
        exchange, "Si", symbol, UUID.randomUUID(), "RUB", "long", d("85000"), d("84500"), 3,
        d("0.02"), d("1530"), d("1"), d("1"), d("10"), now,
    )

    @Test
    fun tradesAreScopedByExchangeAndSplitOpenClosed() = runTest {
        addLong("SiU6")
        addLong("ESU6", "cme")
        model.reload()
        assertEquals(1, model.openTrades(ExchangeID.MOEX).size)
        assertEquals(1, model.openTrades(ExchangeID.CME).size)
        assertTrue(model.closedTrades(ExchangeID.MOEX).isEmpty())

        assertTrue(model.close(model.openTrades(ExchangeID.MOEX).single(), "86000"))
        assertTrue(model.openTrades(ExchangeID.MOEX).isEmpty())
        assertEquals(1, model.closedTrades(ExchangeID.MOEX).size)
        assertEquals(1, model.count(ExchangeID.MOEX))
    }

    @Test
    fun closeComputesTheResultFromTheStoredSnapshot() = runTest {
        // +1000 points * 1 RUB - 10 commission = 990 per lot; 3 lots = 2 970.
        assertTrue(model.close(addLong(), "86 000"))
        val closed = store.all().single()
        assertFalse(closed.isOpen)
        assertDec("86000", closed.exitPrice)
        assertDec("2970", closed.profit)
        assertNull(model.errorMessage)
    }

    @Test
    fun anUnparseableExitPriceFailsWithAMessageAndKeepsTheTradeOpen() = runTest {
        assertFalse(model.close(addLong(), "abc"))
        assertTrue(store.all().single().isOpen)
        assertEquals(UiText(R.string.error_enter_exit_price), model.errorMessage)
    }

    @Test
    fun thePreviewMatchesWhatClosePersists() = runTest {
        val trade = addLong()
        assertDec("2970", model.previewProfit(trade, "86000"))
        assertNull(model.previewProfit(trade, ""))
    }

    @Test
    fun statsAggregateWinsTotalAndAverageR() = runTest {
        val win = addLong("SiU6", now = at(1))
        val loss = addLong("SiZ6", now = at(2))
        addLong("SiH7", now = at(3)) // stays open
        assertTrue(model.close(win, "86000")) // +2 970
        assertTrue(model.close(loss, "84500")) // -1 530 (stopped out)

        val stats = assertNotNull(model.stats(ExchangeID.MOEX))
        assertEquals(2, stats.closedCount)
        assertEquals(1, stats.winCount)
        assertDec("50", stats.winRatePercent)
        assertDec("1440", stats.totalProfit)
        // R: +2970/1530 and -1, average = (2970/1530 - 1) / 2.
        val expected = ((d("2970") over d("1530")) - d("1")) over d("2")
        assertTrue((assertNotNull(stats.averageR) - expected).abs() < d("0.0000000001"))
    }

    @Test
    fun theEquityCurveRunsInCloseOrderWithARunningTotal() = runTest {
        // Opened out of order vs. their close times: the curve must follow closes.
        val first = addLong("SiU6", now = at(3))
        val second = addLong("SiZ6", now = at(1))
        addLong("SiH7", now = at(2)) // stays open
        store.close(first, d("86000"), d("2970"), at(10))
        store.close(second, d("84500"), d("-1530"), at(20))
        model.reload()

        val curve = model.equityCurve(ExchangeID.MOEX)
        assertEquals(listOf(1, 2), curve.map { it.index })
        assertDec("2970", curve[0].cumulative)
        assertDec("-1530", curve[1].profit)
        assertDec("1440", curve[1].cumulative)
        assertTrue(model.equityCurve(ExchangeID.CME).isEmpty())
    }

    @Test
    fun thePeriodFilterUsesOpenedAtForOpensAndClosedAtForCloses() = runTest {
        val zone = ZoneId.systemDefault()
        val now = at(1_750_000_000)
        fun daysAgo(days: Long) = now - Duration.ofDays(days)

        // Opened 40 days ago, closed 2 days ago: "week" by close date.
        store.close(addLong("SiM6", now = daysAgo(40)), d("86000"), d("2970"), daysAgo(2))
        // Opened and closed 20 days ago: "month" only.
        store.close(addLong("SiU6", now = daysAgo(20)), d("84500"), d("-1530"), daysAgo(20))
        // Still open: one from 10 days ago, one from earlier today.
        addLong("SiZ6", now = daysAgo(10))
        addLong("SiH7", now = now.atZone(zone).toLocalDate().atStartOfDay(zone).toInstant() + Duration.ofHours(1))
        model.reload()

        assertEquals(2, model.openTrades(ExchangeID.MOEX, JournalPeriod.ALL, now).size)
        assertEquals(1, model.openTrades(ExchangeID.MOEX, JournalPeriod.WEEK, now).size)
        assertEquals(1, model.openTrades(ExchangeID.MOEX, JournalPeriod.TODAY, now).size)

        assertEquals(2, model.closedTrades(ExchangeID.MOEX, JournalPeriod.MONTH, now).size)
        assertEquals(listOf("SiM6"), model.closedTrades(ExchangeID.MOEX, JournalPeriod.WEEK, now).map { it.symbol })
        assertTrue(model.closedTrades(ExchangeID.MOEX, JournalPeriod.TODAY, now).isEmpty())

        assertEquals(1, model.stats(ExchangeID.MOEX, JournalPeriod.WEEK, now)?.closedCount)
        assertDec("2970", model.stats(ExchangeID.MOEX, JournalPeriod.WEEK, now)?.totalProfit)
        assertEquals(1, model.equityCurve(ExchangeID.MOEX, JournalPeriod.WEEK, now).size)
        assertNull(model.stats(ExchangeID.MOEX, JournalPeriod.TODAY, now))
    }

    @Test
    fun noStatsWhileNothingIsClosed() = runTest {
        addLong()
        model.reload()
        assertNull(model.stats(ExchangeID.MOEX))
    }

    @Test
    fun deleteRemovesTheTrade() = runTest {
        addLong()
        model.reload()
        model.delete(model.trades.single())
        assertEquals(0, model.count(ExchangeID.MOEX))
        assertTrue(store.all().isEmpty())
    }
}

/** The calculators' screen logic, which lives in the views on iOS and has no tests there. */
class CalculatorViewModelsTest : DatabaseTest() {
    private val detail = InstrumentDetail(ExchangeID.MOEX, "Si", "SiU6", mskDay(2030, 9, 18), null)
    private val preferences = InMemoryKeyValueStore()
    private val env by lazy {
        AppEnvironment(database, ExchangeRegistry(listOf(ListAdapter(listOf(SI_9)))), preferences, deviceRegion = "RU")
    }

    private suspend fun LotCalcViewModel.fill() {
        load()
        inputs.entryText = "100"
        inputs.stopText = "90"
        onInputsChanged()
    }

    @Test
    fun theLotScreenComputesFromTheLoadedSpecAndFirstDeposit() = runTest {
        env.deposits.add("A", "moex", balance = d("100000"), currencyCode = "RUB")
        val model = LotCalcViewModel(detail, env)
        model.fill()
        // Risk 1 000 / 10 per lot = 100, but the fake spec's margin of 5 000 caps it at 20.
        assertEquals(20, model.result?.lots)
        assertEquals(true, model.result?.limitedByMargin)
    }

    @Test
    fun draftsSurviveLeavingTheScreenAndClearingDeletesThem() = runTest {
        val first = LotCalcViewModel(detail, env)
        first.fill()

        val second = LotCalcViewModel(detail, env)
        second.load()
        assertEquals("100", second.inputs.entryText)
        assertEquals("90", second.inputs.stopText)

        second.inputs.clear()
        second.onInputsChanged()
        assertNull(env.calcDrafts.draft("moex", "SiU6", "lot"))
    }

    @Test
    fun theBlankInitialStateDoesNotOverwriteASavedDraft() = runTest {
        LotCalcViewModel(detail, env).fill()

        val returning = LotCalcViewModel(detail, env)
        returning.onInputsChanged() // the first composition's effect can run before load()
        assertNotNull(env.calcDrafts.draft("moex", "SiU6", "lot"))
    }

    @Test
    fun aCorruptDraftIsIgnored() = runTest {
        env.calcDrafts.save("moex", "SiU6", "lot", "not json")
        val model = LotCalcViewModel(detail, env)
        model.load()
        assertEquals("", model.inputs.entryText)
    }

    @Test
    fun savingToTheJournalSnapshotsTheContractAndDeduplicates() = runTest {
        val deposit = env.deposits.add("A", "moex", balance = d("100000"), currencyCode = "RUB")
        val model = LotCalcViewModel(detail, env)
        model.fill()
        val result = assertNotNull(model.result)
        assertFalse(model.session.savedToJournal)

        model.saveTrade()
        assertTrue(model.session.savedToJournal)
        val trade = env.trades.all().single()
        assertEquals("SiU6", trade.symbol)
        assertEquals(deposit.id, trade.depositID)
        assertEquals("RUB", trade.currencyCode)
        assertDec("0.01", trade.riskPercent)
        assertEquals(result.lots, trade.lots)
        assertDec(result.lossAtStop.toPlainString(), trade.plannedRisk)
        assertDec("1", trade.minStep)

        model.saveTrade() // same plan: no second entry
        assertEquals(1, env.trades.all().size)

        // Another price is another plan; the button flips back.
        model.inputs.stopText = "95"
        model.onInputsChanged()
        assertFalse(model.session.savedToJournal)
    }

    @Test
    fun removingFromTheJournalFlipsTheButtonBack() = runTest {
        env.deposits.add("A", "moex", balance = d("100000"), currencyCode = "RUB")
        val model = LotCalcViewModel(detail, env)
        model.fill()
        model.saveTrade()
        model.deleteTrade()
        assertFalse(model.session.savedToJournal)
        assertTrue(env.trades.all().isEmpty())
    }

    @Test
    fun theSelectedDepositIsRememberedPerExchangeAndADeletedOneFallsBack() = runTest {
        env.deposits.add("A", "moex", balance = d("100"), currencyCode = "RUB", now = at(1))
        val b = env.deposits.add("B", "moex", balance = d("200"), currencyCode = "RUB", now = at(2))
        env.deposits.add("Опционный", "moex", DepositAssetClass.OPTIONS, d("300"), "RUB", at(3))

        val model = LotCalcViewModel(detail, env)
        model.load()
        assertEquals(listOf("B", "A"), model.session.deposits.map { it.name }) // futures money only
        val a = model.session.deposits.last()
        model.session.selectDeposit(a.id)
        assertEquals(a.id, env.selectedDepositID(ExchangeID.MOEX))
        assertNull(env.selectedDepositID(ExchangeID.CME))

        val returning = LotCalcViewModel(detail, env)
        returning.load()
        assertEquals("A", returning.session.selectedDeposit?.name)

        env.deposits.delete(a)
        returning.session.reloadDeposits()
        assertEquals(b.id, returning.session.selectedDeposit?.id)
    }

    @Test
    fun aSpecFailureIsAMessageNotACrash() = runTest {
        val failing = AppEnvironment(
            database,
            ExchangeRegistry(listOf(FakeSpecAdapter { throw ExchangeError.Network("offline") })),
            preferences,
            deviceRegion = "RU",
        )
        val model = LotCalcViewModel(detail, failing)
        model.load()
        assertEquals(UiText(R.string.error_load_contract_spec), model.session.specError)
        assertFalse(model.session.isLoadingSpec)
    }

    @Test
    fun theAveragedPositionIsJournaledAsOneTradeAtTheAveragePrice() = runTest {
        env.deposits.add("A", "moex", balance = d("100000"), currencyCode = "RUB")
        val model = AveragingViewModel(detail, env)
        model.load()
        model.inputs.commitLeg(null, "100", "3")
        model.inputs.newEntryText = "90"
        model.inputs.stopText = "80"
        model.onInputsChanged()
        val result = assertNotNull(model.result)

        model.saveTrade()
        val trade = env.trades.all().single()
        assertEquals(result.totalLots, trade.lots)
        assertDec(result.averagePrice.toPlainString(), trade.entryPrice)
        assertTrue(model.session.savedToJournal)

        val returning = AveragingViewModel(detail, env)
        returning.load()
        assertEquals(listOf("100"), returning.inputs.legs.map { it.entryText })
        assertTrue(returning.session.savedToJournal) // recognized after the restart
    }
}

class AppEnvironmentTest : DatabaseTest() {
    private fun env(preferences: KeyValueStore, adapters: List<ExchangeID>, region: String = "US") = AppEnvironment(
        database,
        ExchangeRegistry(adapters.map { ListAdapter(emptyList(), it) }),
        preferences,
        deviceRegion = region,
    )

    private val all = ExchangeID.entries.toList()
    private val noMoex = all - ExchangeID.MOEX

    @Test
    fun theFirstLaunchExchangeFollowsTheRegion() {
        assertEquals(ExchangeID.MOEX, env(InMemoryKeyValueStore(), all, "RU").selectedExchange)
        assertEquals(ExchangeID.EUREX, env(InMemoryKeyValueStore(), noMoex, "DE").selectedExchange)
        assertEquals(ExchangeID.CME, env(InMemoryKeyValueStore(), noMoex, "US").selectedExchange)
    }

    @Test
    fun aSavedExchangePersists() {
        val preferences = InMemoryKeyValueStore()
        env(preferences, all).selectedExchange = ExchangeID.SGX
        assertEquals(ExchangeID.SGX, env(preferences, all).selectedExchange)
    }

    @Test
    fun aSelectionTheRegistryNoLongerHasFallsBackToTheRegionDefault() {
        val preferences = InMemoryKeyValueStore()
        env(preferences, all).selectedExchange = ExchangeID.MOEX
        assertEquals(ExchangeID.CME, env(preferences, noMoex, "US").selectedExchange)
    }

    @Test
    fun switchersListWhatTheRegistryHas() {
        assertEquals(noMoex, env(InMemoryKeyValueStore(), noMoex.reversed()).availableExchanges)
    }

    @Test
    fun theDefaultRegistryKeepsMoexToRussia() {
        val russia = AppEnvironment.makeDefaultRegistry("RU", "en-US").registeredExchanges
        assertTrue(ExchangeID.MOEX in russia)
        val russian = AppEnvironment.makeDefaultRegistry("DE", "ru-DE").registeredExchanges
        assertTrue(ExchangeID.MOEX in russian)
        val elsewhere = AppEnvironment.makeDefaultRegistry("US", "en-US").registeredExchanges
        assertFalse(ExchangeID.MOEX in elsewhere)
        assertEquals(noMoex.toSet(), elsewhere.toSet())
    }
}
