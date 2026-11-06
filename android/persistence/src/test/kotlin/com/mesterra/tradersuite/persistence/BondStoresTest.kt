package com.mesterra.tradersuite.persistence

import com.mesterra.tradersuite.core.bonds.BondCashFlow
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest

class BondStoreTest : StoreTest() {
    private val store by lazy { BondStore(database) }

    private suspend fun addSample(symbol: String = "SU26238RMFS4", name: String = "ОФЗ 26238", now: java.time.Instant = at(1)) =
        store.add(
            exchangeIDRaw = "moex", symbol = symbol, isin = "RU000A1038V6", displayName = name,
            currencyCode = "RUB", faceValue = d("1000"), couponValue = d("35.4"), couponPercent = d("7.1"),
            couponPeriodDays = 182, nextCouponDate = at(1_790_000_000), maturityDate = at(2_250_000_000),
            offerDate = null, buybackPrice = null, accruedInterest = d("17.7"), listingLevel = 1, now = now,
        )

    @Test
    fun addStoresTheSnapshotFields() = runTest {
        addSample()
        val bond = store.bonds("moex").single()
        assertEquals("SU26238RMFS4", bond.symbol)
        assertDec("35.4", bond.couponValue)
        assertEquals(182, bond.couponPeriodDays)
        assertDec("17.7", bond.accruedInterest)
        assertEquals(1, bond.listingLevel)
    }

    @Test
    fun reAddingUpdatesInPlaceAndKeepsTheRoles() = runTest {
        val first = addSample(now = at(1))
        val flagged = store.saveCashFlows(
            store.setFavorite(first, false),
            listOf(BondCashFlow(at(100), d("1"), BondCashFlow.Kind.COUPON)),
        )

        addSample(name = "ОФЗ 26238 (обновл.)", now = at(50))

        val bond = store.all().single()
        assertEquals(flagged.id, bond.id)
        assertEquals("ОФЗ 26238 (обновл.)", bond.displayName)
        assertEquals(at(50), bond.snapshotUpdatedAt)
        assertEquals(at(1), bond.createdAt)
        assertFalse(bond.isFavorite)
        assertEquals(1, bond.cashFlows().size)
    }

    @Test
    fun theCashFlowScheduleRoundTripsExactly() = runTest {
        val bond = addSample()
        val flows = listOf(
            BondCashFlow(at(1_790_000_000), d("35.4"), BondCashFlow.Kind.COUPON),
            BondCashFlow(at(1_806_000_000), d("35.40"), BondCashFlow.Kind.COUPON, isEstimated = true),
            BondCashFlow(at(2_250_000_000), d("1000"), BondCashFlow.Kind.PRINCIPAL),
        )
        store.saveCashFlows(bond, flows, hasUndeterminedCoupons = true, updatedAt = at(1_780_000_000))

        val reloaded = assertNotNull(store.bond("SU26238RMFS4", "moex"))
        assertEquals(at(1_780_000_000), reloaded.flowsUpdatedAt)
        assertTrue(reloaded.hasUndeterminedCoupons)
        assertEquals(flows, reloaded.cashFlows()) // scale included
    }

    @Test
    fun missingOrCorruptSchedulesDecodeSafely() {
        assertTrue(BondEntity().cashFlows().isEmpty())
        assertTrue(BondEntity(cashFlowsJSON = "not json").cashFlows().isEmpty())
        val tolerant = BondEntity(
            cashFlowsJSON = """[{"date":1000,"amount":"35.4","kind":"coupon"},{"date":1000,"amount":"bad","kind":"coupon"}]""",
        ).cashFlows()
        assertEquals(1, tolerant.size)
        assertFalse(tolerant.single().isEstimated)
    }

    @Test
    fun reorderPersistsTheExplicitOrder() = runTest {
        val first = addSample("A", "A", at(1))
        val second = addSample("B", "B", at(2))
        store.reorder(listOf(first, second))
        assertEquals(listOf("A", "B"), store.all().map { it.symbol })
        store.reorder(listOf(second, first))
        assertEquals(listOf("B", "A"), store.all().map { it.symbol })
    }

    @Test
    fun unStarringKeepsARowReferencedByAPositionAndDeletesOneWithout() = runTest {
        store.removeFromFavorites(addSample("HELD"), hasPosition = true)
        assertEquals(false, store.bond("HELD", "moex")?.isFavorite)

        store.removeFromFavorites(addSample("WATCH"), hasPosition = false)
        assertNull(store.bond("WATCH", "moex"))
    }

    @Test
    fun favoritesExcludeNonFavoriteRows() = runTest {
        addSample("FAV")
        store.setFavorite(addSample("CACHE"), false)
        assertEquals(listOf("FAV"), store.favorites("moex").map { it.symbol })
    }

    @Test
    fun purgeOrphansKeepsFavoritesAndPositionReferencedRows() = runTest {
        addSample("FAV")
        store.setFavorite(addSample("POS"), false)
        store.setFavorite(addSample("ORPH"), false)

        store.purgeOrphans("moex", setOf("POS"))

        assertNotNull(store.bond("FAV", "moex"))
        assertNotNull(store.bond("POS", "moex"))
        assertNull(store.bond("ORPH", "moex"))
    }

    @Test
    fun deleteRemovesTheBond() = runTest {
        store.delete(addSample())
        assertTrue(store.all().isEmpty())
    }
}

class PortfolioStoreTest : StoreTest() {
    private val store by lazy { PortfolioStore(database) }
    private val ladders by lazy { LadderStore(database) }
    private val strategies by lazy { BondStrategyStore(database) }

    @Test
    fun portfoliosArePerExchangeOldestFirst() = runTest {
        val first = store.createPortfolio("Мой портфель", "moex", now = at(1000))
        store.createPortfolio("Пенсионный", "moex", now = at(2000))
        assertEquals(listOf("Мой портфель", "Пенсионный"), store.portfolios("moex").map { it.name })

        store.rename(first, "Основной")
        assertEquals("Основной", store.portfolios("moex").first().name)
    }

    @Test
    fun positionsUpsertPerPortfolioAndSymbolAndANullPriceKeepsTheStoredOne() = runTest {
        val portfolio = store.createPortfolio("П", "moex")
        store.upsertPosition(portfolio.id, "moex", "SU26238RMFS4", "ОФЗ 26238", 10, d("547.5"))
        store.upsertPosition(portfolio.id, "moex", "SU26238RMFS4", "ОФЗ 26238", 12, null)
        val position = store.positions(portfolio.id).single()
        assertEquals(12, position.quantity)
        assertDec("547.5", position.purchasePricePerBond)
    }

    @Test
    fun negativeQuantityAndPriceClampToZero() = runTest {
        val portfolio = store.createPortfolio("П", "moex")
        val position = store.upsertPosition(portfolio.id, "moex", "A", "А", -5, d("-1"))
        assertEquals(0, position.quantity)
        assertDec("0", position.purchasePricePerBond)
        assertEquals(0, store.setQuantity(position, -1).quantity)
        assertDec("0", store.setPrice(position, d("-2")).purchasePricePerBond)
    }

    @Test
    fun theSameBondHoldsIndependentPositionsInDifferentPortfolios() = runTest {
        val main = store.createPortfolio("Основной", "moex")
        val pension = store.createPortfolio("Пенсионный", "moex")
        store.upsertPosition(main.id, "moex", "A", "А", 10)
        store.upsertPosition(pension.id, "moex", "A", "А", 3)
        assertEquals(10, store.position("A", main.id)?.quantity)
        assertEquals(3, store.position("A", pension.id)?.quantity)
        assertEquals(2, store.allPositions("moex").size)
        assertEquals(setOf("A"), store.positionSymbols("moex"))
    }

    @Test
    fun duplicatingAManualPortfolioCopiesThePositionsNotTheLadder() = runTest {
        val original = store.createPortfolio("Основной", "moex")
        store.upsertPosition(original.id, "moex", "A", "А", 10, d("990.5"))
        ladders.create("moex", original.id, "Лестница", at(1), 6, 4)

        val copy = store.duplicatePortfolio(original, "Основной (копия)")

        val copied = store.positions(copy.id).single()
        assertEquals("A", copied.symbol)
        assertEquals(10, copied.quantity)
        assertDec("990.5", copied.purchasePricePerBond)
        assertNull(ladders.ladder(copy.id))
        assertEquals(1, store.positions(original.id).size)
    }

    @Test
    fun duplicatingAStrategyManagedPortfolioCopiesTheFlagAndTheDrafts() = runTest {
        val original = store.createPortfolio("По стратегии", "moex", isStrategyManaged = true)
        store.upsertPosition(original.id, "moex", "A", "А", 10)
        ladders.create("moex", original.id, "Лестница", at(1), 6, 4, d("100000"), "[[]]")
        strategies.create("moex", original.id, "bullet", "Пуля", d("50000"), "{}")

        val copy = store.duplicatePortfolio(original, "Копия")

        assertTrue(copy.isStrategyManaged)
        assertEquals(listOf("A"), store.positions(copy.id).map { it.symbol })
        val ladder = assertNotNull(ladders.ladder(copy.id))
        assertDec("100000", ladder.budget)
        assertEquals("[[]]", ladder.rungsJSON)
        val strategy = strategies.strategies(copy.id).single()
        assertEquals("bullet", strategy.kindRaw)
        assertEquals("{}", strategy.payloadJSON)
        // The original keeps its own drafts.
        assertNotNull(ladders.ladder(original.id))
        assertEquals(1, strategies.strategies(original.id).size)
    }

    @Test
    fun setStrategyManagedFlipsThePortfolioType() = runTest {
        val portfolio = store.createPortfolio("П", "moex", isStrategyManaged = true)
        store.setStrategyManaged(portfolio, false)
        assertEquals(false, store.portfolio(portfolio.id)?.isStrategyManaged)
    }

    @Test
    fun deletingAPortfolioCascadesToItsPositionsAndLadder() = runTest {
        val portfolio = store.createPortfolio("П", "moex")
        val other = store.createPortfolio("Другой", "moex")
        store.upsertPosition(portfolio.id, "moex", "A", "А", 5)
        store.upsertPosition(other.id, "moex", "B", "Б", 1)
        ladders.create("moex", portfolio.id, "Лестница", at(1), 6, 4)

        store.deletePortfolio(portfolio)

        assertEquals(listOf("Другой"), store.portfolios("moex").map { it.name })
        assertEquals(listOf("B"), store.allPositions("moex").map { it.symbol })
        assertNull(ladders.ladder(portfolio.id))
    }

    @Test
    fun hasPositionSeesOnlyLivePositions() = runTest {
        val portfolio = store.createPortfolio("П", "moex")
        val position = store.upsertPosition(portfolio.id, "moex", "A", "А", 5)
        assertTrue(store.hasPosition("A", "moex"))
        store.setQuantity(position, 0)
        assertFalse(store.hasPosition("A", "moex"))
    }
}
