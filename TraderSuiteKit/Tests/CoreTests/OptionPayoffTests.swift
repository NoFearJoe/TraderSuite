import Testing
import Foundation
@testable import Core

private func d(_ s: String) -> Decimal { Decimal(string: s)! }

private func approx(_ value: Decimal, _ expected: Decimal, tolerance: Decimal) -> Bool {
    abs(value - expected) <= tolerance
}

private func leg(
    _ kind: OptionLeg.Kind,
    _ side: TradeDirection,
    premium: Decimal,
    quantity: Int = 1
) -> OptionLeg {
    OptionLeg(kind: kind, side: side, premium: premium, quantity: quantity)
}

@Suite("Option strategy payoff at expiration")
struct OptionPayoffTests {

    private let straddle = [
        leg(.option(.call, strike: 100), .long, premium: 5),
        leg(.option(.put, strike: 100), .long, premium: 4),
    ]

    @Test("Long straddle: worst case at the strike, wings recover")
    func straddleProfits() {
        #expect(OptionPayoff.profit(legs: straddle, at: 100) == -9)
        #expect(OptionPayoff.profit(legs: straddle, at: 120) == 11)
        #expect(OptionPayoff.profit(legs: straddle, at: 80) == 11)
    }

    @Test("Long straddle: breakevens at strike ± total premium")
    func straddleBreakevens() {
        #expect(OptionPayoff.breakevens(legs: straddle) == [91, 109])
    }

    @Test("Long straddle: bounded loss, unlimited profit")
    func straddleExtremes() {
        #expect(OptionPayoff.maxLoss(legs: straddle) == .amount(-9))
        #expect(OptionPayoff.maxProfit(legs: straddle) == .unlimited)
    }

    @Test("Bull call spread: capped on both sides")
    func bullCallSpread() {
        let spread = [
            leg(.option(.call, strike: 100), .long, premium: 6),
            leg(.option(.call, strike: 110), .short, premium: 2),
        ]
        #expect(OptionPayoff.breakevens(legs: spread) == [104])
        #expect(OptionPayoff.maxProfit(legs: spread) == .amount(6))
        #expect(OptionPayoff.maxLoss(legs: spread) == .amount(-4))
        #expect(OptionPayoff.profit(legs: spread, at: 150) == 6)
    }

    @Test("Covered call: underlying leg caps the upside, keeps downside")
    func coveredCall() {
        let covered = [
            leg(.underlying(entryPrice: 100), .long, premium: 0),
            leg(.option(.call, strike: 110), .short, premium: 3),
        ]
        let breakevens = OptionPayoff.breakevens(legs: covered)
        #expect(breakevens.count == 1)
        #expect(approx(breakevens[0], 97, tolerance: d("0.000000000001")))
        #expect(OptionPayoff.maxProfit(legs: covered) == .amount(13))
        #expect(OptionPayoff.maxLoss(legs: covered) == .amount(-97))   // at S = 0
    }

    @Test("Short put: premium is the cap, floor at S = 0")
    func shortPut() {
        let short = [leg(.option(.put, strike: 90), .short, premium: 4)]
        let breakevens = OptionPayoff.breakevens(legs: short)
        #expect(breakevens.count == 1)
        #expect(approx(breakevens[0], 86, tolerance: d("0.000000000001")))
        #expect(OptionPayoff.maxProfit(legs: short) == .amount(4))
        #expect(OptionPayoff.maxLoss(legs: short) == .amount(-86))
    }

    @Test("Naked short call: unlimited loss")
    func nakedShortCall() {
        let naked = [leg(.option(.call, strike: 100), .short, premium: 5)]
        #expect(OptionPayoff.maxLoss(legs: naked) == .unlimited)
        #expect(OptionPayoff.maxProfit(legs: naked) == .amount(5))
        #expect(OptionPayoff.breakevens(legs: naked) == [105])
    }

    @Test("Quantity scales the payoff linearly")
    func quantityScales() {
        let tripled = [
            leg(.option(.call, strike: 100), .long, premium: 5, quantity: 3),
            leg(.option(.put, strike: 100), .long, premium: 4, quantity: 3),
        ]
        #expect(OptionPayoff.profit(legs: tripled, at: 100) == -27)
    }

    @Test("Profile spans the range inclusively")
    func profile() throws {
        let points = try OptionPayoff.profile(legs: straddle, from: 80, to: 120, steps: 4)
        #expect(points.count == 5)
        #expect(points[0].underlying == 80)
        #expect(points[2] == PayoffPoint(underlying: 100, profit: -9))
        #expect(points[4].underlying == 120)
    }

    @Test("Profile validates its range")
    func profileValidates() {
        #expect(throws: CalculationError.self) {
            _ = try OptionPayoff.profile(legs: straddle, from: 100, to: 80, steps: 4)
        }
        #expect(throws: CalculationError.self) {
            _ = try OptionPayoff.profile(legs: straddle, from: 80, to: 120, steps: 0)
        }
    }
}

@Suite("Option what-if scenario")
struct OptionScenarioTests {

    @Test("At expiry the scenario equals the payoff")
    func expiryEqualsPayoff() throws {
        let legs = [leg(.option(.call, strike: 100), .long, premium: 5)]
        let scenario = try OptionScenario.profit(
            legs: legs, futures: 112, timeToExpiryYears: 0, volatility: d("0.2")
        )
        #expect(scenario == OptionPayoff.profit(legs: legs, at: 112))
    }

    @Test("Buying at the model price and changing nothing is P/L zero")
    func flatScenarioIsZero() throws {
        let premium = try Black76.price(
            type: .call, futures: 100, strike: 100, timeToExpiryYears: 1, volatility: d("0.2")
        )
        let legs = [leg(.option(.call, strike: 100), .long, premium: premium)]
        let profit = try OptionScenario.profit(
            legs: legs, futures: 100, timeToExpiryYears: 1, volatility: d("0.2")
        )
        #expect(approx(profit, 0, tolerance: d("0.000000001")))
    }

    @Test("A rally helps the long call, time decay hurts it")
    func directionalScenario() throws {
        let legs = [leg(.option(.call, strike: 100), .long, premium: d("7.97"))]
        let rally = try OptionScenario.profit(
            legs: legs, futures: 115, timeToExpiryYears: d("0.5"), volatility: d("0.2")
        )
        #expect(rally > 0)
        let decay = try OptionScenario.profit(
            legs: legs, futures: 100, timeToExpiryYears: d("0.1"), volatility: d("0.2")
        )
        #expect(decay < 0)
    }

    @Test("Underlying legs are linear in the scenario")
    func underlyingLeg() throws {
        let legs = [leg(.underlying(entryPrice: 100), .long, premium: 0, quantity: 2)]
        let profit = try OptionScenario.profit(
            legs: legs, futures: 105, timeToExpiryYears: d("0.5"), volatility: d("0.2")
        )
        #expect(profit == 10)
    }
}

@Suite("Option position sizing")
struct OptionPositionSizingTests {

    @Test("Long options: the premium is the risk")
    func longSizing() throws {
        let result = try OptionPositionSizing.long(
            deposit: 1_000_000,
            riskPercent: d("0.02"),
            premiumPerContract: 4000,
            commissionRoundTripPerContract: 20
        )
        // Risk budget 20,000 / (4000 + 20) = 4 contracts.
        #expect(result.riskPerLot == 4020)
        #expect(result.lotsByRisk == 4)
        #expect(result.recommendedLots == 4)
        #expect(result.limitedByMargin == false)
        #expect(result.totalRisk == 16_080)
    }

    @Test("Margined options cap by the buyer's margin")
    func longMarginCap() throws {
        let result = try OptionPositionSizing.long(
            deposit: 10_000,
            riskPercent: d("0.5"),
            premiumPerContract: 1000,
            marginPerContract: 3000
        )
        #expect(result.lotsByRisk == 5)
        #expect(result.lotsByMargin == 3)
        #expect(result.recommendedLots == 3)
        #expect(result.limitedByMargin == true)
    }

    @Test("Short options size against a premium stop")
    func shortSizing() throws {
        let result = try OptionPositionSizing.short(
            deposit: 1_000_000,
            riskPercent: d("0.02"),
            premiumReceivedPerContract: 3000,
            stopPremiumPerContract: 5000,
            commissionRoundTripPerContract: 20,
            marginPerContract: 15_000
        )
        // Risk per contract = 2000 + 20; budget 20,000 -> 9 contracts.
        #expect(result.lotsByRisk == 9)
        #expect(result.lotsByMargin == 66)
        #expect(result.recommendedLots == 9)
    }

    @Test("Short sizing validates the stop and the margin")
    func shortValidates() {
        #expect(throws: CalculationError.stopOnWrongSide) {
            _ = try OptionPositionSizing.short(
                deposit: 1_000_000, riskPercent: d("0.02"),
                premiumReceivedPerContract: 3000, stopPremiumPerContract: 2000,
                marginPerContract: 15_000
            )
        }
        #expect(throws: CalculationError.self) {
            _ = try OptionPositionSizing.short(
                deposit: 1_000_000, riskPercent: d("0.02"),
                premiumReceivedPerContract: 3000, stopPremiumPerContract: 5000,
                marginPerContract: 0
            )
        }
    }
}
