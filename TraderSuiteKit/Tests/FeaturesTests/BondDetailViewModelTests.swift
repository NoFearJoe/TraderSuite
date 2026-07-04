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

    init() throws {
        container = try PersistenceContainer.make(inMemory: true)
        store = BondStore(context: container.mainContext)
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
        withProvider: Bool = true
    ) throws -> BondDetailViewModel {
        let entity = try store.add(
            exchangeIDRaw: "moex",
            symbol: "BOND1",
            isin: "RU000TEST",
            displayName: "Тест-бонд",
            currencyCode: "SUR",
            faceValue: 1000,
            couponValue: couponValue,
            couponPercent: nil,
            couponPeriodDays: couponPeriodDays,
            nextCouponDate: nextCouponDate,
            maturityDate: days(365),
            offerDate: offerDate,
            buybackPrice: buybackPrice,
            accruedInterest: accruedInterest
        )
        let registry = withProvider
            ? ExchangeRegistry(adapters: [FakeBondAdapter(flowsBySymbol: ["BOND1": flows])])
            : ExchangeRegistry()
        let detail = try #require(BondDetail(entity: entity))
        return BondDetailViewModel(detail: detail, store: store, registry: registry)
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

        #expect(model.toggleTracked(now: now) == false)
        #expect(!model.isTracked)
        #expect(model.trackedCount == 0)

        // Re-adding from the card restores the entity and caches the schedule.
        await model.loadFlows(now: now)
        #expect(model.toggleTracked(now: now) == true)
        let entity = try #require(try store.bond(symbol: "BOND1", exchangeIDRaw: "moex"))
        #expect(entity.cashFlows() == Self.simpleFlows)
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
}
