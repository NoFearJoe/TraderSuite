import Foundation

/// A take-profit level as entered: its price and the lots closed there, or nil to share the rest
/// evenly.
public struct TakeProfitTarget: Sendable, Hashable, Codable {
    public let price: Decimal
    public let lots: Int?

    public init(price: Decimal, lots: Int?) {
        self.price = price
        self.lots = lots
    }
}

/// One level of a computed plan.
public struct TakeProfitLeg: Sendable, Hashable {
    public let price: Decimal
    /// Lots closed at this level: as typed, or this level's share of the rest.
    public let lots: Int
    /// Money made when this level is hit, commission included for its lots.
    public let profit: Decimal
}

public struct TakeProfitPlan: Sendable, Hashable {
    public let legs: [TakeProfitLeg]
    /// Lots the levels close; at most the position's.
    public let assignedLots: Int
    /// Lots no level closes: typed numbers that add up to less than the position, with no blank level.
    public let unassignedLots: Int
    /// Money made when every level is hit, commission included.
    public let totalProfit: Decimal
}

/// Why a set of levels can't be planned.
public enum TakeProfitProblem: Sendable, Hashable {
    /// The level at `index` is at or behind the entry: hitting it makes no profit.
    case wrongSide(index: Int)
    /// The typed lots add up to more than the position.
    case tooManyLots
}

public enum TakeProfitOutcome: Sendable, Hashable {
    case plan(TakeProfitPlan)
    case invalid(TakeProfitProblem)
}

/// Several take-profit levels on one position (web 2026-11-21, iOS 2026-12-20): each level closes a
/// part of the lots, and the profit of the plan is the sum over the levels. Exact decimal money, the
/// sizing model's convention: price moves in ticks (`stepPrice` money per `minStep`) and the
/// round-trip commission is paid once per lot.
public enum TakeProfits {

    /// Lots per level for a position of `totalLots`: typed numbers as they are, and what remains split
    /// evenly between the blank levels, the first ones getting one more when it doesn't divide. Nil
    /// when the typed numbers exceed the position (or one is negative).
    public static func allocate(_ targets: [TakeProfitTarget], totalLots: Int) -> [Int]? {
        if targets.contains(where: { ($0.lots ?? 0) < 0 }) { return nil }
        let typed = targets.reduce(0) { $0 + ($1.lots ?? 0) }
        guard typed <= totalLots else { return nil }
        let blanks = targets.filter { $0.lots == nil }.count
        let rest = totalLots - typed
        let share = blanks == 0 ? 0 : rest / blanks
        var extra = blanks == 0 ? 0 : rest - share * blanks
        return targets.map { target in
            if let lots = target.lots { return lots }
            let lots = share + (extra > 0 ? 1 : 0)
            if extra > 0 { extra -= 1 }
            return lots
        }
    }

    /// The plan for a `direction` position of `lots` at `entry` (an average price works: profit is
    /// then relative to it, as the averaging calculator shows it). Every level must be beyond the entry.
    public static func plan(
        direction: TradeDirection,
        entry: Decimal,
        lots: Int,
        targets: [TakeProfitTarget],
        minStep: Decimal,
        stepPrice: Decimal,
        commissionRoundTripPerLot: Decimal
    ) -> TakeProfitOutcome {
        if let wrong = targets.firstIndex(where: { direction == .long ? !($0.price > entry) : !($0.price < entry) }) {
            return .invalid(.wrongSide(index: wrong))
        }
        guard let allocation = allocate(targets, totalLots: lots) else { return .invalid(.tooManyLots) }

        let legs = targets.enumerated().map { index, target -> TakeProfitLeg in
            let legLots = allocation[index]
            let ticks = direction == .long ? (target.price - entry) / minStep : (entry - target.price) / minStep
            let profit: Decimal = legLots == 0 ? 0 : (ticks * stepPrice - commissionRoundTripPerLot) * Decimal(legLots)
            return TakeProfitLeg(price: target.price, lots: legLots, profit: profit)
        }
        let assigned = allocation.reduce(0, +)
        return .plan(TakeProfitPlan(
            legs: legs,
            assignedLots: assigned,
            unassignedLots: lots - assigned,
            totalProfit: legs.reduce(Decimal(0)) { $0 + $1.profit }
        ))
    }

    /// Reward per unit of risk: `profit / risk`; nil when there is no risk to divide by.
    public static func rewardToRisk(profit: Decimal, risk: Decimal) -> Decimal? {
        risk > 0 ? profit / risk : nil
    }
}
