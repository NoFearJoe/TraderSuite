import Foundation

/// Inverse of Black-76: the volatility that reproduces an observed premium
/// (e.g. a quote the trader read in their broker's terminal).
public enum ImpliedVolatility {

    /// Solved by bisection on σ ∈ [0.01%, 500%] — the Black-76 price is
    /// strictly increasing in volatility.
    public static func solve(
        type: OptionType,
        futures: Decimal,
        strike: Decimal,
        timeToExpiryYears: Decimal,
        rate: Decimal = 0,
        optionPrice: Decimal
    ) throws -> Decimal {
        guard optionPrice > 0 else {
            throw CalculationError.invalidInput("optionPrice must be > 0")
        }
        // Validates futures/strike/time; the probe volatility is arbitrary.
        let probe = try Black76.inputs(
            futures: futures, strike: strike,
            timeToExpiryYears: timeToExpiryYears, volatility: 1, rate: rate
        )
        let target = NSDecimalNumber(decimal: optionPrice).doubleValue

        // No-arbitrage bounds: discounted intrinsic below, discounted F (call)
        // or K (put) above. Outside them no volatility can match the price.
        let intrinsic: Double
        let upper: Double
        switch type {
        case .call:
            intrinsic = probe.discount * max(0, probe.f - probe.k)
            upper = probe.discount * probe.f
        case .put:
            intrinsic = probe.discount * max(0, probe.k - probe.f)
            upper = probe.discount * probe.k
        }
        guard target > intrinsic, target < upper else {
            throw CalculationError.noSolution("price is outside no-arbitrage bounds")
        }

        var low = 0.0001, high = 5.0
        func priceAt(_ sigma: Double) -> Double {
            Black76.priceDouble(
                type: type,
                Black76.Inputs(f: probe.f, k: probe.k, t: probe.t, sigma: sigma, r: probe.r)
            )
        }
        guard priceAt(low) <= target, priceAt(high) >= target else {
            throw CalculationError.noSolution("implied volatility outside [0.01%, 500%]")
        }
        for _ in 0..<200 {
            let mid = (low + high) / 2
            if priceAt(mid) < target { low = mid } else { high = mid }
        }
        return Decimal((low + high) / 2)
    }
}
