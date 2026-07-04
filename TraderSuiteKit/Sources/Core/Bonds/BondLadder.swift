import Foundation

/// A bond position inside a ladder: a per-bond schedule times a quantity.
public struct BondHolding: Sendable, Hashable {
    /// Display label used in `LadderPayment.sources` (e.g. the bond's symbol).
    public let name: String
    public let quantity: Int
    public let flows: [BondCashFlow]

    public init(name: String, quantity: Int, flows: [BondCashFlow]) {
        self.name = name
        self.quantity = quantity
        self.flows = flows
    }
}

/// One combined payment date of the ladder.
public struct LadderPayment: Sendable, Hashable {
    public let date: Date
    public let amount: Decimal
    /// Names of the holdings paying on this date, sorted.
    public let sources: [String]
}

/// Bond-ladder planning: merge per-bond schedules into one payment calendar
/// and split a budget across the rungs.
public enum BondLadder {

    /// Upcoming payments across all holdings, grouped by date, sorted.
    /// Flows on or before `from` are dropped.
    public static func calendar(holdings: [BondHolding], from: Date) -> [LadderPayment] {
        var byDate: [Date: (amount: Decimal, sources: Set<String>)] = [:]
        for holding in holdings {
            for flow in holding.flows where flow.date > from {
                let amount = flow.amount * Decimal(holding.quantity)
                var entry = byDate[flow.date] ?? (0, [])
                entry.amount += amount
                entry.sources.insert(holding.name)
                byDate[flow.date] = entry
            }
        }
        return byDate
            .map { LadderPayment(date: $0.key, amount: $0.value.amount, sources: $0.value.sources.sorted()) }
            .sorted { $0.date < $1.date }
    }

    /// Splits the budget into equal slices — one per rung — and floors each
    /// slice by that rung's unit cost (dirty price + commission per bond).
    public static func evenAllocation(budget: Decimal, unitCosts: [Decimal]) throws -> [Int] {
        guard budget > 0 else { throw CalculationError.nonPositiveDeposit }
        guard !unitCosts.isEmpty else { throw CalculationError.invalidInput("unitCosts is empty") }
        guard unitCosts.allSatisfy({ $0 > 0 }) else {
            throw CalculationError.invalidInput("every unit cost must be > 0")
        }
        let slice = budget / Decimal(unitCosts.count)
        return unitCosts.map { DecimalMath.floorLots(slice / $0) }
    }
}
