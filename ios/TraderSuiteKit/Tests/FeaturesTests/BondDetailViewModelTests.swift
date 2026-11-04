import Testing
import Foundation
import SwiftData
import Core
import ExchangeKit
import Persistence
@testable import Features

private func d(_ s: String) -> Decimal { Decimal(string: s)! }

private func approx(_ value: Decimal?, _ expected: Decimal, tolerance: Decimal) -> Bool {
    guard let value else { return false }
    return abs(value - expected) <= tolerance
}

/// Fixed settlement instant; whole-day offsets keep ACT/365 math exact.
private let now = Date(timeIntervalSince1970: 1_750_000_000)
private func days(_ n: Int) -> Date { now.addingTimeInterval(TimeInterval(n) * 86_400) }

@MainActor
@Suite("BondDetailViewModel")
struct BondDetailViewModelTests {
    let container: ModelContainer
    let store: BondStore
    let portfolioStore: PortfolioStore

    init() throws {
        container = try PersistenceContainer.make(inMemory: true)
        store = BondStore(context: container.mainContext)
        portfolioStore = PortfolioStore(context: container.mainContext)
    }

    /// One-year bond: 50 coupon + 1000 principal in exactly 365 days.
    private static let simpleFlows = [
        BondCashFlow(date: days(365), amount: 50, kind: .coupon),
        BondCashFlow(date: days(365), amount: 1000, kind: .principal),
    ]

    private func makeModel(
        offerDate: Date? = nil,
        buybackPrice: Decimal? = nil,
        couponValue: Decimal? = nil,
        couponPeriodDays: Int = 0,
        nextCouponDate: Date? = nil,
        accruedInterest: Decimal? = nil,
        flows: [BondCashFlow] = simpleFlows,
        withProvider: Bool = true,
        listSummaries: [BondSummary] = [],
        undetermined: Bool = false
    ) throws -> BondDetailViewModel {
        let entity = try store.add(
            exchangeIDRaw: "moex",
            symbol: "BOND1",
            isin: "RU000TEST",
            displayName: "Тест-бонд",
            currencyCode: "RUB",
            faceValue: 1000,
            couponValue: couponValue,
            couponPercent: nil,
            couponPeriodDays: couponPeriodDays,
            nextCouponDate: nextCouponDate,
            maturityDate: days(365),
            offerDate: offerDate,
            buybackPrice: buybackPrice,
            accruedInterest: accruedInterest,
            now: now                    // snapshot age is measured from the fixed test clock
        )
        let registry = withProvider
            ? ExchangeRegistry(adapters: [FakeBondAdapter(
                list: listSummaries,
                flowsBySymbol: ["BOND1": flows],
                undeterminedSymbols: undetermined ? ["BOND1"] : []
            )])
            : ExchangeRegistry()
        let detail = try #require(BondDetail(entity: entity))
        return BondDetailViewModel(detail: detail, store: store, portfolioStore: portfolioStore, registry: registry)
    }

    @Test("The market's yield convention is picked up from the provider")
    func yieldConvention() async throws {
        let entity = try store.add(
            exchangeIDRaw: "moex", symbol: "BOND1", isin: "",
            displayName: "UST", currencyCode: "USD", faceValue: 100,
            couponValue: d("2.1875"), couponPercent: d("4.375"),
            couponPeriodDays: 182, nextCouponDate: days(180),
            maturityDate: days(365), offerDate: nil, buybackPrice: nil,
            accruedInterest: 0, now: now
        )
        let registry = ExchangeRegistry(adapters: [FakeBondAdapter(
            flowsBySymbol: ["BOND1": Self.simpleFlows],
            yieldCompounding: .semiannual
        )])
        let detail = try #require(BondDetail(entity: entity))
        let model = BondDetailViewModel(
            detail: detail, store: store, portfolioStore: portfolioStore, registry: registry
        )
        #expect(model.yieldCompounding == .annual)   // default until loaded
        await model.loadFlows(now: now)
        #expect(model.yieldCompounding == .semiannual)
    }

    @Test("No output until a price is typed")
    func noPriceNoOutput() async throws {
        let model = try makeModel()
        await model.loadFlows(now: now)
        #expect(model.output(now: now) == nil)
        model.priceText = "950"                      // money mode is the default
        #expect(model.output(now: now) != nil)
    }

    @Test("Money price (default mode) converts through the face value")
    func moneyPriceMode() async throws {
        let model = try makeModel()
        await model.loadFlows(now: now)
        model.priceText = "950"
        #expect(model.priceMode == .money)
        #expect(model.cleanPricePercent == 95)
        let output = try #require(model.output(now: now))
        #expect(output.dirtyPrice == 950)
        #expect(approx(output.yieldToMaturity, d("0.105263"), tolerance: d("0.0001")))
    }

    @Test("Percent mode as the fallback gives the same result")
    func percentPriceMode() async throws {
        let model = try makeModel()
        await model.loadFlows(now: now)
        model.priceMode = .percent
        model.priceText = "95"
        let output = try #require(model.output(now: now))
        #expect(output.dirtyPrice == 950)
        // 1050 / 950 - 1 = 10.5263%.
        #expect(approx(output.yieldToMaturity, d("0.105263"), tolerance: d("0.0001")))
        #expect(output.yieldToOffer == nil)          // no offer on this issue
    }

    @Test("Yield to offer appears for bonds with a put date")
    func yieldToOffer() async throws {
        let twoYearFlows = [
            BondCashFlow(date: days(365), amount: 50, kind: .coupon),
            BondCashFlow(date: days(730), amount: 50, kind: .coupon),
            BondCashFlow(date: days(730), amount: 1000, kind: .principal),
        ]
        let model = try makeModel(
            offerDate: days(365), buybackPrice: 1000, flows: twoYearFlows
        )
        await model.loadFlows(now: now)
        model.priceMode = .percent
        model.priceText = "95"
        let output = try #require(model.output(now: now))
        let ytm = try #require(output.yieldToMaturity)
        let toOffer = try #require(output.yieldToOffer)
        // Below par, the shorter horizon returns the discount faster.
        #expect(toOffer > ytm)
        #expect(approx(toOffer, d("0.105263"), tolerance: d("0.0001")))
    }

    @Test("Tax and the deposit comparison")
    func taxAndDeposit() async throws {
        let model = try makeModel()
        await model.loadFlows(now: now)
        model.priceMode = .percent
        model.priceText = "95"
        model.taxRateText = "13"
        model.depositRateText = "8"
        let output = try #require(model.output(now: now))
        // Coupons 50 + gain 50 taxed at 13% = 13; net 87 on a 950 cost.
        #expect(output.taxAmount == 13)
        #expect(approx(output.netAnnualYield, d("0.091579"), tolerance: d("0.0001")))
        #expect(approx(output.advantageOverDeposit, d("0.011579"), tolerance: d("0.0001")))
    }

    @Test("The star toggles tracking and keeps the loaded schedule cached")
    func toggleTracked() async throws {
        let model = try makeModel()
        // The entity created by makeModel is already tracked.
        #expect(model.isTracked)
        #expect(model.trackedCount == 1)

        // No position -> un-starring deletes the row entirely.
        #expect(model.toggleTracked(now: now) == false)
        #expect(!model.isTracked)
        #expect(model.trackedCount == 0)
        #expect(try store.bond(symbol: "BOND1", exchangeIDRaw: "moex") == nil)

        // Re-adding from the card restores the entity and caches the schedule.
        await model.loadFlows(now: now)
        #expect(model.toggleTracked(now: now) == true)
        let entity = try #require(try store.bond(symbol: "BOND1", exchangeIDRaw: "moex"))
        #expect(entity.cashFlows() == Self.simpleFlows)
    }

    @Test("Un-starring keeps the row while a position exists")
    func unstarKeepsPosition() async throws {
        let model = try makeModel()
        // Typing a quantity with no portfolio yet creates the default one.
        model.setPortfolioQuantity("10", now: now)
        let portfolio = try #require(try portfolioStore.portfolios(forExchange: "moex").first)
        #expect(try portfolioStore.position(
            symbol: "BOND1", portfolioID: portfolio.id
        )?.quantity == 10)

        #expect(model.toggleTracked(now: now) == false)
        let survivor = try #require(try store.bond(symbol: "BOND1", exchangeIDRaw: "moex"))
        #expect(!survivor.isFavorite)

        // Starring again flips the flag back on the same row.
        #expect(model.toggleTracked(now: now) == true)
        #expect(survivor.isFavorite)
    }

    @Test("Setting a quantity from a search-opened card creates a holding-only row")
    func portfolioQuantityFromSearch() async throws {
        // No entity in the store: the card was opened straight from search.
        let detail = BondDetail(
            summary: sampleBondSummary(symbol: "BOND1", name: "Тест-бонд"),
            exchange: .moex,
            accruedAsOf: now
        )
        let model = BondDetailViewModel(detail: detail, store: store, portfolioStore: portfolioStore, registry: ExchangeRegistry())
        #expect(!model.isTracked)

        model.setPortfolioQuantity("5", now: now)
        let entity = try #require(try store.bond(symbol: "BOND1", exchangeIDRaw: "moex"))
        #expect(!entity.isFavorite)                       // a position is not a favorite
        #expect(!model.isTracked)                         // the star stays empty
        let portfolio = try #require(try portfolioStore.portfolios(forExchange: "moex").first)
        #expect(try portfolioStore.position(
            symbol: "BOND1", portfolioID: portfolio.id
        )?.quantity == 5)
    }

    @Test("The card's portfolio picker offers only MANUAL portfolios")
    func pickerExcludesManagedPortfolios() throws {
        let manual = try portfolioStore.createPortfolio(name: "Ручной", exchangeIDRaw: "moex")
        try portfolioStore.createPortfolio(
            name: "По стратегии", exchangeIDRaw: "moex", isStrategyManaged: true
        )
        let model = try makeModel()
        #expect(model.portfolios.map(\.id) == [manual.id])
    }

    @Test("НКД falls back to the coupon-elapsed computation")
    func accruedFallback() async throws {
        let model = try makeModel(
            couponValue: d("36.4"), couponPeriodDays: 182, nextCouponDate: days(91)
        )
        await model.loadFlows(now: now)
        model.priceMode = .percent
        model.priceText = "100"
        let output = try #require(model.output(now: now))
        // 91 of 182 days elapsed: half the coupon.
        #expect(output.accrued == d("18.2"))
        #expect(output.dirtyPrice == d("1018.2"))
    }

    @Test("A fresh cached schedule loads without the network")
    func cachedFlows() async throws {
        let fetching = try makeModel()
        await fetching.loadFlows(now: now)
        #expect(!fetching.flows.isEmpty)

        // Same store, no provider: must come from the entity cache.
        let offline = try makeModel(withProvider: false)
        await offline.loadFlows(now: days(0).addingTimeInterval(3600))
        #expect(offline.flows == Self.simpleFlows)
        #expect(offline.errorMessage == nil)
    }

    @Test("No provider and no cache reports an error")
    func noProviderNoCache() async throws {
        let model = try makeModel(withProvider: false)
        await model.loadFlows(now: now)
        #expect(model.flows.isEmpty)
        #expect(model.errorMessage != nil)
    }

    @Test("Reinvestment simulation appears once a quantity is typed")
    func reinvestmentOutput() async throws {
        let flows = [
            BondCashFlow(date: days(182), amount: 100, kind: .coupon),
            BondCashFlow(date: days(365), amount: 100, kind: .coupon),
            BondCashFlow(date: days(365), amount: 1000, kind: .principal),
        ]
        let model = try makeModel(flows: flows)
        await model.loadFlows(now: now)
        model.priceMode = .percent
        model.priceText = "100"                          // dirty = 1000, no НКД
        #expect(model.output(now: now)?.reinvestment == nil)

        model.reinvestQuantityText = "10"
        let result = try #require(model.output(now: now)?.reinvestment)
        #expect(result.finalQuantity == 11)
        #expect(result.finalCapital == 12_100)
    }

    @Test("Draft snapshots and restores the inputs, including the price mode")
    func draftRoundTrip() throws {
        let model = try makeModel()
        model.priceMode = .percent
        model.priceText = "95"
        model.commissionText = "0,3"
        model.taxRateText = "15"
        model.depositRateText = "16"
        model.reinvestQuantityText = "10"

        let draft = model.draft
        #expect(!draft.isEmpty)
        // Through JSON, as the store persists it.
        let decoded = try JSONDecoder().decode(
            BondCalcDraft.self, from: JSONEncoder().encode(draft)
        )

        let restored = try makeModel()
        restored.apply(decoded)
        #expect(restored.priceMode == .percent)
        #expect(restored.priceText == "95")
        #expect(restored.commissionText == "0,3")
        #expect(restored.taxRateText == "15")
        #expect(restored.depositRateText == "16")
        #expect(restored.reinvestQuantityText == "10")
    }

    @Test("Drafts saved before the quantity field existed still decode")
    func draftBackwardCompatible() throws {
        let legacy = Data("""
        {"isMoneyPrice":false,"priceText":"95","commissionText":"","taxRateText":"13","depositRateText":""}
        """.utf8)
        let decoded = try JSONDecoder().decode(BondCalcDraft.self, from: legacy)
        #expect(decoded.priceText == "95")
        #expect(decoded.reinvestQuantityText == nil)
    }

    @Test("A pristine card yields an empty draft; a changed tax alone does not")
    func draftEmptiness() throws {
        let model = try makeModel()
        #expect(model.draft.isEmpty)
        model.taxRateText = "15"
        #expect(!model.draft.isEmpty)
    }

    @Test("Fresh published НКД is trusted; a stale one is recomputed from the schedule")
    func accruedFreshness() async throws {
        // Schedule brackets `now`: previous coupon 91 days ago, next in 91 days.
        let bracketed = [
            BondCashFlow(date: days(-91), amount: d("36.4"), kind: .coupon),
            BondCashFlow(date: days(91), amount: d("36.4"), kind: .coupon),
            BondCashFlow(date: days(365), amount: 1000, kind: .principal),
        ]
        let model = try makeModel(accruedInterest: d("6.61"), flows: bracketed)
        await model.loadFlows(now: now)

        // Snapshot taken at `now` -> trusted as-is.
        #expect(model.accruedInterest(now: now) == d("6.61"))
        // Two days later the snapshot is stale: 93 of 182 days elapsed.
        #expect(model.accruedInterest(now: days(2)) == d("18.6"))
    }

    @Test("The floater flag survives the network path and the entity cache")
    func floaterFlag() async throws {
        let fetching = try makeModel(undetermined: true)
        await fetching.loadFlows(now: now)
        #expect(fetching.hasUndeterminedCoupons)

        // Offline reopen: the flag comes back from the cached entity.
        let offline = try makeModel(withProvider: false)
        await offline.loadFlows(now: days(0).addingTimeInterval(3600))
        #expect(offline.flows == Self.simpleFlows)
        #expect(offline.hasUndeterminedCoupons)
    }

    @Test("Refresh refetches the snapshot and schedule and persists both")
    func refresh() async throws {
        let updated = sampleBondSummary(symbol: "BOND1", name: "Тест-бонд")   // НКД 17.7
        let model = try makeModel(accruedInterest: d("6.61"), listSummaries: [updated])
        await model.loadFlows(now: now)

        let later = days(3)
        await model.refresh(now: later)
        #expect(model.detail.accruedInterest == d("17.7"))
        #expect(model.detail.accruedAsOf == later)
        #expect(model.errorMessage == nil)

        let entity = try #require(try store.bond(symbol: "BOND1", exchangeIDRaw: "moex"))
        #expect(entity.accruedInterest == d("17.7"))
        #expect(entity.snapshotUpdatedAt == later)
        #expect(entity.flowsUpdatedAt == later)
    }
}
