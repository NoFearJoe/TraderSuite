import Testing
import Foundation
@testable import Core

private func d(_ s: String) -> Decimal { Decimal(string: s)! }
private func target(_ price: Decimal, _ lots: Int? = nil) -> TakeProfitTarget { TakeProfitTarget(price: price, lots: lots) }

private func plan(direction: TradeDirection = .long, entry: Decimal = 100, lots: Int = 4, targets: [TakeProfitTarget]) -> TakeProfitOutcome {
    TakeProfits.plan(direction: direction, entry: entry, lots: lots, targets: targets, minStep: d("0.5"), stepPrice: 5, commissionRoundTripPerLot: 4)
}

private func planned(_ outcome: TakeProfitOutcome) throws -> TakeProfitPlan {
    guard case .plan(let plan) = outcome else { throw CalculationError.invalidInput("\(outcome)") }
    return plan
}

@Suite("Take-profits")
struct TakeProfitsTests {
    @Test("Splits evenly between blank levels, the first ones taking the remainder")
    func evenSplit() {
        #expect(TakeProfits.allocate([target(1), target(2), target(3)], totalLots: 7) == [3, 2, 2])
        #expect(TakeProfits.allocate([target(1), target(2)], totalLots: 1) == [1, 0])
    }

    @Test("Keeps typed lots and shares only what remains")
    func typed() {
        #expect(TakeProfits.allocate([target(1, 5), target(2), target(3)], totalLots: 9) == [5, 2, 2])
        #expect(TakeProfits.allocate([target(1, 2), target(2, 1)], totalLots: 5) == [2, 1])
    }

    @Test("Refuses typed lots beyond the position")
    func tooMany() {
        #expect(TakeProfits.allocate([target(1, 3), target(2, 2)], totalLots: 4) == nil)
        #expect(TakeProfits.allocate([target(1, -1)], totalLots: 4) == nil)
    }

    @Test("Long: ticks times step price, minus round-trip commission per lot")
    func long() throws {
        let p = try planned(plan(targets: [target(110), target(120)]))
        #expect(p.legs.map(\.lots) == [2, 2])
        #expect(p.legs[0].profit == 192)
        #expect(p.legs[1].profit == 392)
        #expect(p.totalProfit == 584)
        #expect(p.assignedLots == 4)
        #expect(p.unassignedLots == 0)
    }

    @Test("Short profits below the entry")
    func short() throws {
        #expect(try planned(plan(direction: .short, lots: 1, targets: [target(90)])).totalProfit == 96)
    }

    @Test("Typed lots short of the position leave lots without a level")
    func unassigned() throws {
        let p = try planned(plan(targets: [target(110, 1)]))
        #expect(p.unassignedLots == 3)
        #expect(p.totalProfit == 96)
    }

    @Test("A level without lots makes nothing and pays no commission")
    func emptyLevel() throws {
        #expect(try planned(plan(lots: 1, targets: [target(110), target(120)])).legs[1].profit == 0)
    }

    @Test("Works from an average entry off the tick grid")
    func offGrid() throws {
        #expect(try planned(plan(entry: d("100.25"), lots: 2, targets: [target(101)])).totalProfit == 7)
    }

    @Test("Rejects a level at or behind the entry, naming it, and lots beyond the position")
    func invalid() {
        #expect(plan(targets: [target(110), target(100)]) == .invalid(.wrongSide(index: 1)))
        #expect(plan(direction: .short, targets: [target(101)]) == .invalid(.wrongSide(index: 0)))
        #expect(plan(lots: 2, targets: [target(110, 3)]) == .invalid(.tooManyLots))
    }

    @Test("Reward to risk divides by a positive risk only")
    func rewardToRisk() {
        #expect(TakeProfits.rewardToRisk(profit: 300, risk: 150) == 2)
        #expect(TakeProfits.rewardToRisk(profit: 300, risk: 0) == nil)
    }
}
