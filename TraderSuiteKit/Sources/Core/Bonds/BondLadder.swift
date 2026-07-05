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
    /// couponAmount + principalAmount.
    public let amount: Decimal
    /// Coupon money paid on this date.
    public let couponAmount: Decimal
    /// Principal money (amortizations/redemptions) paid on this date.
    public let principalAmount: Decimal
    /// Names of the holdings paying on this date, sorted.
    public let sources: [String]
    /// True when any merged flow is an estimate (floater coupons).
    public let isEstimated: Bool
}

/// Bond-ladder planning: merge per-bond schedules into one payment calendar
/// and split a budget across the rungs.
public enum BondLadder {

    /// Upcoming payments across all holdings, grouped by date, sorted.
    /// Flows on or before `from` are dropped.
    ///
    /// `shiftingToBusinessDays`: exchanges pay weekend-dated coupons on the
    /// next business day — pass a calendar (e.g. Moscow-pinned) to shift such
    /// dates forward before filtering and grouping. Weekends only; exchange
    /// holidays are out of scope.
    public static func calendar(
        holdings: [BondHolding],
        from: Date,
        shiftingToBusinessDays businessCalendar: Calendar? = nil
    ) -> [LadderPayment] {
        var byDate: [Date: (coupons: Decimal, principal: Decimal, sources: Set<String>, estimated: Bool)] = [:]
        for holding in holdings {
            for flow in holding.flows {
                let payDate = businessCalendar.map { nextBusinessDay(flow.date, calendar: $0) }
                    ?? flow.date
                guard payDate > from else { continue }
                let amount = flow.amount * Decimal(holding.quantity)
                var entry = byDate[payDate] ?? (0, 0, [], false)
                switch flow.kind {
                case .coupon:    entry.coupons += amount
                case .principal: entry.principal += amount
                }
                entry.sources.insert(holding.name)
                entry.estimated = entry.estimated || flow.isEstimated
                byDate[payDate] = entry
            }
        }
        return byDate
            .map { date, entry in
                LadderPayment(
                    date: date,
                    amount: entry.coupons + entry.principal,
                    couponAmount: entry.coupons,
                    principalAmount: entry.principal,
                    sources: entry.sources.sorted(),
                    isEstimated: entry.estimated
                )
            }
            .sorted { $0.date < $1.date }
    }

    /// The date itself when it is a business day, else the next weekday.
    public static func nextBusinessDay(_ date: Date, calendar: Calendar) -> Date {
        var result = date
        while calendar.isDateInWeekend(result) {
            guard let next = calendar.date(byAdding: .day, value: 1, to: result) else { break }
            result = next
        }
        return result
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
