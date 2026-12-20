import Testing
import Foundation
@testable import Core

private func d(_ s: String) -> Decimal { Decimal(string: s)! }

private let siSpec = ContractSpec(symbol: "Si-3.25", minStep: 1, stepPrice: 1, initialMargin: 15_000, exchangeFeePerSide: 0)
private let noFees = CommissionModel(exchangeFeePerSide: 0, brokerFeePerSide: 0)
/// Brent-like: 0.01 step worth 7.5 money, margin 10,000, 2.5 per side on the exchange.
private let brSpec = ContractSpec(symbol: "BR", minStep: d("0.01"), stepPrice: d("7.5"), initialMargin: 10_000, exchangeFeePerSide: d("2.5"))
private let brFees = CommissionModel(spec: brSpec, brokerFeePerSide: 0)

@Suite("Inverse sizing: risk for lots")
struct RiskForLotsTests {
    @Test("Prices the loss of the lots at the stop, commission included")
    func prices() throws {
        let r = try InverseSizing.riskForLots(deposit: 1_000_000, direction: .long, entry: d("80.00"), stop: d("79.50"), lots: 4, spec: brSpec, commission: brFees)
        // 50 ticks * 7.5 = 375 + round trip 5 = 380 per lot; 4 lots = 1520.
        #expect(r.riskPerLot == 380)
        #expect(r.totalRisk == 1520)
        #expect(r.lotsByMargin == 100)
        #expect(!r.exceedsMargin)
    }

    @Test("Is the inverse of the sizing")
    func inverse() throws {
        let sized = try PositionSizing.calculate(deposit: 1_000_000, riskPercent: d("0.02"), direction: .short, entry: 90_000, stop: 91_000, spec: siSpec, commission: noFees)
        let r = try InverseSizing.riskForLots(deposit: 1_000_000, direction: .short, entry: 90_000, stop: 91_000, lots: sized.recommendedLots, spec: siSpec, commission: noFees)
        #expect(r.totalRisk == sized.totalRisk)
    }

    @Test("Flags lots whose margin the deposit cannot cover, and still prices them")
    func overMargin() throws {
        let r = try InverseSizing.riskForLots(deposit: 50_000, direction: .long, entry: 90_000, stop: 89_900, lots: 4, spec: siSpec, commission: noFees)
        #expect(r.lotsByMargin == 3)
        #expect(r.exceedsMargin)
        #expect(r.totalRisk == 400)
    }

    @Test("Rejects a wrong-side stop, non-positive lots and deposit")
    func rejects() {
        #expect(throws: CalculationError.stopOnWrongSide) {
            try InverseSizing.riskForLots(deposit: 1_000_000, direction: .long, entry: 90_000, stop: 90_000, lots: 1, spec: siSpec, commission: noFees)
        }
        #expect(throws: CalculationError.self) {
            try InverseSizing.riskForLots(deposit: 1_000_000, direction: .long, entry: 90_000, stop: 89_000, lots: 0, spec: siSpec, commission: noFees)
        }
        #expect(throws: CalculationError.nonPositiveDeposit) {
            try InverseSizing.riskForLots(deposit: 0, direction: .long, entry: 90_000, stop: 89_000, lots: 1, spec: siSpec, commission: noFees)
        }
    }
}

@Suite("Inverse sizing: stop for risk")
struct StopForRiskTests {
    @Test("Places a long stop at the farthest whole tick within the risk")
    func long() throws {
        let r = try InverseSizing.stopForRisk(deposit: 1_000_000, riskPercent: d("0.01"), direction: .long, entry: d("80.00"), lots: 3, spec: brSpec, commission: brFees)
        // 10,000 / 3 = 3333.33 per lot - 5 commission = 3328.33 / 7.5 = 443.77 -> 443 ticks = 4.43.
        #expect(r.adverseTicks == 443)
        #expect(r.stop == d("75.57"))
        #expect(r.riskPerLot == d("3327.5"))
        #expect(r.totalRisk == d("9982.5"))
        #expect(!r.exceedsMargin)
    }

    @Test("Places a short stop above the entry")
    func short() throws {
        let r = try InverseSizing.stopForRisk(deposit: 1_000_000, riskPercent: d("0.02"), direction: .short, entry: 90_000, lots: 20, spec: siSpec, commission: noFees)
        #expect(r.stop == 91_000)
        #expect(r.totalRisk == 20_000)
    }

    @Test("Round-trips with the sizing")
    func roundTrip() throws {
        let r = try InverseSizing.stopForRisk(deposit: 1_000_000, riskPercent: d("0.01"), direction: .long, entry: d("80.00"), lots: 3, spec: brSpec, commission: brFees)
        let sized = try PositionSizing.calculate(deposit: 1_000_000, riskPercent: d("0.01"), direction: .long, entry: d("80.00"), stop: r.stop, spec: brSpec, commission: brFees)
        #expect(sized.recommendedLots == 3)
    }

    @Test("Keeps an off-grid entry's offset")
    func offGrid() throws {
        let r = try InverseSizing.stopForRisk(deposit: 100_000, riskPercent: d("0.01"), direction: .long, entry: d("80.005"), lots: 1, spec: brSpec, commission: brFees)
        #expect(r.stop == d("78.685"))
    }

    @Test("No stop when the risk does not cover one tick past the commission; none at or below zero")
    func noSolution() {
        #expect(throws: CalculationError.self) {
            try InverseSizing.stopForRisk(deposit: 10_000, riskPercent: d("0.01"), direction: .long, entry: d("80.00"), lots: 10, spec: brSpec, commission: brFees)
        }
        #expect(throws: CalculationError.self) {
            try InverseSizing.stopForRisk(deposit: 1_000_000, riskPercent: d("0.5"), direction: .long, entry: 100, lots: 1, spec: siSpec, commission: noFees)
        }
    }

    @Test("Flags lots over the margin")
    func overMargin() throws {
        let r = try InverseSizing.stopForRisk(deposit: 50_000, riskPercent: d("0.02"), direction: .long, entry: 90_000, lots: 4, spec: siSpec, commission: noFees)
        #expect(r.exceedsMargin)
        #expect(r.stop == 89_750)
    }
}
