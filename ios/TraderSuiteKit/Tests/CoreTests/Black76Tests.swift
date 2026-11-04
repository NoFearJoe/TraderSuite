import Testing
import Foundation
@testable import Core

private func d(_ s: String) -> Decimal { Decimal(string: s)! }

private func approx(_ value: Decimal, _ expected: Decimal, tolerance: Decimal) -> Bool {
    abs(value - expected) <= tolerance
}

@Suite("Black-76 pricing, greeks, implied volatility")
struct Black76Tests {

    // MARK: - Price

    @Test("ATM call reference value (F=K=100, T=1, vol=20%, r=0)")
    func atmCall() throws {
        let price = try Black76.price(
            type: .call, futures: 100, strike: 100, timeToExpiryYears: 1, volatility: d("0.2")
        )
        // Textbook value: 100 * (N(0.1) - N(-0.1)) = 7.965567.
        #expect(approx(price, d("7.965567"), tolerance: d("0.0001")))
    }

    @Test("ATM put equals the ATM call when r=0")
    func atmPutCallSymmetry() throws {
        let call = try Black76.price(
            type: .call, futures: 100, strike: 100, timeToExpiryYears: 1, volatility: d("0.2")
        )
        let put = try Black76.price(
            type: .put, futures: 100, strike: 100, timeToExpiryYears: 1, volatility: d("0.2")
        )
        #expect(approx(call, put, tolerance: d("0.000000001")))
    }

    @Test("Put-call parity: C - P = e^{-rT}(F - K)")
    func parity() throws {
        let call = try Black76.price(
            type: .call, futures: 110, strike: 100,
            timeToExpiryYears: d("0.5"), volatility: d("0.25"), rate: d("0.05")
        )
        let put = try Black76.price(
            type: .put, futures: 110, strike: 100,
            timeToExpiryYears: d("0.5"), volatility: d("0.25"), rate: d("0.05")
        )
        // e^{-0.025} * 10 = 9.7530991.
        #expect(approx(call - put, d("9.7530991"), tolerance: d("0.000001")))
    }

    @Test("Price is increasing in volatility and above intrinsic")
    func monotonicity() throws {
        let lowVol = try Black76.price(
            type: .call, futures: 120, strike: 100, timeToExpiryYears: d("0.25"), volatility: d("0.1")
        )
        let highVol = try Black76.price(
            type: .call, futures: 120, strike: 100, timeToExpiryYears: d("0.25"), volatility: d("0.4")
        )
        #expect(highVol > lowVol)
        #expect(lowVol > 20)   // above intrinsic F - K
    }

    @Test("Invalid inputs throw")
    func inputValidation() {
        #expect(throws: CalculationError.self) {
            _ = try Black76.price(type: .call, futures: 100, strike: 100, timeToExpiryYears: 0, volatility: d("0.2"))
        }
        #expect(throws: CalculationError.self) {
            _ = try Black76.price(type: .call, futures: 100, strike: 100, timeToExpiryYears: 1, volatility: 0)
        }
        #expect(throws: CalculationError.self) {
            _ = try Black76.price(type: .call, futures: -5, strike: 100, timeToExpiryYears: 1, volatility: d("0.2"))
        }
    }

    // MARK: - Greeks

    @Test("ATM greeks reference values")
    func atmGreeks() throws {
        let greeks = try Black76.greeks(
            type: .call, futures: 100, strike: 100, timeToExpiryYears: 1, volatility: d("0.2")
        )
        #expect(approx(greeks.delta, d("0.539828"), tolerance: d("0.0001")))
        #expect(approx(greeks.gamma, d("0.0198476"), tolerance: d("0.00001")))
        #expect(approx(greeks.vega, d("39.6953"), tolerance: d("0.001")))
        // Theta per year = -3.96953 -> per day.
        #expect(approx(greeks.thetaPerDay, d("-0.0108754"), tolerance: d("0.00001")))
        // r = 0: rho = -T * price.
        #expect(approx(greeks.rho, d("-7.965567"), tolerance: d("0.001")))
    }

    @Test("Put delta is negative and mirrors the call")
    func putDelta() throws {
        let call = try Black76.greeks(
            type: .call, futures: 100, strike: 100, timeToExpiryYears: 1, volatility: d("0.2")
        )
        let put = try Black76.greeks(
            type: .put, futures: 100, strike: 100, timeToExpiryYears: 1, volatility: d("0.2")
        )
        #expect(put.delta < 0)
        // With r = 0: delta_call - delta_put = 1.
        #expect(approx(call.delta - put.delta, 1, tolerance: d("0.000001")))
        // Gamma and vega are side-independent.
        #expect(approx(call.gamma, put.gamma, tolerance: d("0.000000001")))
        #expect(approx(call.vega, put.vega, tolerance: d("0.000000001")))
    }

    // MARK: - Implied volatility

    @Test("Implied volatility round-trips the model price")
    func impliedVolRoundTrip() throws {
        let price = try Black76.price(
            type: .put, futures: 90, strike: 100, timeToExpiryYears: d("0.25"), volatility: d("0.35")
        )
        let vol = try ImpliedVolatility.solve(
            type: .put, futures: 90, strike: 100, timeToExpiryYears: d("0.25"), optionPrice: price
        )
        #expect(approx(vol, d("0.35"), tolerance: d("0.0001")))
    }

    @Test("Price outside no-arbitrage bounds throws noSolution")
    func noArbitrageBounds() {
        // Above the discounted futures price — no vol can produce it.
        #expect(throws: CalculationError.self) {
            _ = try ImpliedVolatility.solve(
                type: .call, futures: 100, strike: 100, timeToExpiryYears: 1, optionPrice: 200
            )
        }
        // Below intrinsic (F=120, K=100, intrinsic 20).
        #expect(throws: CalculationError.self) {
            _ = try ImpliedVolatility.solve(
                type: .call, futures: 120, strike: 100, timeToExpiryYears: 1, optionPrice: 15
            )
        }
    }
}
