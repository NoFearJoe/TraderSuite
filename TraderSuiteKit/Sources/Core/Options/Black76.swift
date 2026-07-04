import Foundation

/// Sensitivities of one option contract (Black-76).
public struct OptionGreeks: Sendable, Hashable {
    /// Price change per 1.0 move of the futures price.
    public let delta: Decimal
    /// Delta change per 1.0 move of the futures price.
    public let gamma: Decimal
    /// Price change per 1.00 (100 percentage points) of volatility; divide by
    /// 100 for the usual "per 1 vol point".
    public let vega: Decimal
    /// Time decay per calendar day (negative for a bought option).
    public let thetaPerDay: Decimal
    /// Price change per 1.00 of the risk-free rate.
    public let rho: Decimal
}

/// Black-76: European options on futures — the model matching FORTS options.
/// MOEX margined options are American, but on futures without dividends the
/// European price is the standard first-order estimate.
///
/// EXCEPTION to the "all money in Decimal" rule: ln/exp/√/normal CDF have no
/// closed `Decimal` form, so internals run in `Double`; only the API boundary
/// is `Decimal`. A model price is an estimate, not an accounting value —
/// Double's ~15 significant digits exceed the model's own accuracy.
public enum Black76 {

    /// Theoretical premium per contract, in the same units as `futures`/`strike`.
    /// `rate` defaults to 0 — correct for MOEX margined (futures-style) options.
    public static func price(
        type: OptionType,
        futures: Decimal,
        strike: Decimal,
        timeToExpiryYears: Decimal,
        volatility: Decimal,
        rate: Decimal = 0
    ) throws -> Decimal {
        let v = try inputs(
            futures: futures, strike: strike,
            timeToExpiryYears: timeToExpiryYears, volatility: volatility, rate: rate
        )
        return Decimal(priceDouble(type: type, v))
    }

    public static func greeks(
        type: OptionType,
        futures: Decimal,
        strike: Decimal,
        timeToExpiryYears: Decimal,
        volatility: Decimal,
        rate: Decimal = 0
    ) throws -> OptionGreeks {
        let v = try inputs(
            futures: futures, strike: strike,
            timeToExpiryYears: timeToExpiryYears, volatility: volatility, rate: rate
        )
        let pdf = normPDF(v.d1)
        let price = priceDouble(type: type, v)

        let delta: Double
        switch type {
        case .call: delta = v.discount * normCDF(v.d1)
        case .put:  delta = -v.discount * normCDF(-v.d1)
        }
        let gamma = v.discount * pdf / (v.f * v.sigma * v.sqrtT)
        let vega = v.f * v.discount * pdf * v.sqrtT
        let thetaPerYear = -v.f * v.discount * pdf * v.sigma / (2 * v.sqrtT) + v.r * price
        let rho = -v.t * price

        return OptionGreeks(
            delta: Decimal(delta),
            gamma: Decimal(gamma),
            vega: Decimal(vega),
            thetaPerDay: Decimal(thetaPerYear / 365),
            rho: Decimal(rho)
        )
    }

    // MARK: - Double-domain internals (shared with the implied-vol solver)

    struct Inputs {
        let f, k, t, sigma, r: Double
        let sqrtT, d1, d2, discount: Double
    }

    static func inputs(
        futures: Decimal,
        strike: Decimal,
        timeToExpiryYears: Decimal,
        volatility: Decimal,
        rate: Decimal
    ) throws -> Inputs {
        guard futures > 0, strike > 0 else {
            throw CalculationError.invalidInput("futures and strike must be > 0")
        }
        guard timeToExpiryYears > 0 else {
            throw CalculationError.invalidInput("timeToExpiryYears must be > 0")
        }
        guard volatility > 0 else {
            throw CalculationError.invalidInput("volatility must be > 0")
        }
        return Inputs(
            f: NSDecimalNumber(decimal: futures).doubleValue,
            k: NSDecimalNumber(decimal: strike).doubleValue,
            t: NSDecimalNumber(decimal: timeToExpiryYears).doubleValue,
            sigma: NSDecimalNumber(decimal: volatility).doubleValue,
            r: NSDecimalNumber(decimal: rate).doubleValue
        )
    }

    static func priceDouble(type: OptionType, _ v: Inputs) -> Double {
        switch type {
        case .call: return v.discount * (v.f * normCDF(v.d1) - v.k * normCDF(v.d2))
        case .put:  return v.discount * (v.k * normCDF(-v.d2) - v.f * normCDF(-v.d1))
        }
    }

    static func normCDF(_ x: Double) -> Double {
        0.5 * erfc(-x / 2.0.squareRoot())
    }

    static func normPDF(_ x: Double) -> Double {
        exp(-x * x / 2) / (2 * Double.pi).squareRoot()
    }
}

extension Black76.Inputs {
    init(f: Double, k: Double, t: Double, sigma: Double, r: Double) {
        self.f = f
        self.k = k
        self.t = t
        self.sigma = sigma
        self.r = r
        self.sqrtT = t.squareRoot()
        self.d1 = (log(f / k) + sigma * sigma * t / 2) / (sigma * sqrtT)
        self.d2 = d1 - sigma * sqrtT
        self.discount = exp(-r * t)
    }
}
