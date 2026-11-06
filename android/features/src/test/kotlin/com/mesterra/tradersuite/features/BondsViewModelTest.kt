package com.mesterra.tradersuite.features

import com.mesterra.tradersuite.core.bonds.BondCashFlow
import com.mesterra.tradersuite.core.bonds.YieldCompounding
import com.mesterra.tradersuite.exchange.BondCategory
import com.mesterra.tradersuite.exchange.ExchangeID
import com.mesterra.tradersuite.exchange.ExchangeRegistry
import com.mesterra.tradersuite.persistence.BondStore
import com.mesterra.tradersuite.persistence.CalcDraftStore
import com.mesterra.tradersuite.persistence.PortfolioStore
import com.mesterra.tradersuite.persistence.cashFlows
import java.math.BigDecimal
import java.time.Duration
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest

private fun approx(expected: String, value: BigDecimal?, tolerance: String = "0.0001") =
    assertTrue(value != null && (value - d(expected)).abs() <= d(tolerance), "expected $expected, got $value")

class BondsViewModelTest : DatabaseTest() {
    private val store by lazy { BondStore(database) }
    private val portfolioStore by lazy { PortfolioStore(database) }
    private val adapter = FakeBondAdapter(
        listOf(bondSummary(), bondSummary("RU000A105EX7", "Корп БО-01", "RU000A105EX7")),
    )
    private val model by lazy { BondsViewModel(store, portfolioStore, ExchangeRegistry(listOf(adapter))) }
    private val moex = ExchangeID.MOEX

    @Test
    fun searchFiltersByNameAndIsinAndFetchesTheListOnce() = runTest {
        model.search("офз", moex)
        assertEquals(listOf("SU26238RMFS4"), model.searchResults.map { it.symbol })
        model.search("105ex7", moex)
        assertEquals(listOf("RU000A105EX7"), model.searchResults.map { it.symbol })
        model.search("  ", moex)
        assertTrue(model.searchResults.isEmpty())
        assertEquals(1, adapter.listFetches)
    }

    @Test
    fun addStoresTheBondAndDeduplicates() = runTest {
        assertTrue(model.add(bondSummary(), moex))
        assertTrue(model.add(bondSummary(), moex)) // re-add: update, not dup
        assertEquals(1, model.count(moex))
        assertTrue(model.isTracked("SU26238RMFS4", moex))
        val bond = model.bonds(moex).single()
        assertDec("1000", bond.faceValue)
        assertEquals(182, bond.couponPeriodDays)
        assertEquals("RU000A1038V6", bond.isin)
        assertEquals("government", bond.categoryRaw)
        assertEquals(BondCategory.GOVERNMENT, BondDetail.of(bond)?.category)
    }

    @Test
    fun sortOrderAppliesToResultsAndReSortsOnChange() = runTest {
        val sortable = BondsViewModel(
            store, portfolioStore,
            ExchangeRegistry(
                listOf(
                    FakeBondAdapter(
                        listOf(
                            bondSummary("B", "Бонд Б", "B", couponPercent = d("12"), maturity = at(2_400_000_000)),
                            bondSummary("A", "Бонд А", "A", couponPercent = d("8"), maturity = at(2_100_000_000)),
                            bondSummary("C", "Бонд В", "C", couponPercent = null, maturity = null),
                        ),
                    ),
                ),
            ),
        )
        fun symbols() = sortable.searchResults.map { it.symbol }
        sortable.search("бонд", moex)
        assertEquals(listOf("A", "B", "C"), symbols()) // name А->Я (default)

        sortable.changeSort(BondSortOrder(BondSortOrder.Field.NAME, false))
        assertEquals(listOf("C", "B", "A"), symbols())
        sortable.changeSort(BondSortOrder(BondSortOrder.Field.COUPON, false))
        assertEquals(listOf("B", "A", "C"), symbols()) // 12% > 8%, unknown last
        sortable.changeSort(BondSortOrder(BondSortOrder.Field.COUPON, true))
        assertEquals(listOf("A", "B", "C"), symbols()) // unknown STILL last
        sortable.changeSort(BondSortOrder(BondSortOrder.Field.MATURITY, true))
        assertEquals(listOf("A", "B", "C"), symbols())
        sortable.changeSort(BondSortOrder(BondSortOrder.Field.MATURITY, false))
        assertEquals(listOf("B", "A", "C"), symbols()) // unknown STILL last
    }

    @Test
    fun pickingASortFieldAppliesItsDirectionAndAgainFlipsIt() {
        model.selectSortField(BondSortOrder.Field.COUPON)
        assertEquals(BondSortOrder(BondSortOrder.Field.COUPON, false), model.sortOrder)
        model.selectSortField(BondSortOrder.Field.COUPON)
        assertEquals(BondSortOrder(BondSortOrder.Field.COUPON, true), model.sortOrder)
        model.selectSortField(BondSortOrder.Field.MATURITY)
        assertEquals(BondSortOrder(BondSortOrder.Field.MATURITY, true), model.sortOrder)
    }

    @Test
    fun removeDeletesTheTrackedBond() = runTest {
        model.add(bondSummary(), moex)
        model.remove(model.bonds(moex).single())
        assertTrue(model.bonds.isEmpty())
    }

    @Test
    fun removeTrackedUntracksBySymbol() = runTest {
        model.add(bondSummary(), moex)
        assertTrue(model.removeTracked("SU26238RMFS4", moex))
        assertFalse(model.isTracked("SU26238RMFS4", moex))
        assertFalse(model.removeTracked("SU26238RMFS4", moex)) // a no-op, not an error
    }

    @Test
    fun unStarringABondHeldByAPortfolioKeepsItsCacheRow() = runTest {
        model.add(bondSummary(), moex)
        val portfolio = portfolioStore.createPortfolio("П", "moex")
        portfolioStore.upsertPosition(portfolio.id, "moex", "SU26238RMFS4", "ОФЗ 26238", 10)

        model.remove(model.bonds(moex).single())
        assertTrue(model.bonds.isEmpty())
        assertEquals(false, store.bond("SU26238RMFS4", "moex")?.isFavorite)

        // Re-starring from search flips the flag back on the same row.
        assertTrue(model.add(bondSummary(), moex))
        assertEquals(true, store.bond("SU26238RMFS4", "moex")?.isFavorite)
        assertEquals(1, model.bonds.size)
    }

    @Test
    fun pricesForTrackedFavorites() = runTest {
        val priced = BondsViewModel(
            store, portfolioStore,
            ExchangeRegistry(
                listOf(
                    FakeBondAdapter(
                        listOf(
                            bondSummary(lastPricePercent = d("54.7"), priceChangePercent = d("0.12")),
                            bondSummary("NOPRICE", "Не торговалась", "NOPRICE"),
                        ),
                    ),
                ),
            ),
        )
        priced.add(bondSummary(), moex)
        priced.loadPrices(moex)
        val price = assertNotNull(priced.prices["SU26238RMFS4"])
        assertDec("54.7", price.percent)
        assertDec("0.12", price.changePercent)
        assertNull(priced.prices["NOPRICE"])
    }

    @Test
    fun reliabilityStarsInvertTheListingLevel() {
        assertEquals(3, BondReliability.stars(1))
        assertEquals(2, BondReliability.stars(2))
        assertEquals(1, BondReliability.stars(3))
        assertNull(BondReliability.stars(0))
        assertNull(BondReliability.stars(4))
        assertNull(BondReliability.stars(null))
    }

    @Test
    fun anExchangeWithoutABondCapabilityReportsAnError() = runTest {
        val bare = BondsViewModel(store, portfolioStore, ExchangeRegistry())
        bare.search("офз", moex)
        assertTrue(bare.searchResults.isEmpty())
        assertEquals(UiText(R.string.error_bonds_unavailable), bare.errorMessage)
    }
}

class BondsRegionPolicyTest {
    @Test
    fun ruGetsMoexTheEuroAreaEurexEveryoneElseUs() {
        assertEquals(ExchangeID.MOEX, BondsRegionPolicy.defaultExchange("RU"))
        assertEquals(ExchangeID.EUREX, BondsRegionPolicy.defaultExchange("DE"))
        assertEquals(ExchangeID.EUREX, BondsRegionPolicy.defaultExchange("FR"))
        assertEquals(ExchangeID.CME, BondsRegionPolicy.defaultExchange("US"))
        assertEquals(ExchangeID.CME, BondsRegionPolicy.defaultExchange("BR"))
        assertEquals(ExchangeID.CME, BondsRegionPolicy.defaultExchange(""))
    }

    @Test
    fun onlyRegionsWithNoHomeBondMarketGetTheNotice() {
        listOf("RU", "US", "DE", "IT").forEach { assertFalse(BondsRegionPolicy.showsUnsupportedRegionNotice(it), it) }
        listOf("BR", "JP", "").forEach { assertTrue(BondsRegionPolicy.showsUnsupportedRegionNotice(it), it) }
    }
}

/** Fixed settlement instant; whole-day offsets keep ACT/365 math exact. */
private val NOW = at(1_750_000_000)
private fun days(n: Long) = NOW + Duration.ofDays(n)

class BondDetailViewModelTest : DatabaseTest() {
    private val store by lazy { BondStore(database) }
    private val portfolioStore by lazy { PortfolioStore(database) }
    private val drafts by lazy { CalcDraftStore(database) }

    /** One-year bond: 50 coupon + 1000 principal in exactly 365 days. */
    private val simpleFlows = listOf(coupon(days(365), "50"), principal(days(365), "1000"))

    private suspend fun makeModel(
        offerDate: java.time.Instant? = null,
        buybackPrice: BigDecimal? = null,
        couponValue: BigDecimal? = null,
        couponPeriodDays: Int = 0,
        nextCouponDate: java.time.Instant? = null,
        accruedInterest: BigDecimal? = null,
        flows: List<BondCashFlow> = simpleFlows,
        withProvider: Boolean = true,
        listSummaries: List<com.mesterra.tradersuite.exchange.BondSummary> = emptyList(),
        undetermined: Boolean = false,
    ): BondDetailViewModel {
        val entity = store.add(
            "moex", "BOND1", "RU000TEST", "Тест-бонд", "RUB", d("1000"), couponValue, null, couponPeriodDays,
            nextCouponDate, days(365), offerDate, buybackPrice, accruedInterest, now = NOW,
        )
        val registry = if (withProvider) {
            ExchangeRegistry(listOf(FakeBondAdapter(listSummaries, mapOf("BOND1" to flows), if (undetermined) setOf("BOND1") else emptySet())))
        } else {
            ExchangeRegistry()
        }
        return BondDetailViewModel(assertNotNull(BondDetail.of(entity)), store, portfolioStore, registry, drafts)
            .also { it.refreshTrackedState() }
    }

    @Test
    fun theMarketsYieldConventionComesFromTheProvider() = runTest {
        val entity = store.add(
            "moex", "BOND1", "", "UST", "USD", d("100"), d("2.1875"), d("4.375"), 182, days(180), days(365), null, null, d("0"), now = NOW,
        )
        val registry = ExchangeRegistry(listOf(FakeBondAdapter(flowsBySymbol = mapOf("BOND1" to simpleFlows), yieldCompounding = YieldCompounding.SEMIANNUAL)))
        val model = BondDetailViewModel(assertNotNull(BondDetail.of(entity)), store, portfolioStore, registry)
        assertEquals(YieldCompounding.ANNUAL, model.yieldCompounding)
        model.loadFlows(NOW)
        assertEquals(YieldCompounding.SEMIANNUAL, model.yieldCompounding)
    }

    @Test
    fun noOutputUntilAPriceIsTyped() = runTest {
        val model = makeModel()
        model.loadFlows(NOW)
        assertNull(model.output(NOW))
        model.priceText = "950"
        assertNotNull(model.output(NOW))
    }

    @Test
    fun moneyPriceConvertsThroughTheFaceValue() = runTest {
        val model = makeModel()
        model.loadFlows(NOW)
        model.priceText = "950"
        assertEquals(BondDetailViewModel.PriceInputMode.MONEY, model.priceMode)
        assertDec("95", model.cleanPricePercent)
        val output = assertNotNull(model.output(NOW))
        assertDec("950", output.dirtyPrice)
        approx("0.105263", output.yieldToMaturity)
    }

    @Test
    fun percentModeGivesTheSameResult() = runTest {
        val model = makeModel()
        model.loadFlows(NOW)
        model.priceMode = BondDetailViewModel.PriceInputMode.PERCENT
        model.priceText = "95"
        val output = assertNotNull(model.output(NOW))
        assertDec("950", output.dirtyPrice)
        approx("0.105263", output.yieldToMaturity) // 1050 / 950 - 1
        assertNull(output.yieldToOffer)
    }

    @Test
    fun yieldToOfferAppearsForBondsWithAPutDate() = runTest {
        val flows = listOf(coupon(days(365), "50"), coupon(days(730), "50"), principal(days(730), "1000"))
        val model = makeModel(offerDate = days(365), buybackPrice = d("1000"), flows = flows)
        model.loadFlows(NOW)
        model.priceMode = BondDetailViewModel.PriceInputMode.PERCENT
        model.priceText = "95"
        val output = assertNotNull(model.output(NOW))
        assertTrue(assertNotNull(output.yieldToOffer) > assertNotNull(output.yieldToMaturity))
        approx("0.105263", output.yieldToOffer)
    }

    @Test
    fun taxAndTheDepositComparison() = runTest {
        val model = makeModel()
        model.loadFlows(NOW)
        model.priceMode = BondDetailViewModel.PriceInputMode.PERCENT
        model.priceText = "95"
        model.taxRateText = "13"
        model.depositRateText = "8"
        val output = assertNotNull(model.output(NOW))
        assertDec("13", output.taxAmount) // coupons 50 + gain 50 at 13%
        approx("0.091579", output.netAnnualYield)
        approx("0.011579", output.advantageOverDeposit)
    }

    @Test
    fun theStarTogglesTrackingAndKeepsTheLoadedScheduleCached() = runTest {
        val model = makeModel()
        assertTrue(model.isTracked)
        assertEquals(1, model.trackedCount)

        // No position: un-starring deletes the row entirely.
        assertFalse(model.toggleTracked(NOW))
        assertEquals(0, model.trackedCount)
        assertNull(store.bond("BOND1", "moex"))

        // Re-adding from the card restores the row and caches the schedule.
        model.loadFlows(NOW)
        assertTrue(model.toggleTracked(NOW))
        assertEquals(simpleFlows, store.bond("BOND1", "moex")?.cashFlows())
    }

    @Test
    fun unStarringKeepsTheRowWhileAPositionExists() = runTest {
        val model = makeModel()
        // Typing a quantity with no portfolio yet creates the default one.
        model.setPortfolioQuantity("10", "Мой портфель", NOW)
        val portfolio = portfolioStore.portfolios("moex").single()
        assertEquals("Мой портфель", portfolio.name)
        assertEquals(10, portfolioStore.position("BOND1", portfolio.id)?.quantity)

        assertFalse(model.toggleTracked(NOW))
        assertEquals(false, store.bond("BOND1", "moex")?.isFavorite)
        assertTrue(model.toggleTracked(NOW))
        assertEquals(true, store.bond("BOND1", "moex")?.isFavorite)
    }

    @Test
    fun aQuantityFromASearchOpenedCardCreatesAHoldingOnlyRow() = runTest {
        val detail = BondDetail.of(bondSummary("BOND1", "Тест-бонд"), ExchangeID.MOEX, NOW)
        val model = BondDetailViewModel(detail, store, portfolioStore, ExchangeRegistry())
        model.refreshTrackedState()
        assertFalse(model.isTracked)

        model.setPortfolioQuantity("5", "П", NOW)
        assertEquals(false, store.bond("BOND1", "moex")?.isFavorite)
        assertFalse(model.isTracked)
        assertEquals(5, portfolioStore.position("BOND1", portfolioStore.portfolios("moex").single().id)?.quantity)
    }

    @Test
    fun thePortfolioPickerOffersOnlyManualPortfolios() = runTest {
        val manual = portfolioStore.createPortfolio("Ручной", "moex")
        portfolioStore.createPortfolio("По стратегии", "moex", isStrategyManaged = true)
        assertEquals(listOf(manual.id), makeModel().portfolios.map { it.id })
    }

    @Test
    fun switchingThePortfolioShowsItsQuantity() = runTest {
        val first = portfolioStore.createPortfolio("А", "moex", now = at(1))
        val second = portfolioStore.createPortfolio("Б", "moex", now = at(2))
        portfolioStore.upsertPosition(second.id, "moex", "BOND1", "Тест-бонд", 7)
        val model = makeModel()
        assertEquals(first.id, model.selectedPortfolioID)
        assertEquals("", model.portfolioQuantityText)
        model.selectPortfolio(second.id)
        assertEquals("7", model.portfolioQuantityText)
    }

    @Test
    fun accruedFallsBackToTheCouponElapsedComputation() = runTest {
        val model = makeModel(couponValue = d("36.4"), couponPeriodDays = 182, nextCouponDate = days(91))
        model.loadFlows(NOW)
        model.priceMode = BondDetailViewModel.PriceInputMode.PERCENT
        model.priceText = "100"
        val output = assertNotNull(model.output(NOW))
        assertDec("18.2", output.accrued) // 91 of 182 days
        assertDec("1018.2", output.dirtyPrice)
    }

    @Test
    fun aFreshCachedScheduleLoadsWithoutTheNetwork() = runTest {
        val fetching = makeModel()
        fetching.loadFlows(NOW)
        assertTrue(fetching.flows.isNotEmpty())

        val offline = makeModel(withProvider = false)
        offline.loadFlows(NOW + Duration.ofHours(1))
        assertEquals(simpleFlows, offline.flows)
        assertNull(offline.errorMessage)
    }

    @Test
    fun noProviderAndNoCacheReportsAnError() = runTest {
        val model = makeModel(withProvider = false)
        model.loadFlows(NOW)
        assertTrue(model.flows.isEmpty())
        assertNotNull(model.errorMessage)
    }

    @Test
    fun reinvestmentAppearsOnceAQuantityIsTyped() = runTest {
        val model = makeModel(flows = listOf(coupon(days(182), "100"), coupon(days(365), "100"), principal(days(365), "1000")))
        model.loadFlows(NOW)
        model.priceMode = BondDetailViewModel.PriceInputMode.PERCENT
        model.priceText = "100"
        assertNull(model.output(NOW)?.reinvestment)

        model.reinvestQuantityText = "10"
        val result = assertNotNull(model.output(NOW)?.reinvestment)
        assertEquals(11, result.finalQuantity)
        assertDec("12100", result.finalCapital)
    }

    @Test
    fun draftsRoundTripThroughTheStoreAndABlankStartDoesNotOverwrite() = runTest {
        val model = makeModel()
        model.load(NOW)
        model.priceMode = BondDetailViewModel.PriceInputMode.PERCENT
        model.priceText = "95"
        model.commissionText = "0,3"
        model.taxRateText = "15"
        model.depositRateText = "16"
        model.reinvestQuantityText = "10"
        model.onInputsChanged()

        val blank = makeModel()
        blank.onInputsChanged() // the first composition's effect can run before load()
        val restored = makeModel()
        restored.load(NOW)
        assertEquals(BondDetailViewModel.PriceInputMode.PERCENT, restored.priceMode)
        assertEquals("95", restored.priceText)
        assertEquals("0,3", restored.commissionText)
        assertEquals("15", restored.taxRateText)
        assertEquals("16", restored.depositRateText)
        assertEquals("10", restored.reinvestQuantityText)
    }

    @Test
    fun aPristineCardYieldsAnEmptyDraftAChangedTaxAloneDoesNot() = runTest {
        val model = makeModel()
        assertTrue(model.draft.isEmpty)
        model.taxRateText = "15"
        assertFalse(model.draft.isEmpty)
    }

    @Test
    fun freshPublishedAccruedIsTrustedAStaleOneIsRecomputed() = runTest {
        val bracketed = listOf(coupon(days(-91), "36.4"), coupon(days(91), "36.4"), principal(days(365), "1000"))
        val model = makeModel(accruedInterest = d("6.61"), flows = bracketed)
        model.loadFlows(NOW)
        assertDec("6.61", model.accruedInterest(NOW))
        assertDec("18.6", model.accruedInterest(days(2))) // 93 of 182 days
    }

    @Test
    fun theFloaterFlagSurvivesTheNetworkPathAndTheCache() = runTest {
        val fetching = makeModel(undetermined = true)
        fetching.loadFlows(NOW)
        assertTrue(fetching.hasUndeterminedCoupons)

        val offline = makeModel(withProvider = false)
        offline.loadFlows(NOW + Duration.ofHours(1))
        assertEquals(simpleFlows, offline.flows)
        assertTrue(offline.hasUndeterminedCoupons)
    }

    @Test
    fun refreshRefetchesTheSnapshotAndScheduleAndPersistsBothKeepingTheRole() = runTest {
        val model = makeModel(accruedInterest = d("6.61"), listSummaries = listOf(bondSummary("BOND1", "Тест-бонд")))
        model.loadFlows(NOW)
        val later = days(3)
        model.refresh(later)
        assertDec("17.7", model.detail.accruedInterest)
        assertEquals(later, model.detail.accruedAsOf)
        assertNull(model.errorMessage)

        val entity = assertNotNull(store.bond("BOND1", "moex"))
        assertDec("17.7", entity.accruedInterest)
        assertEquals(later, entity.snapshotUpdatedAt)
        assertEquals(later, entity.flowsUpdatedAt)
    }
}
