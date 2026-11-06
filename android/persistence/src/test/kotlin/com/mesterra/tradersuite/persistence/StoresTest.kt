package com.mesterra.tradersuite.persistence

import com.mesterra.tradersuite.core.ContractSpec
import java.time.Duration
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest

class DepositStoreTest : StoreTest() {
    private val store by lazy { DepositStore(database) }

    @Test
    fun addListAndScopeByExchangeAndInstrumentClass() = runTest {
        store.add("Основной", "moex", balance = d("1000000"), currencyCode = "RUB", now = at(1))
        store.add("Демо", "moex", balance = d("50000"), currencyCode = "RUB", now = at(2))
        store.add("Опционный", "moex", DepositAssetClass.OPTIONS, d("200000"), "RUB", at(3))
        store.add("Other", "other", balance = d("1"), currencyCode = "USD", now = at(4))

        val all = store.all()
        assertEquals(4, all.size)
        assertEquals("Other", all.first().name) // newest first

        // The default class is futures: options money stays out.
        val moexFutures = store.deposits("moex")
        assertEquals(listOf("Демо", "Основной"), moexFutures.map { it.name })
        assertEquals(listOf("Опционный"), store.deposits("moex", DepositAssetClass.OPTIONS).map { it.name })
    }

    @Test
    fun editsPersistThroughUpdate() = runTest {
        val deposit = store.add("A", "moex", balance = d("100"), currencyCode = "RUB")
        store.update(deposit.copy(balance = d("250")))
        assertDec("250", store.all().single().balance)
    }

    @Test
    fun deleteRemovesTheDeposit() = runTest {
        store.delete(store.add("A", "moex", balance = d("100"), currencyCode = "RUB"))
        assertTrue(store.all().isEmpty())
    }
}

class WatchlistStoreTest : StoreTest() {
    private val store by lazy { WatchlistStore(database) }

    @Test
    fun differentContractsOfAFamilyCoexistAndTheSameContractDeduplicates() = runTest {
        store.add("moex", "Si", "Si-6.26")
        store.add("moex", "Si", "Si-9.26")
        assertEquals(2, store.watchlist("moex").size)

        // Re-adding an existing contract is idempotent, and refreshes its expiration.
        val refreshed = store.add("moex", "Si", "Si-9.26", activeExpiration = at(100))
        assertEquals(2, store.watchlist("moex").size)
        assertEquals(at(100), refreshed.activeExpiration)
        assertEquals(at(100), store.bySymbol("Si-9.26", "moex")?.activeExpiration)
    }

    @Test
    fun differentFamiliesCoexistAndLookupIsExchangeScoped() = runTest {
        store.add("moex", "Si", "Si-6.26")
        store.add("moex", "RTS", "RTS-6.26")
        assertEquals(2, store.watchlist("moex").size)
        assertNotNull(store.byFamily("Si", "moex"))
        assertNull(store.byFamily("Si", "other"))
    }

    @Test
    fun rollingForwardKeepsTheEntryAndSwapsTheActiveSymbol() = runTest {
        val entry = store.add("moex", "Si", "Si-6.26")
        store.roll(entry, "Si-9.26")
        assertEquals("Si-9.26", store.byFamily("Si", "moex")?.activeSymbol)
        assertEquals(1, store.watchlist("moex").size)
    }

    @Test
    fun rollingOntoAnAlreadyTrackedContractIsAllowed() = runTest {
        val june = store.add("moex", "Si", "Si-6.26")
        store.add("moex", "Si", "Si-9.26")
        store.roll(june, "Si-9.26")
        assertEquals(2, store.watchlist("moex").size)
    }

    @Test
    fun reorderPersistsAnExplicitOrder() = runTest {
        store.add("moex", "Si", "Si-6.26", now = at(1))
        store.add("moex", "RTS", "RTS-6.26", now = at(2))
        store.add("moex", "BR", "BR-6.26", now = at(3))

        // Default order is newest-first.
        val initial = store.watchlist("moex")
        assertEquals(listOf("BR", "RTS", "Si"), initial.map { it.family })

        store.reorder(listOf(initial[2], initial[0], initial[1]))
        assertEquals(listOf("Si", "BR", "RTS"), store.watchlist("moex").map { it.family })
    }

    @Test
    fun reorderIsScopedToThePassedEntries() = runTest {
        store.add("moex", "Si", "Si-6.26", now = at(1))
        store.add("cme", "ES", "ESM6", now = at(2))
        store.add("cme", "NQ", "NQM6", now = at(3))

        val cme = store.watchlist("cme") // NQ, ES (newest first)
        store.reorder(listOf(cme[1], cme[0]))

        assertEquals(listOf("ES", "NQ"), store.watchlist("cme").map { it.family })
        assertEquals(listOf("Si"), store.watchlist("moex").map { it.family })
    }

    @Test
    fun notificationLeadDaysClamp() = runTest {
        val entry = store.add("moex", "Si", "Si-6.26")
        assertEquals(7, store.saveNotification(entry, true, 30).notificationLeadDays)
        assertEquals(0, store.saveNotification(entry, true, -1).notificationLeadDays)
        assertEquals(true, store.bySymbol("Si-6.26", "moex")?.notificationEnabled)
    }
}

class CalcDraftStoreTest : StoreTest() {
    private val store by lazy { CalcDraftStore(database) }

    @Test
    fun saveThenReadBack() = runTest {
        store.save("moex", "SiM6", "lot", "hello")
        assertEquals("hello", store.draft("moex", "SiM6", "lot")?.payload)
    }

    @Test
    fun savingTheSameKeyUpdatesInPlace() = runTest {
        store.save("moex", "SiM6", "lot", "a")
        store.save("moex", "SiM6", "lot", "b")
        assertEquals(1, database.calcDrafts().count())
        assertEquals("b", store.draft("moex", "SiM6", "lot")?.payload)
    }

    @Test
    fun draftsAreScopedBySymbolAndCalculatorKind() = runTest {
        store.save("moex", "SiM6", "lot", "1")
        store.save("moex", "SiM6", "averaging", "2")
        store.save("moex", "BRX6", "lot", "3")
        assertEquals(3, database.calcDrafts().count())
        assertEquals("2", store.draft("moex", "SiM6", "averaging")?.payload)
        assertNull(store.draft("moex", "BRX6", "averaging"))
    }

    @Test
    fun deleteRemovesTheDraft() = runTest {
        store.save("moex", "SiM6", "lot", "x")
        store.delete("moex", "SiM6", "lot")
        assertNull(store.draft("moex", "SiM6", "lot"))
    }
}

class SpecCacheTest : StoreTest() {
    private val cache by lazy { SpecCache(database) }

    private fun sample(symbol: String = "Si-6.26", margin: String = "15000") =
        ContractSpec(symbol, d("1"), d("1"), d(margin), d("2"))

    @Test
    fun upsertThenReadBackAFreshSpec() = runTest {
        cache.upsert(sample(), "moex", now = at(1000))
        val spec = cache.freshSpec("Si-6.26", "moex", now = at(1000))
        assertDec("15000", spec?.initialMargin)
        assertDec("2", spec?.exchangeFeePerSide)
    }

    @Test
    fun aStaleEntryIsNotFreshButIsKeptForOfflineUse() = runTest {
        val t0 = at(1000)
        cache.upsert(sample(), "moex", now = t0)
        val later = t0 + SpecCache.DEFAULT_MAX_AGE + Duration.ofSeconds(1)
        assertNull(cache.freshSpec("Si-6.26", "moex", now = later))
        assertNotNull(cache.entity("Si-6.26", "moex"))
    }

    @Test
    fun upsertRefreshesInPlace() = runTest {
        cache.upsert(sample(), "moex", now = at(1000))
        cache.upsert(sample(margin = "18000"), "moex", now = at(1060))
        assertEquals(1, database.specs().count())
        val entity = cache.entity("Si-6.26", "moex")
        assertDec("18000", entity?.initialMargin)
        assertEquals(at(1060), entity?.updatedAt)
    }

    @Test
    fun theSameSymbolIsSeparatePerExchange() = runTest {
        cache.upsert(sample(margin = "1"), "moex", now = at(1000))
        cache.upsert(sample(margin = "2"), "cme", now = at(1000))
        assertDec("1", cache.entity("Si-6.26", "moex")?.initialMargin)
        assertDec("2", cache.entity("Si-6.26", "cme")?.initialMargin)
    }

    @Test
    fun purgeStaleRemovesOnlyOldEntries() = runTest {
        val t0 = at(1000)
        cache.upsert(sample("Si-6.26"), "moex", now = t0)
        cache.upsert(sample("RTS-6.26"), "moex", now = t0 + SpecCache.DEFAULT_MAX_AGE)

        val now = t0 + SpecCache.DEFAULT_MAX_AGE + Duration.ofSeconds(10)
        assertEquals(1, cache.purgeStale(now = now))
        assertNull(cache.entity("Si-6.26", "moex"))
        assertNotNull(cache.entity("RTS-6.26", "moex"))
    }
}

class BondStrategyStoreTest : StoreTest() {
    private val store by lazy { BondStrategyStore(database) }
    private val portfolios by lazy { PortfolioStore(database) }

    @Test
    fun createLookUpPerKindAndExchangeDelete() = runTest {
        val portfolio = portfolios.createPortfolio("P", "moex")
        val bullet = store.create("moex", portfolio.id, "bullet", "Пуля", now = at(1))
        store.create("moex", portfolio.id, "income", "Доход", now = at(2))
        store.create("cme", null, "bullet", "US")

        assertEquals(listOf("bullet", "income"), store.strategies(portfolio.id).map { it.kindRaw })
        assertEquals(bullet.id, store.strategy(portfolio.id, "bullet")?.id)
        assertNull(store.strategy(portfolio.id, "barbell"))
        assertEquals(2, store.all("moex").size)

        store.delete(bullet)
        assertEquals(1, store.strategies(portfolio.id).size)
    }

    @Test
    fun deletingAPortfolioCascadesItsBucketStrategies() = runTest {
        val portfolio = portfolios.createPortfolio("P", "moex")
        store.create("moex", portfolio.id, "income", "Доход")
        portfolios.deletePortfolio(portfolio)
        assertTrue(store.all("moex").isEmpty())
    }
}

class OptionStrategyStoreTest : StoreTest() {
    private val store by lazy { OptionStrategyStore(database) }

    @Test
    fun createListRecentFirstEditAndDelete() = runTest {
        val older = store.create("moex", "Si", "First", now = at(1000))
        val newer = store.create("moex", "RTS", "Second", now = at(2000))
        store.create("other", "ES", "Elsewhere")
        assertEquals(listOf("Second", "First"), store.all("moex").map { it.name })

        val edited = older.copy(legsJSON = "payload", updatedAt = at(3000))
        store.update(edited)
        assertEquals("First", store.all("moex").first().name)
        assertEquals("payload", store.all("moex").first().legsJSON)

        store.delete(newer)
        store.delete(edited)
        assertTrue(store.all("moex").isEmpty())
    }
}

class LadderStoreTest : StoreTest() {
    private val store by lazy { LadderStore(database) }

    @Test
    fun createFindByPortfolioEditAndDelete() = runTest {
        val portfolioID = UUID.randomUUID()
        val ladder = store.create("moex", portfolioID, "Лестница", at(1), 6, 10, d("100000"), "[[]]")
        assertEquals(ladder.id, store.ladder(portfolioID)?.id)
        assertNull(store.ladder(UUID.randomUUID()))

        store.update(ladder.copy(budget = d("200000")))
        assertDec("200000", store.all("moex").single().budget)

        store.delete(ladder)
        assertNull(store.ladder(portfolioID))
    }
}
