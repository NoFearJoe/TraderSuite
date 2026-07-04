import Foundation

/// Compound-interest math for "what if I reinvest the coupons" projections.
/// Exact `Decimal` — the exponent is a whole number of periods.
public enum Reinvestment {

    /// Future value after `periods` compounding periods at `ratePerPeriod`.
    public static func futureValue(
        principal: Decimal,
        ratePerPeriod: Decimal,
        periods: Int
    ) throws -> Decimal {
        guard principal > 0 else { throw CalculationError.invalidInput("principal must be > 0") }
        guard periods >= 0 else { throw CalculationError.invalidInput("periods must be >= 0") }
        guard ratePerPeriod > -1 else { throw CalculationError.invalidInput("rate must be > -100%") }
        return principal * pow(1 + ratePerPeriod, periods)
    }

    /// Convenience: an annual rate compounded `compoundingsPerYear` times
    /// (2 for the typical semi-annual coupon) over a whole number of years.
    public static func futureValue(
        principal: Decimal,
        annualRate: Decimal,
        compoundingsPerYear: Int,
        years: Int
    ) throws -> Decimal {
        guard compoundingsPerYear > 0 else {
            throw CalculationError.invalidInput("compoundingsPerYear must be > 0")
        }
        return try futureValue(
            principal: principal,
            ratePerPeriod: annualRate / Decimal(compoundingsPerYear),
            periods: compoundingsPerYear * years
        )
    }
}
