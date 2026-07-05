import Testing
import Foundation
import SwiftData
import Core
@testable import Persistence

private func d(_ s: String) -> Decimal { Decimal(string: s)! }

@MainActor
@Suite("Bond store")
struct BondStoreTests {
    let container: ModelContainer
    let store: BondStore

    init() throws {
        container = try PersistenceContainer.make(inMemory: true)
        store = BondStore(context: container.mainContext)
    }

    @discardableResult
    private func addSample(symbol: String = "SU26238RMFS4", name: String = "ОФЗ 26238") throws -> BondEntity {
        try store.add(
            exchangeIDRaw: "moex",
            symbol: symbol,
            isin: "RU000A1038V6",
            displayName: name,
            currencyCode: "SUR",
            faceValue: 1000,
            couponValue: d("35.4"),
            couponPercent: d("7.1"),
            couponPeriodDays: 182,
            nextCouponDate: Date(timeIntervalSince1970: 1_790_000_000),
            maturityDate: Date(timeIntervalSince1970: 2_250_000_000),
            offerDate: nil,
            buybackPrice: nil,
            accruedInterest: d("17.7"),
            listingLevel: 1
        )
    }

    @Test("Add stores the snapshot fields")
    func addStores() throws {
        try addSample()
        let bonds = try store.bonds(forExchange: "moex")
        #expect(bonds.count == 1)
        let bond = try #require(bonds.first)
        #expect(bond.symbol == "SU26238RMFS4")
        #expect(bond.couponValue == d("35.4"))
        #expect(bond.couponPeriodDays == 182)
        #expect(bond.accruedInterest == d("17.7"))
        #expect(bond.listingLevel == 1)
    }

    @Test("Re-adding the same bond updates in place, does not duplicate")
    func addDeduplicates() throws {
        let first = try addSample()
        let stampBefore = first.snapshotUpdatedAt
        try addSample(name: "ОФЗ 26238 (обновл.)")
        let bonds = try store.all()
        #expect(bonds.count == 1)
        #expect(bonds.first?.displayName == "ОФЗ 26238 (обновл.)")
        // The snapshot clock moves forward on every refresh.
        #expect(bonds.first!.snapshotUpdatedAt >= stampBefore)
    }

    @Test("The cash-flow schedule round-trips exactly (amounts as strings)")
    func cashFlowsRoundTrip() throws {
        let bond = try addSample()
        let flows = [
            BondCashFlow(date: Date(timeIntervalSince1970: 1_790_000_000), amount: d("35.4"), kind: .coupon),
            BondCashFlow(date: Date(timeIntervalSince1970: 2_250_000_000), amount: 1000, kind: .principal),
        ]
        let stamp = Date(timeIntervalSince1970: 1_780_000_000)
        try store.saveCashFlows(bond, flows: flows, hasUndeterminedCoupons: true, updatedAt: stamp)

        let reloaded = try #require(try store.bond(symbol: "SU26238RMFS4", exchangeIDRaw: "moex"))
        #expect(reloaded.flowsUpdatedAt == stamp)
        #expect(reloaded.hasUndeterminedCoupons)
        let decoded = reloaded.cashFlows()
        #expect(decoded == flows)
        // The lossy-Decimal gotcha is bypassed: 35.4 survives exactly.
        #expect(decoded.first?.amount == d("35.4"))
    }

    @Test("Reorder persists the explicit order")
    func reorder() throws {
        let first = try addSample(symbol: "A", name: "A")
        let second = try addSample(symbol: "B", name: "B")
        try store.reorder([second, first])
        let bonds = try store.all()
        #expect(bonds.map(\.symbol) == ["B", "A"])
    }

    @Test("Delete removes the bond")
    func delete() throws {
        let bond = try addSample()
        try store.delete(bond)
        #expect(try store.all().isEmpty)
    }
}
