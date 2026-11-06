package com.mesterra.tradersuite.features

import com.mesterra.tradersuite.core.bonds.BondCashFlow
import com.mesterra.tradersuite.exchange.ExchangeID
import com.mesterra.tradersuite.exchange.ExchangeRegistry
import com.mesterra.tradersuite.persistence.BondEntity
import com.mesterra.tradersuite.persistence.BondPortfolioEntity
import com.mesterra.tradersuite.persistence.BondStore
import com.mesterra.tradersuite.persistence.BondStrategyStore
import com.mesterra.tradersuite.persistence.LadderStore
import com.mesterra.tradersuite.persistence.PortfolioStore
import com.mesterra.tradersuite.persistence.cashFlows
import java.math.BigDecimal
import java.time.DayOfWeek
import java.time.YearMonth
import java.util.Locale
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest

private val NOW = mskDay(2026, 7, 5)

class PortfolioListViewModelTest : DatabaseTest() {
    private val store by lazy { PortfolioStore(database) }
    private val ladders by lazy { LadderStore(database) }
    private val strategies by lazy { BondStrategyStore(database) }
    private val model by lazy { PortfolioListViewModel(store, ExchangeID.MOEX, ladders, strategies) }

    @Test
    fun createTrimsTheNameAndFallsBackToTheDefault() = runTest {
        model.create("  Пенсионный  ", "Мой портфель")
        model.create("   ", "Мой портфель")
        assertEquals(setOf("Пенсионный", "Мой портфель"), model.portfolios.map { it.name }.toSet())
    }

    @Test
    fun deleteRemovesThePortfolioAndItsPositions() = runTest {
        val portfolio = model.create("П", "д")
        store.upsertPosition(portfolio.id, "moex", "A", "А", 5, d("100"))
        model.reload()
        assertEquals(1, model.rows.single().positionCount)
        assertDec("500", model.rows.single().totalCost)

        model.delete(portfolio)
        assertTrue(model.portfolios.isEmpty())
        assertTrue(store.allPositions("moex").isEmpty())
    }

    @Test
    fun duplicateUsesTheChosenNameBlankFallsBackToTheSuggestion() = runTest {
        val original = model.create("Основной", "д")
        assertEquals("Эксперимент", model.duplicate(original, "  Эксперимент  ", "Копия").name)
        assertEquals("Копия", model.duplicate(original, "   ", "Копия").name)
        assertEquals(3, model.portfolios.size)
    }

    @Test
    fun rowsSurfaceTheManagingStrategysNameManualStayBare() = runTest {
        val manual = model.create("Ручной", "д")
        val withBucket = model.create("Пуля-портфель", "д", isStrategyManaged = true, now = at(2))
        strategies.create("moex", withBucket.id, "bullet", "Пуля")
        val withLadder = model.create("Лестничный", "д", isStrategyManaged = true, now = at(3))
        ladders.create("moex", withLadder.id, "Лестница: 5 лет", NOW, 6, 10)
        model.reload()

        fun nameOf(portfolio: BondPortfolioEntity) = model.rows.first { it.portfolio.id == portfolio.id }.strategyName
        assertNull(nameOf(manual))
        assertEquals("Пуля", nameOf(withBucket))
        assertEquals("Лестница: 5 лет", nameOf(withLadder))
    }

    @Test
    fun theListIsScopedToItsExchange() = runTest {
        store.createPortfolio("US", "cme")
        model.reload()
        assertTrue(model.portfolios.isEmpty())
    }
}

class BondPortfolioViewModelTest : DatabaseTest() {
    private val store by lazy { PortfolioStore(database) }
    private val bondStore by lazy { BondStore(database) }
    private val ladderStore by lazy { LadderStore(database) }
    private val strategyStore by lazy { BondStrategyStore(database) }
    private lateinit var portfolio: BondPortfolioEntity

    private suspend fun prepare() {
        portfolio = store.createPortfolio("Тестовый", "moex")
    }

    private suspend fun makeModel(registry: ExchangeRegistry = ExchangeRegistry()) =
        BondPortfolioViewModel(portfolio.id, store, bondStore, ladderStore, strategyStore, registry).also { it.reload() }

    private suspend fun addCachedBond(
        symbol: String,
        name: String,
        flows: List<BondCashFlow>? = null,
        isFavorite: Boolean = false,
    ): BondEntity {
        val bond = bondStore.add(
            "moex", symbol, symbol, name, "RUB", d("1000"), d("35.4"), d("7.1"), 182, null, mskDay(2028, 8, 10),
            null, null, null, 1, "government", isFavorite, NOW,
        )
        return if (flows != null) bondStore.saveCashFlows(bond, flows, updatedAt = NOW) else bond
    }

    private suspend fun addPosition(symbol: String, name: String, quantity: Int, price: BigDecimal? = null) {
        store.upsertPosition(portfolio.id, "moex", symbol, name, quantity, price, NOW)
    }

    @Test
    fun positionsBelongToThisPortfolioOnly() = runTest {
        prepare()
        addCachedBond("A", "А")
        addPosition("A", "А", 10)
        val other = store.createPortfolio("Другой", "moex")
        store.upsertPosition(other.id, "moex", "B", "Б", 5)

        val model = makeModel()
        assertEquals(listOf("A"), model.positions.map { it.symbol })
        assertTrue(model.isHeld("A"))
        assertFalse(model.isHeld("B"))
    }

    @Test
    fun editsPersistAndClearedPositionsLeaveOnReload() = runTest {
        prepare()
        addCachedBond("A", "А")
        addPosition("A", "А", 15)
        val model = makeModel()
        assertEquals("15", model.quantityTexts["A"])

        model.setQuantityText("7", "A")
        model.setPriceText("1017,7", "A")
        val position = assertNotNull(store.position("A", portfolio.id))
        assertEquals(7, position.quantity)
        assertDec("1017.7", position.purchasePricePerBond)
        assertDec("7123.9", model.positionCost(position))
        assertDec("7123.9", model.totalCost())

        // Clearing keeps the row visible until reload (no mid-edit deletion)...
        model.setQuantityText("", "A")
        assertEquals(1, model.positions.size)
        // ...after reload the position AND the unreferenced cache row are gone.
        model.reload()
        assertTrue(model.positions.isEmpty())
        assertNull(store.position("A", portfolio.id))
        assertNull(bondStore.bond("A", "moex"))
    }

    @Test
    fun reloadKeepsTheCacheRowOfAFavoriteWhosePositionWasCleared() = runTest {
        prepare()
        addCachedBond("FAV", "Избранная", isFavorite = true)
        addPosition("FAV", "Избранная", 3)
        val model = makeModel()
        model.removePosition("FAV")
        assertTrue(model.positions.isEmpty())
        assertNotNull(bondStore.bond("FAV", "moex"))
    }

    @Test
    fun reloadKeepsCacheRowsAStrategyDraftReferences() = runTest {
        prepare()
        addCachedBond("DRAFT", "В черновике")
        val rungs = DraftJson.encodeToString(listOf(listOf(RungBond("DRAFT", "В черновике", null, "1000"))))
        ladderStore.create("moex", portfolio.id, "Л", NOW, 6, 1, rungsJSON = rungs)
        makeModel()
        assertNotNull(bondStore.bond("DRAFT", "moex"))
    }

    @Test
    fun addingFromSearchCreatesAHoldingOnlyRowAndThePosition() = runTest {
        prepare()
        val model = makeModel()
        assertTrue(model.addPosition(bondSummary("NEW", "Новая"), 12, d("1017.7"), NOW))
        val position = assertNotNull(store.position("NEW", portfolio.id))
        assertEquals(12, position.quantity)
        assertDec("1017.7", position.purchasePricePerBond)
        assertEquals(false, bondStore.bond("NEW", "moex")?.isFavorite)

        // Quantity is mandatory.
        assertFalse(model.addPosition(bondSummary("ZERO", "Ноль"), 0, now = NOW))
        assertNull(store.position("ZERO", portfolio.id))
    }

    @Test
    fun theCalendarMergesPositionsByDateScaledByQuantity() = runTest {
        prepare()
        addCachedBond("A", "Бонд А", listOf(coupon(mskDay(2026, 8, 10), "30"), principal(mskDay(2026, 9, 9), "1000")))
        addCachedBond("B", "Бонд Б", listOf(coupon(mskDay(2026, 8, 10), "40"), coupon(mskDay(2026, 8, 25), "40")))
        addPosition("A", "Бонд А", 10)
        addPosition("B", "Бонд Б", 5)

        val model = makeModel()
        val months = model.monthSections(NOW)
        assertEquals(2, months.size)
        assertDec("500", months[0].payments[0].amount) // 10×30 + 5×40
        assertEquals(listOf("Бонд А", "Бонд Б"), months[0].payments[0].sources)
        assertDec("700", months[0].total)
        assertDec("10000", months[1].total)
        assertDec("10700", model.totalIncome(NOW))
        assertEquals(mskDay(2026, 8, 10), model.nextPayment(NOW)?.date)
    }

    @Test
    fun weekendCouponsAppearOnTheNextBusinessDay() = runTest {
        prepare()
        // 2026-07-05 (== NOW) is a Sunday: the payout really lands Monday.
        addCachedBond("SUN", "Воскресная", listOf(coupon(mskDay(2026, 7, 5), "10")))
        addPosition("SUN", "Воскресная", 10)
        val next = assertNotNull(makeModel().nextPayment(NOW))
        assertEquals(mskDay(2026, 7, 6), next.date)
        assertDec("100", next.amount)
    }

    @Test
    fun annualYieldIsNextYearCouponsOverTheCostBasisSkippingPositionsWithoutData() = runTest {
        prepare()
        // 10 bonds @ 900: two coupons of 35 land within a year (the third is past the horizon, the
        // principal is a capital return, not income).
        addCachedBond(
            "A", "А",
            listOf(
                coupon(mskDay(2026, 10, 1), "35"), coupon(mskDay(2027, 4, 1), "35"),
                coupon(mskDay(2027, 10, 1), "35"), principal(mskDay(2028, 8, 10), "1000"),
            ),
        )
        addPosition("A", "А", 10, d("900"))
        addCachedBond("B", "Б") // no schedule: skipped from BOTH sides
        addPosition("B", "Б", 100, d("500"))

        val yieldPercent = assertNotNull(makeModel().approximateAnnualYieldPercent(NOW))
        assertTrue(yieldPercent > d("7.77") && yieldPercent < d("7.78"), "$yieldPercent")
    }

    @Test
    fun annualYieldFallsBackToTheFaceValue() = runTest {
        prepare()
        addCachedBond("A", "А", listOf(coupon(mskDay(2026, 10, 1), "40")))
        addPosition("A", "А", 5) // face 1000
        assertDec("4", makeModel().approximateAnnualYieldPercent(NOW)) // 40 × 5 / (1000 × 5)
    }

    @Test
    fun deleteRemovesThePortfolioWithItsPositionsAndStrategy() = runTest {
        prepare()
        addCachedBond("A", "А")
        addPosition("A", "А", 3)
        strategyStore.create("moex", portfolio.id, "bullet", "Пуля")
        assertTrue(makeModel().deletePortfolio())
        assertTrue(store.portfolios("moex").isEmpty())
        assertTrue(store.allPositions("moex").isEmpty())
        assertTrue(strategyStore.all("moex").isEmpty())
    }

    @Test
    fun renameTrimsAndIgnoresBlankInput() = runTest {
        prepare()
        val model = makeModel()
        model.rename("  Новый портфель  ")
        assertEquals("Новый портфель", model.portfolio?.name)
        model.rename("   ")
        assertEquals("Новый портфель", store.portfolio(portfolio.id)?.name)
    }

    @Test
    fun duplicateReturnsTheFinalName() = runTest {
        prepare()
        val model = makeModel()
        assertEquals("Копия", model.duplicate(" ", "Копия", NOW))
        assertEquals(2, model.portfolioCount)
    }

    @Test
    fun missingSchedulesAreFetchedAndCached() = runTest {
        prepare()
        addCachedBond("A", "Бонд А")
        addPosition("A", "Бонд А", 3)
        val flows = listOf(coupon(mskDay(2026, 8, 10), "30"))
        val model = makeModel(ExchangeRegistry(listOf(FakeBondAdapter(flowsBySymbol = mapOf("A" to flows)))))
        model.loadMissingSchedules(NOW)
        assertEquals(flows, bondStore.bond("A", "moex")?.cashFlows())
        assertDec("90", model.totalIncome(NOW))
    }

    @Test
    fun aDryCacheRefetches() = runTest {
        prepare()
        // Cached long ago, ends before NOW: the coupon-reset truncation.
        val bond = addCachedBond("A", "Бонд А")
        bondStore.saveCashFlows(bond, listOf(coupon(mskDay(2026, 6, 1), "30")), updatedAt = mskDay(2026, 2, 1))
        addPosition("A", "Бонд А", 2)
        val fresh = listOf(coupon(mskDay(2026, 6, 1), "30"), coupon(mskDay(2026, 12, 1), "45"))
        val model = makeModel(ExchangeRegistry(listOf(FakeBondAdapter(flowsBySymbol = mapOf("A" to fresh)))))
        assertDec("0", model.totalIncome(NOW)) // the reported bug
        model.loadMissingSchedules(NOW)
        assertDec("90", model.totalIncome(NOW)) // 45 × 2, future only
    }

    @Test
    fun aDryCacheFetchedWithinTheLastDayIsLeftAlone() = runTest {
        prepare()
        val bond = addCachedBond("A", "Бонд А")
        bondStore.saveCashFlows(bond, listOf(coupon(mskDay(2026, 6, 1), "30")), updatedAt = NOW)
        addPosition("A", "Бонд А", 2)
        val model = makeModel(
            ExchangeRegistry(listOf(FakeBondAdapter(flowsBySymbol = mapOf("A" to listOf(coupon(mskDay(2026, 12, 1), "45")))))),
        )
        model.loadMissingSchedules(NOW)
        assertDec("0", model.totalIncome(NOW)) // the fresh-but-dry cache means the bond has matured
    }

    @Test
    fun searchFindsBondsOfTheMarketByName() = runTest {
        prepare()
        val model = makeModel(ExchangeRegistry(listOf(FakeBondAdapter(listOf(bondSummary("B", "Бонд Б", "B"), bondSummary("A", "Бонд А", "A"))))))
        model.search("бонд")
        assertEquals(listOf("A", "B"), model.searchResults.map { it.symbol })
        model.search(" ")
        assertTrue(model.searchResults.isEmpty())
    }
}

class MonthGridTest {
    @Test
    fun cellsAlignDayOneToItsWeekdayColumn() {
        // August 2026 starts on a Saturday.
        val august = YearMonth.of(2026, 8)
        val cells = MonthGrid.monthCells(august, DayOfWeek.MONDAY)
        assertTrue(cells.take(5).all { it == null })
        assertEquals(1, cells[5])
        assertEquals(5 + 31, cells.size)
        assertEquals(31, cells.last())

        val sundayFirst = MonthGrid.monthCells(august, DayOfWeek.SUNDAY)
        assertTrue(sundayFirst.take(6).all { it == null })
        assertEquals(1, sundayFirst[6])
    }

    @Test
    fun weekdaySymbolsRotateToTheFirstDay() {
        val symbols = MonthGrid.weekdaySymbols(DayOfWeek.MONDAY, Locale.forLanguageTag("ru-RU"))
        assertEquals(7, symbols.size)
        assertEquals("П", symbols.first())
        assertEquals("В", symbols.last())
    }
}
