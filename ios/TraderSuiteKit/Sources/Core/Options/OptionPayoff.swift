import Foundation

/// A payoff extreme that may be unbounded (e.g. a naked short call's loss).
public enum PayoffBound: Sendable, Hashable {
    case amount(Decimal)
    case unlimited
}

/// One point of a payoff chart.
public struct PayoffPoint: Sendable, Hashable {
    public let underlying: Decimal
    public let profit: Decimal

    public init(underlying: Decimal, profit: Decimal) {
        self.underlying = underlying
        self.profit = profit
    }
}

/// Expiration payoff of a multi-leg option strategy. The payoff is piecewise
/// linear with kinks only at strikes, so everything here is exact `Decimal`.
public enum OptionPayoff {

    /// Total profit of the strategy if the underlying settles at `underlying`.
    public static func profit(legs: [OptionLeg], at underlying: Decimal) -> Decimal {
        legs.reduce(0) { total, leg in
            let value = intrinsic(leg.kind, at: underlying)
            let perContract: Decimal
            switch leg.side {
            case .long:  perContract = value - leg.premium
            case .short: perContract = leg.premium - value
            }
            return total + perContract * Decimal(leg.quantity)
        }
    }

    /// Underlying prices where the strategy crosses zero at expiration, sorted.
    public static func breakevens(legs: [OptionLeg]) -> [Decimal] {
        let points = kinkPoints(legs: legs)
        let values = points.map { profit(legs: legs, at: $0) }
        var roots: [Decimal] = []

        for index in points.indices {
            if values[index] == 0 { roots.append(points[index]) }
            guard index + 1 < points.count else { continue }
            let y0 = values[index]
            let y1 = values[index + 1]
            if (y0 < 0 && y1 > 0) || (y0 > 0 && y1 < 0) {
                let x0 = points[index]
                let x1 = points[index + 1]
                let fraction = -y0 / (y1 - y0)
                roots.append(x0 + (x1 - x0) * fraction)
            }
        }

        // Right tail: linear with slope `rightSlope` beyond the last kink.
        if let lastX = points.last, let lastY = values.last {
            let slope = rightSlope(legs: legs)
            if slope != 0 {
                let root = lastX - lastY / slope
                if root > lastX { roots.append(root) }
            }
        }
        return Array(Set(roots)).sorted()
    }

    /// Best possible outcome at expiration (the underlying cannot go below 0).
    public static func maxProfit(legs: [OptionLeg]) -> PayoffBound {
        if rightSlope(legs: legs) > 0 { return .unlimited }
        let candidates = kinkPoints(legs: legs).map { profit(legs: legs, at: $0) }
        return .amount(candidates.max() ?? 0)
    }

    /// Worst possible outcome at expiration, as a (usually negative) profit.
    public static func maxLoss(legs: [OptionLeg]) -> PayoffBound {
        if rightSlope(legs: legs) < 0 { return .unlimited }
        let candidates = kinkPoints(legs: legs).map { profit(legs: legs, at: $0) }
        return .amount(candidates.min() ?? 0)
    }

    /// Evenly spaced chart points over [`from`, `to`].
    public static func profile(
        legs: [OptionLeg],
        from: Decimal,
        to: Decimal,
        steps: Int
    ) throws -> [PayoffPoint] {
        guard steps >= 1 else { throw CalculationError.invalidInput("steps must be >= 1") }
        guard to > from else { throw CalculationError.invalidInput("to must be > from") }
        let width = (to - from) / Decimal(steps)
        return (0...steps).map { step in
            let s = from + width * Decimal(step)
            return PayoffPoint(underlying: s, profit: profit(legs: legs, at: s))
        }
    }

    // MARK: - Internals

    /// Expiration value of one contract at underlying price `s` (before premium).
    private static func intrinsic(_ kind: OptionLeg.Kind, at s: Decimal) -> Decimal {
        switch kind {
        case .option(.call, let strike): return max(0, s - strike)
        case .option(.put, let strike):  return max(0, strike - s)
        case .underlying(let entry):     return s - entry
        }
    }

    /// 0 plus every strike, deduplicated and sorted. Underlying legs are linear
    /// everywhere and add no kink. Evaluating the payoff at these points (plus
    /// the tail slopes) fully determines the piecewise-linear curve on S >= 0.
    private static func kinkPoints(legs: [OptionLeg]) -> [Decimal] {
        var points: Set<Decimal> = [0]
        for leg in legs {
            if case .option(_, let strike) = leg.kind { points.insert(strike) }
        }
        return points.sorted()
    }

    /// d(profit)/dS above the highest strike: calls and underlying legs move
    /// 1:1 with S, puts are flat there.
    private static func rightSlope(legs: [OptionLeg]) -> Decimal {
        legs.reduce(0) { total, leg in
            let perContract: Decimal
            switch leg.kind {
            case .option(.call, _), .underlying: perContract = 1
            case .option(.put, _):               perContract = 0
            }
            let sign: Decimal = leg.side == .long ? 1 : -1
            return total + sign * perContract * Decimal(leg.quantity)
        }
    }
}
