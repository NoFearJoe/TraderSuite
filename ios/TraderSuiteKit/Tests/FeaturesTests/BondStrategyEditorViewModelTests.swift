import Testing
import Foundation
import SwiftData
import Core
import ExchangeKit
import Persistence
@testable import Features

private func d(_ s: String) -> Decimal { Decimal(string: s)! }

private let now = Date(timeIntervalSince1970: 1_750_000_000)
private func years(_ n: Int) -> Date { now.addingTimeInterval(TimeInterval(n) * 365 * 86_400) }

@MainActor
@Suite("BondStrategyEditorViewModel")
struct BondStrategyEditorViewModelTests {
    let container: ModelContainer
    let strategyStore: BondStrategyStore
    let portfolioStore: PortfolioStore
    let bondStore: BondStore
    let portfolio: BondPortfolioEntity

    init() throws {
        container = try PersistenceContainer.make(inMemory: true)
        strategyStore = BondStrategyStore(context: container.mainContext)
        portfolioStore = PortfolioStore(context: container.mainContext)
        bondStore = BondStore(context: container.mainContext)
        portfolio = try portfolioStore.createPortfolio(name: "Тест", exchangeIDRaw: "moex")
    }

    /// Cache row + portfolio position with a maturity and coupon schedule
    /// reference data.
    private func addPosition(
        symbol: String,
        maturity: Date?,
        price: Decimal = 1000,
        nextCoupon: Date? = nil,
        couponPeriodDays: Int = 182
    ) throws {
        _ = try bondStore.add(
            exchangeIDRaw: "moex", symbol: symbol, isin: symbol,
            displayName: symbol, currencyCode: "RUB", faceValue: 1000,
            couponValue: d("35"), couponPercent: d("7"),
            couponPeriodDays: couponPeriodDays,
            nextCouponDate: nextCoupon, maturityDate: maturity,
            offerDate: nil, buybackPrice: nil, accruedInterest: 0,
            isFavorite: false, now: now
        )
        try portfolioStore.upsertPosition(
            portfolioID: portfolio.id, exchangeIDRaw: "moex",
            symbol: symbol, displayName: symbol,
            quantity: 10, price: price, now: now
        )
    }

    private func makeModel(_ kind: BondStrategyKind) -> BondStrategyEditorViewModel {
        let entity = BondBucketStrategyFactory.create(
            kind: kind,
            for: portfolio,
            strategyStore: strategyStore,
            portfolioStore: portfolioStore,
            bondStore: bondStore,
            now: now
        )!
        return BondStrategyEditorViewModel(
            entity: entity,
            store: strategyStore,
            portfolioStore: portfolioStore,
            bondStore: bondStore,
            registry: ExchangeRegistry(),
            now: { now }
        )
    }

    @Test("Bullet seeds only positions maturing inside the window")
    func bulletSeeding() throws {
        try addPosition(symbol: "NEAR", maturity: years(3))       // at the target
        try addPosition(symbol: "FAR", maturity: years(8))        // outside
        let model = makeModel(.bullet)

        #expect(model.bucketCount == 1)
        #expect(model.bonds(inBucket: 0).map(\.symbol) == ["NEAR"])
        #expect(model.unassignedPositions.map(\.symbol) == ["FAR"])
    }

    @Test("Barbell classifies positions into short and long, skipping the middle")
    func barbellSeeding() throws {
        try addPosition(symbol: "SHORT", maturity: years(2))
        try addPosition(symbol: "MID", maturity: years(6))
        try addPosition(symbol: "LONG", maturity: years(12))
        let model = makeModel(.barbell)

        #expect(model.bucketCount == 2)
        #expect(model.bonds(inBucket: 0).map(\.symbol) == ["SHORT"])
        #expect(model.bonds(inBucket: 1).map(\.symbol) == ["LONG"])
        #expect(model.unassignedPositions.map(\.symbol) == ["MID"])
    }

    @Test("Income takes every position and reports coupon-month coverage")
    func incomeSeeding() throws {
        try addPosition(
            symbol: "AUG", maturity: years(5),
            nextCoupon: Date(timeIntervalSince1970: 1_755_000_000)   // Aug 2025 (UTC)
        )
        let model = makeModel(.income)

        #expect(model.bonds(inBucket: 0).map(\.symbol) == ["AUG"])
        let covered = model.coveredMonths
        #expect(covered.count == 2)   // a semiannual payer covers two months
    }

    @Test("Barbell allocation splits the budget by the share")
    func barbellAllocation() throws {
        try addPosition(symbol: "SHORT", maturity: years(2), price: 1000)
        try addPosition(symbol: "LONG", maturity: years(12), price: 1000)
        let model = makeModel(.barbell)
        model.setShortShare(60)
        model.setBudget("100000")

        let output = try #require(model.output)
        #expect(output.bucketAllocations.count == 2)
        // 60% of 100k on one 1000-priced bond → 60 pieces; 40% → 40 pieces.
        #expect(output.bucketAllocations[0].entries[0].quantity == 60)
        #expect(output.bucketAllocations[1].entries[0].quantity == 40)
        #expect(output.totalCost == 100_000)
        #expect(output.remainder == 0)
    }

    @Test("Apply replaces the portfolio with the allocation; keep spares the rest")
    func applyToPortfolio() throws {
        try addPosition(symbol: "NEAR", maturity: years(3), price: 1000)
        try addPosition(symbol: "FAR", maturity: years(8))
        let model = makeModel(.bullet)
        model.setBudget("50000")

        #expect(model.applyToPortfolio(keepingUnassigned: true))
        var symbols = Set((try portfolioStore.positions(in: portfolio.id)).map(\.symbol))
        #expect(symbols == ["NEAR", "FAR"])
        let near = try #require(try portfolioStore.position(symbol: "NEAR", portfolioID: portfolio.id))
        #expect(near.quantity == 50)   // 50 000 / 1000

        #expect(model.applyToPortfolio(keepingUnassigned: false))
        symbols = Set((try portfolioStore.positions(in: portfolio.id)).map(\.symbol))
        #expect(symbols == ["NEAR"])
    }

    @Test("Reset re-seeds from the portfolio; edits persist into the entity")
    func resetAndPersistence() throws {
        try addPosition(symbol: "NEAR", maturity: years(3))
        let model = makeModel(.bullet)
        model.removeBond(at: 0, inBucket: 0)
        #expect(model.bonds(inBucket: 0).isEmpty)

        // The removal persisted into the payload.
        #expect(model.entity.decodedPayload().buckets[0].isEmpty)

        model.resetToPortfolio()
        #expect(model.bonds(inBucket: 0).map(\.symbol) == ["NEAR"])

        // A fresh editor over the same entity restores the state.
        let restored = BondStrategyEditorViewModel(
            entity: model.entity,
            store: strategyStore,
            portfolioStore: portfolioStore,
            bondStore: bondStore,
            registry: ExchangeRegistry(),
            now: { now }
        )
        #expect(restored.bonds(inBucket: 0).map(\.symbol) == ["NEAR"])
    }

    @Test("Deleting the strategy converts a strategy-managed portfolio to manual")
    func deleteStrategyConvertsManagedToManual() throws {
        let managed = try portfolioStore.createPortfolio(
            name: "По стратегии", exchangeIDRaw: "moex", isStrategyManaged: true
        )
        let entity = try #require(BondBucketStrategyFactory.create(
            kind: .bullet,
            for: managed,
            strategyStore: strategyStore,
            portfolioStore: portfolioStore,
            bondStore: bondStore,
            now: now
        ))
        let model = BondStrategyEditorViewModel(
            entity: entity,
            store: strategyStore,
            portfolioStore: portfolioStore,
            bondStore: bondStore,
            registry: ExchangeRegistry(),
            now: { now }
        )
        #expect(model.deleteStrategy())
        #expect(try strategyStore.strategies(forPortfolio: managed.id).isEmpty)
        #expect(managed.isStrategyManaged == false)
    }

    @Test("Income auto-fill greedily covers the open months from the market")
    func incomeAutoFill() async throws {
        let far = Date(timeIntervalSince1970: 1_950_000_000)
        // Market bonds paying (Jan,Jul), (Mar,Sep), (May,Nov) etc. — next
        // coupons spaced 2 months apart, each covering 2 months.
        var list: [BondSummary] = []
        for (index, symbol) in ["M1", "M2", "M3", "M4", "M5", "M6"].enumerated() {
            list.append(BondSummary(
                symbol: symbol, isin: symbol, displayName: symbol,
                faceValue: 1000, currencyCode: "RUB",
                couponValue: d("35"), couponPercent: d("7"),
                couponPeriodDays: 182,
                nextCouponDate: now.addingTimeInterval(TimeInterval(index * 30 + 5) * 86_400),
                maturityDate: far, offerDate: nil, buybackPrice: nil,
                accruedInterest: 0
            ))
        }
        let registry = ExchangeRegistry(adapters: [FakeBondAdapter(list: list)])
        let entity = BondBucketStrategyFactory.create(
            kind: .income, for: portfolio,
            strategyStore: strategyStore, portfolioStore: portfolioStore,
            bondStore: bondStore, now: now
        )!
        let model = BondStrategyEditorViewModel(
            entity: entity, store: strategyStore,
            portfolioStore: portfolioStore, bondStore: bondStore,
            registry: registry, now: { now }
        )

        #expect(await model.autoFillIncome())
        #expect(model.coveredMonths.count == 12)
        #expect(model.bonds(inBucket: 0).count == 6)
    }
}
