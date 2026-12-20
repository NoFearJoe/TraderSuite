import Foundation

/// One month of coupon income against the goal.
public struct IncomeGoalMonth: Sendable, Hashable {
    public let month: IncomeGoal.YearMonth
    /// Coupons after tax (principal coming back is capital, not income).
    public let income: Decimal
    public let isEstimated: Bool
    public let meetsGoal: Bool
}

public struct IncomeGoalResult: Sendable, Hashable {
    public let target: Decimal
    /// The next 12 months, the current one first.
    public let months: [IncomeGoalMonth]
    /// Their income over 12.
    public let averageMonthly: Decimal
    /// averageMonthly / target, 0...∞.
    public let progress: Double
    /// target − averageMonthly when short, else 0.
    public let shortfall: Decimal
    /// Money to add at the portfolio's current yield (after tax) to close the shortfall; nil when the
    /// yield is unknown or zero, 0 when the goal is met.
    public let extraCapital: Decimal?
    public let monthsBelowGoal: Int
}

/// "I want N a month from coupons" (port of the website's `IncomeGoal.ts`): the coming year's coupons
/// month by month after tax, the average against the goal, and how much more money at the current
/// yield would close the gap.
public enum IncomeGoal {

    /// A calendar month (the web's `Temporal.PlainYearMonth`); `description` is "yyyy-MM".
    public struct YearMonth: Sendable, Hashable, Comparable, CustomStringConvertible {
        public let year: Int
        /// 1...12.
        public let month: Int

        public init(year: Int, month: Int) {
            self.year = year
            self.month = month
        }

        public static func < (a: YearMonth, b: YearMonth) -> Bool {
            (a.year, a.month) < (b.year, b.month)
        }

        public var description: String {
            String(format: "%04d-%02d", year, month)
        }

        /// This month moved by `months`.
        public func adding(months: Int) -> YearMonth {
            let index = year * 12 + (month - 1) + months
            return YearMonth(year: index.floorDiv(12), month: index.floorMod(12) + 1)
        }
    }

    /// - Parameters:
    ///   - couponTaxRate: the tax rate on coupons (0 when exempt).
    ///   - currentYield: the portfolio's current yield before tax as a fraction (coupons a year over the
    ///     clean price).
    ///   - timeZone: the zone months are read in (MOEX: Europe/Moscow).
    public static func calculate(
        payments: [LadderPayment],
        target: Decimal,
        couponTaxRate: Decimal,
        currentYield: Double?,
        now: Date,
        timeZone: TimeZone
    ) throws -> IncomeGoalResult {
        guard target > 0 else { throw CalculationError.invalidInput("target must be > 0") }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        func yearMonth(_ date: Date) -> YearMonth {
            let parts = calendar.dateComponents([.year, .month], from: date)
            return YearMonth(year: parts.year!, month: parts.month!)
        }
        let keep = 1 - couponTaxRate
        let first = yearMonth(now)
        let months = (0..<12).map { first.adding(months: $0) }
        var income: [YearMonth: (amount: Decimal, estimated: Bool)] = [:]
        for month in months { income[month] = (0, false) }
        for payment in payments {
            let key = yearMonth(payment.date)
            guard var entry = income[key], payment.couponAmount > 0 else { continue }
            entry.amount += payment.couponAmount * keep
            entry.estimated = entry.estimated || payment.isEstimated
            income[key] = entry
        }
        let rows = months.map { month in
            let entry = income[month] ?? (0, false)
            return IncomeGoalMonth(
                month: month, income: entry.amount, isEstimated: entry.estimated, meetsGoal: entry.amount >= target
            )
        }
        let averageMonthly = rows.reduce(Decimal(0)) { $0 + $1.income } / 12
        let shortfall = averageMonthly >= target ? 0 : target - averageMonthly
        let netYield: Decimal? = if let currentYield, currentYield > 0 {
            try ModelBoundary.decimal(currentYield) * keep
        } else {
            nil
        }
        let extraCapital: Decimal? = if shortfall == 0 {
            0
        } else if let netYield, netYield > 0 {
            shortfall * 12 / netYield
        } else {
            nil
        }
        return IncomeGoalResult(
            target: target,
            months: rows,
            averageMonthly: averageMonthly,
            progress: ModelBoundary.double(averageMonthly) / ModelBoundary.double(target),
            shortfall: shortfall,
            extraCapital: extraCapital,
            monthsBelowGoal: rows.filter { !$0.meetsGoal }.count
        )
    }
}

private extension Int {
    func floorDiv(_ d: Int) -> Int { Int((Double(self) / Double(d)).rounded(.down)) }
    func floorMod(_ d: Int) -> Int { ((self % d) + d) % d }
}
