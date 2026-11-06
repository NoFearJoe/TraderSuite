package com.mesterra.tradersuite.features

import com.mesterra.tradersuite.exchange.BondSummary
import com.mesterra.tradersuite.exchange.ExchangeRegistry
import com.mesterra.tradersuite.persistence.BondLadderEntity
import com.mesterra.tradersuite.persistence.BondPortfolioEntity
import com.mesterra.tradersuite.persistence.BondStore
import com.mesterra.tradersuite.persistence.BondStrategyStore
import com.mesterra.tradersuite.persistence.LadderStore
import com.mesterra.tradersuite.persistence.PortfolioStore
import java.math.BigDecimal
import java.time.Duration
import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest

private val NOW = mskDay(2026, 7, 5)

private fun plain(symbol: String, name: String, maturity: Instant?) =
    bondSummary(symbol, name, symbol, couponValue = null, couponPercent = null, couponPeriodDays = null, nextCoupon = null, maturity = maturity, accrued = null)

class BondLadderTest : DatabaseTest() {
    private val ladderStore by lazy { LadderStore(database) }
    private val bondStore by lazy { BondStore(database) }
    private val portfolioStore by lazy { PortfolioStore(database) }
    private lateinit var portfolio: BondPortfolioEntity

    private suspend fun prepare() {
        portfolio = portfolioStore.createPortfolio("Тестовый", "moex")
    }

    private suspend fun addPosition(symbol: String, name: String, maturity: Instant?, quantity: Int, price: BigDecimal? = null) {
        bondStore.add("moex", symbol, symbol, name, "RUB", d("1000"), null, null, 0, null, maturity, null, null, null, isFavorite = false)
        portfolioStore.upsertPosition(portfolio.id, "moex", symbol, name, quantity, price, NOW)
    }

    private suspend fun create(termYears: Int, now: Instant = NOW, target: BondPortfolioEntity = portfolio): BondLadderEntity =
        LadderStrategy.createLadder(target, termYears, 6, "Лестница", ladderStore, portfolioStore, bondStore, now)

    private suspend fun editor(id: java.util.UUID = portfolio.id) =
        LadderEditorViewModel(id, ladderStore, portfolioStore, bondStore, ExchangeRegistry()).also { it.load() }

    @Test
    fun rungTargetsStepByMonthsFromTheStartDate() {
        assertEquals(
            listOf(mskDay(2027, 1, 5), mskDay(2027, 7, 5), mskDay(2028, 1, 5)),
            LadderGrid.targetDates(NOW, 6, 3),
        )
    }

    @Test
    fun theLadderIsCreatedFromThisPortfoliosPositions() = runTest {
        prepare()
        addPosition("NEAR", "Близкая", mskDay(2027, 7, 20), 5, d("990.5")) // near rung 1 of 2y/6m
        addPosition("FAR", "Дальняя", mskDay(2041, 5, 15), 3) // far outside the grid
        val other = portfolioStore.createPortfolio("Другой", "moex")
        portfolioStore.upsertPosition(other.id, "moex", "ALIEN", "Чужая", 1)

        val ladder = create(2)
        assertEquals(portfolio.id, ladder.portfolioID)
        assertEquals(4, ladder.rungCount)

        val editor = editor()
        assertEquals(listOf("NEAR"), editor.bonds(1).map { it.symbol })
        assertEquals("990.5", editor.bonds(1).single().priceString)
        val seated = (0 until 4).flatMap { rung -> editor.bonds(rung).map { it.symbol } }.toSet()
        assertFalse("FAR" in seated)
        assertFalse("ALIEN" in seated)
        // The left-out position is visible, not silently dropped.
        assertEquals(listOf("FAR"), editor.unassignedPositions.map { it.symbol })
    }

    @Test
    fun editsStayADraftAndResetReSeedsFromThePortfolio() = runTest {
        prepare()
        addPosition("NEAR", "Близкая", mskDay(2027, 7, 20), 5, d("990.5"))
        create(2)
        val editor = editor()

        editor.removeBond(0, 1)
        assertTrue(editor.bonds(1).isEmpty())
        assertEquals(5, portfolioStore.position("NEAR", portfolio.id)?.quantity) // untouched

        editor.resetToPortfolio()
        assertEquals(listOf("NEAR"), editor.bonds(1).map { it.symbol })
    }

    @Test
    fun applyReplacesThePortfolioWithTheAllocation() = runTest {
        prepare()
        addPosition("NEAR", "Близкая", mskDay(2027, 7, 20), 5, d("1000"))
        addPosition("FAR", "Дальняя", mskDay(2041, 5, 15), 3)
        create(1, mskDay(2026, 7, 20)) // 2 rungs; NEAR -> rung 1
        val editor = editor()
        assertFalse(editor.applyToPortfolio(now = NOW)) // no budget yet: a no-op

        editor.setBudget("100000")
        assertTrue(editor.applyToPortfolio(now = NOW))
        assertEquals(50, portfolioStore.position("NEAR", portfolio.id)?.quantity) // 50 000 / 1000
        assertNull(portfolioStore.position("FAR", portfolio.id))
    }

    @Test
    fun applyCanKeepTheBondsOutsideTheLadder() = runTest {
        prepare()
        addPosition("NEAR", "Близкая", mskDay(2027, 7, 20), 5, d("1000"))
        addPosition("FAR", "Дальняя", mskDay(2041, 5, 15), 3)
        create(1, mskDay(2026, 7, 20))
        val editor = editor()
        assertEquals(1, editor.emptyRungCount) // the confirmation warns about it

        editor.setBudget("100000")
        assertTrue(editor.applyToPortfolio(keepingUnassigned = true, now = NOW))
        assertEquals(50, portfolioStore.position("NEAR", portfolio.id)?.quantity)
        assertEquals(3, portfolioStore.position("FAR", portfolio.id)?.quantity)
    }

    @Test
    fun deletingTheStrategyRemovesTheLadderNotThePortfolio() = runTest {
        prepare()
        addPosition("NEAR", "Близкая", mskDay(2027, 7, 20), 5)
        create(1)
        assertTrue(editor().deleteStrategy())
        assertNull(ladderStore.ladder(portfolio.id))
        assertEquals(1, portfolioStore.positions(portfolio.id).size)
    }

    @Test
    fun deletingTheStrategyConvertsAManagedPortfolioToManual() = runTest {
        val managed = portfolioStore.createPortfolio("По стратегии", "moex", isStrategyManaged = true)
        create(1, target = managed)
        assertTrue(editor(managed.id).deleteStrategy())
        assertEquals(false, portfolioStore.portfolio(managed.id)?.isStrategyManaged)
    }

    @Test
    fun aBondFromThePickerGetsACacheRowAndAMarkedFallbackPrice() = runTest {
        prepare()
        create(1)
        val editor = editor()
        editor.addBond(plain("NEW", "Новая", mskDay(2027, 1, 7)), 0)
        assertEquals(false, bondStore.bond("NEW", "moex")?.isFavorite)
        assertTrue("NEW" in assertNotNull(editor.ladder).rungSymbols)
        // No market price on the summary: it falls back to the face and the row is MARKED.
        assertEquals("1000", editor.bonds(0).last().priceString)
        assertEquals(true, editor.bonds(0).last().isPriceFallback)
        assertTrue(editor.hasFallbackPrices)

        // Typing a price clears the stale warning.
        editor.setPrice("980", 0, 0)
        assertNull(editor.bonds(0).last().isPriceFallback)
        assertFalse(editor.hasFallbackPrices)
    }

    @Test
    fun aPickedBondPreFillsTheCurrentMarketPricePlusAccrued() = runTest {
        prepare()
        create(1)
        val editor = editor()
        editor.addBond(bondSummary("TRD", "Торгуемая", "TRD", maturity = mskDay(2027, 1, 7), accrued = d("12.5"), lastPricePercent = d("95.5")), 0)
        // 1000 × 95.5 % + 12.5 НКД = 967.5; a real market price, no warning.
        assertEquals("967.5", editor.bonds(0).single().priceString)
        assertNull(editor.bonds(0).single().isPriceFallback)
        assertFalse(editor.hasFallbackPrices)
    }

    @Test
    fun theDraftSurvivesReopening() = runTest {
        prepare()
        create(1)
        val editor = editor()
        editor.setBudget("100000")
        editor.addBond(plain("NEW", "Новая", mskDay(2027, 1, 7)), 0)
        val reopened = editor()
        assertEquals("100000", reopened.budgetText)
        assertEquals(listOf("NEW"), reopened.bonds(0).map { it.symbol })
    }

    @Test
    fun rungCandidatesSitWithinAWeekOfTheTargetDate() {
        val target = mskDay(2027, 7, 5)
        val bonds = listOf(
            plain("IN", "В окне", mskDay(2027, 7, 9)),
            plain("EDGE", "На границе", mskDay(2027, 7, 12)),
            plain("OUT", "Вне окна", mskDay(2027, 7, 20)),
            plain("NODATE", "Без даты", null),
        )
        assertEquals(listOf("IN", "EDGE"), LadderEditorViewModel.candidates(bonds, target, "").map { it.symbol })
        assertEquals(listOf("EDGE"), LadderEditorViewModel.candidates(bonds, target, "гран").map { it.symbol })
    }

    @Test
    fun theBudgetSplitsAcrossAllRungsAndARungsSliceAcrossItsBonds() = runTest {
        prepare()
        create(1) // 2 rungs
        val editor = editor()
        editor.setBudget("100000")
        assertNull(editor.output) // no bonds seated yet

        editor.addBond(plain("A", "А", mskDay(2027, 1, 7)), 0)
        editor.addBond(plain("B", "Б", mskDay(2027, 1, 3)), 0)
        editor.setPrice("1000", 0, 0)
        editor.setPrice("1000", 1, 0)

        val output = assertNotNull(editor.output)
        assertDec("50000", output.perRungBudget)
        assertEquals(1, output.rungAllocations.size) // the empty rung is a gap, not a row
        assertEquals(listOf(25, 25), output.rungAllocations[0].entries.map { it.quantity })
        assertDec("50000", output.rungAllocations[0].cost)
        assertDec("50000", output.totalCost)
        assertDec("50000", output.remainder) // the empty rung's slice stays unspent

        // An invalid price on any seated bond kills the output.
        editor.setPrice("", 1, 0)
        assertNull(editor.output)
    }
}

class BondStrategyEditorTest : DatabaseTest() {
    private val base = at(1_750_000_000)
    private fun years(n: Long) = base + Duration.ofDays(n * 365)
    private val strategyStore by lazy { BondStrategyStore(database) }
    private val portfolioStore by lazy { PortfolioStore(database) }
    private val bondStore by lazy { BondStore(database) }
    private lateinit var portfolio: BondPortfolioEntity

    private suspend fun prepare() {
        portfolio = portfolioStore.createPortfolio("Тест", "moex")
    }

    private suspend fun addPosition(symbol: String, maturity: Instant?, price: String = "1000", nextCoupon: Instant? = null) {
        bondStore.add(
            "moex", symbol, symbol, symbol, "RUB", d("1000"), d("35"), d("7"), 182, nextCoupon, maturity, null, null, d("0"),
            isFavorite = false, now = base,
        )
        portfolioStore.upsertPosition(portfolio.id, "moex", symbol, symbol, 10, d(price), base)
    }

    private suspend fun editor(
        kind: BondStrategyKind,
        registry: ExchangeRegistry = ExchangeRegistry(),
        target: BondPortfolioEntity = portfolio,
        create: Boolean = true,
    ): BondStrategyEditorViewModel {
        if (create) BondBucketStrategyFactory.create(kind, target, "Имя", strategyStore, portfolioStore, bondStore, base)
        return BondStrategyEditorViewModel(target.id, kind.rawValue, strategyStore, portfolioStore, bondStore, registry) { base }
            .also { it.load() }
    }

    @Test
    fun bulletSeedsOnlyPositionsMaturingInsideTheWindow() = runTest {
        prepare()
        addPosition("NEAR", years(3))
        addPosition("FAR", years(8))
        val model = editor(BondStrategyKind.BULLET)
        assertEquals(1, model.bucketCount)
        assertEquals(listOf("NEAR"), model.bonds(0).map { it.symbol })
        assertEquals(listOf("FAR"), model.unassignedPositions.map { it.symbol })
    }

    @Test
    fun barbellClassifiesIntoShortAndLongSkippingTheMiddle() = runTest {
        prepare()
        addPosition("SHORT", years(2))
        addPosition("MID", years(6))
        addPosition("LONG", years(12))
        val model = editor(BondStrategyKind.BARBELL)
        assertEquals(2, model.bucketCount)
        assertEquals(listOf("SHORT"), model.bonds(0).map { it.symbol })
        assertEquals(listOf("LONG"), model.bonds(1).map { it.symbol })
        assertEquals(listOf("MID"), model.unassignedPositions.map { it.symbol })
    }

    @Test
    fun incomeTakesEveryPositionAndReportsCoverage() = runTest {
        prepare()
        addPosition("AUG", years(5), nextCoupon = at(1_755_000_000))
        val model = editor(BondStrategyKind.INCOME)
        assertEquals(listOf("AUG"), model.bonds(0).map { it.symbol })
        assertEquals(2, model.coveredMonths.size) // a semiannual payer covers two months
    }

    @Test
    fun barbellAllocationSplitsTheBudgetByTheShare() = runTest {
        prepare()
        addPosition("SHORT", years(2))
        addPosition("LONG", years(12))
        val model = editor(BondStrategyKind.BARBELL)
        model.setShortShare(60)
        model.setBudget("100000")
        val output = assertNotNull(model.output)
        assertEquals(60, output.bucketAllocations[0].entries[0].quantity)
        assertEquals(40, output.bucketAllocations[1].entries[0].quantity)
        assertDec("100000", output.totalCost)
        assertDec("0", output.remainder)
    }

    @Test
    fun parametersClampToTheirRanges() = runTest {
        prepare()
        val model = editor(BondStrategyKind.BARBELL)
        model.setShortShare(5)
        assertEquals(10, model.payload.shortSharePercent)
        model.setShortMaxYears(20)
        assertEquals(10, model.payload.shortMaxYears)
        model.setLongMinYears(2) // can't go below the short bucket's maximum
        assertEquals(10, model.payload.longMinYears)
    }

    @Test
    fun applyReplacesThePortfolioKeepSparesTheRest() = runTest {
        prepare()
        addPosition("NEAR", years(3))
        addPosition("FAR", years(8))
        val model = editor(BondStrategyKind.BULLET)
        model.setBudget("50000")

        assertTrue(model.applyToPortfolio(keepingUnassigned = true))
        assertEquals(setOf("NEAR", "FAR"), portfolioStore.positions(portfolio.id).map { it.symbol }.toSet())
        assertEquals(50, portfolioStore.position("NEAR", portfolio.id)?.quantity) // 50 000 / 1000

        assertTrue(model.applyToPortfolio(keepingUnassigned = false))
        assertEquals(listOf("NEAR"), portfolioStore.positions(portfolio.id).map { it.symbol })
    }

    @Test
    fun resetReSeedsAndEditsPersistIntoTheEntity() = runTest {
        prepare()
        addPosition("NEAR", years(3))
        val model = editor(BondStrategyKind.BULLET)
        model.removeBond(0, 0)
        assertTrue(model.bonds(0).isEmpty())
        assertTrue(assertNotNull(strategyStore.strategy(portfolio.id, "bullet")).decodedPayload().buckets[0].isEmpty())

        model.resetToPortfolio()
        assertEquals(listOf("NEAR"), model.bonds(0).map { it.symbol })

        // A fresh editor over the same row restores the state.
        assertEquals(listOf("NEAR"), editor(BondStrategyKind.BULLET, create = false).bonds(0).map { it.symbol })
    }

    @Test
    fun deletingTheStrategyConvertsAManagedPortfolioToManual() = runTest {
        val managed = portfolioStore.createPortfolio("По стратегии", "moex", isStrategyManaged = true)
        val model = editor(BondStrategyKind.BULLET, target = managed)
        assertTrue(model.deleteStrategy())
        assertTrue(strategyStore.strategies(managed.id).isEmpty())
        assertEquals(false, portfolioStore.portfolio(managed.id)?.isStrategyManaged)
    }

    @Test
    fun incomeAutoFillGreedilyCoversTheOpenMonths() = runTest {
        prepare()
        val far = at(1_950_000_000)
        // Market bonds with next coupons spaced 30 days apart, each covering 2 months.
        val list: List<BondSummary> = (0 until 6).map { index ->
            bondSummary(
                "M${index + 1}", "M${index + 1}", "M${index + 1}", accrued = d("0"), listingLevel = null,
                nextCoupon = base + Duration.ofDays(index * 30L + 5), maturity = far,
            )
        }
        val model = editor(BondStrategyKind.INCOME, ExchangeRegistry(listOf(FakeBondAdapter(list))))
        assertTrue(model.autoFillIncome())
        assertEquals(12, model.coveredMonths.size)
        assertEquals(6, model.bonds(0).size)
    }

    @Test
    fun candidatesRespectTheBucketsWindowAndWhatsSeated() = runTest {
        prepare()
        val list = listOf(
            bondSummary("IN", "В окне", "IN", maturity = years(3)),
            bondSummary("OUT", "Вне окна", "OUT", maturity = years(9)),
        )
        val model = editor(BondStrategyKind.BULLET, ExchangeRegistry(listOf(FakeBondAdapter(list))))
        assertEquals(listOf("IN"), model.candidates(0, "").map { it.symbol })
        model.addBond(list[0], 0)
        assertTrue(model.candidates(0, "").isEmpty())
    }
}
