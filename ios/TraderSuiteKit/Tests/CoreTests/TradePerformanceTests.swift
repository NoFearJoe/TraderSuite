import Testing
import Foundation
@testable import Core

@Suite("Trade performance")
struct TradePerformanceTests {

    @Test("Long profit: favorable ticks times step price, minus round-trip commission")
    func longProfit() throws {
        // 10 points / 0.5 minStep = 20 ticks; 20 * 5 = 100 per lot, minus 4 commission.
        let profit = try TradePerformance.profit(
            direction: .long,
            entry: 100, exit: 110, lots: 2,
            minStep: Decimal(string: "0.5")!, stepPrice: 5,
            commissionRoundTripPerLot: 4
        )
        #expect(profit == 192)
    }

    @Test("Short profits when the price falls")
    func shortProfit() throws {
        let profit = try TradePerformance.profit(
            direction: .short,
            entry: 110, exit: 100, lots: 1,
            minStep: 1, stepPrice: 10,
            commissionRoundTripPerLot: 0
        )
        #expect(profit == 100)
    }

    @Test("Loss is negative and still pays commission")
    func longLoss() throws {
        let profit = try TradePerformance.profit(
            direction: .long,
            entry: 100, exit: 95, lots: 3,
            minStep: 1, stepPrice: 10,
            commissionRoundTripPerLot: 2
        )
        // -5 ticks * 10 = -50 per lot, minus 2 commission = -52 * 3 lots.
        #expect(profit == -156)
    }

    @Test("Flat exit loses exactly the commission")
    func flatExit() throws {
        let profit = try TradePerformance.profit(
            direction: .short,
            entry: 100, exit: 100, lots: 4,
            minStep: 1, stepPrice: 10,
            commissionRoundTripPerLot: 3
        )
        #expect(profit == -12)
    }

    @Test("Invalid spec or lots throw")
    func invalidInputs() {
        #expect(throws: CalculationError.self) {
            try TradePerformance.profit(
                direction: .long, entry: 100, exit: 110, lots: 1,
                minStep: 0, stepPrice: 10, commissionRoundTripPerLot: 0
            )
        }
        #expect(throws: CalculationError.self) {
            try TradePerformance.profit(
                direction: .long, entry: 100, exit: 110, lots: 0,
                minStep: 1, stepPrice: 10, commissionRoundTripPerLot: 0
            )
        }
    }

    @Test("R-multiple normalizes by planned risk; nil when risk is not positive")
    func rMultiple() {
        #expect(TradePerformance.rMultiple(profit: 300, plannedRisk: 100) == 3)
        #expect(TradePerformance.rMultiple(profit: -100, plannedRisk: 200) == Decimal(string: "-0.5")!)
        #expect(TradePerformance.rMultiple(profit: 100, plannedRisk: 0) == nil)
    }
}
