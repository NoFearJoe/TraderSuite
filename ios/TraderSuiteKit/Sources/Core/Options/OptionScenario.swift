import Foundation

/// "What if": model P/L of a multi-leg position at a future moment BEFORE
/// expiration — the underlying moved, time passed, volatility changed.
/// Option legs are repriced with Black-76; underlying legs are linear.
public enum OptionScenario {

    /// Profit of the whole position under the scenario. `volatility` applies to
    /// every option leg (a single-vol simplification; reprice legs individually
    /// with `Black76.price` when per-leg vols matter). With
    /// `timeToExpiryYears <= 0` this is exactly the expiration payoff.
    public static func profit(
        legs: [OptionLeg],
        futures: Decimal,
        timeToExpiryYears: Decimal,
        volatility: Decimal,
        rate: Decimal = 0
    ) throws -> Decimal {
        guard timeToExpiryYears > 0 else {
            return OptionPayoff.profit(legs: legs, at: futures)
        }
        var total: Decimal = 0
        for leg in legs {
            let value: Decimal
            switch leg.kind {
            case .option(let type, let strike):
                value = try Black76.price(
                    type: type,
                    futures: futures,
                    strike: strike,
                    timeToExpiryYears: timeToExpiryYears,
                    volatility: volatility,
                    rate: rate
                )
            case .underlying(let entry):
                value = futures - entry
            }
            let perContract: Decimal
            switch leg.side {
            case .long:  perContract = value - leg.premium
            case .short: perContract = leg.premium - value
            }
            total += perContract * Decimal(leg.quantity)
        }
        return total
    }
}
