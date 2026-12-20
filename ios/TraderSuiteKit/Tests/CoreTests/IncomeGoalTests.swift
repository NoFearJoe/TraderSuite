import Testing
import Foundation
@testable import Core

// Port of web/src/core/bonds/IncomeGoal.test.ts, case by case.

private let zone = BondFixtures.moscow
private let now = ISO8601DateFormatter().date(from: "2026-12-06T09:00:00Z")!

/// Midnight of a "yyyy-MM-dd" date in Moscow.
private func on(_ date: String) -> Date {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.timeZone = zone
    formatter.dateFormat = "yyyy-MM-dd"
    return formatter.date(from: date)!
}

private func payment(_ date: String, _ coupons: Decimal, _ principal: Decimal = 0, isEstimated: Bool = false) -> LadderPayment {
    LadderPayment(
        date: on(date),
        amount: coupons + principal,
        couponAmount: coupons,
        principalAmount: principal,
        sources: ["B"],
        isEstimated: isEstimated
    )
}

@Suite("IncomeGoal")
struct IncomeGoalTests {
    let payments = [
        payment("2026-12-20", 1200),
        payment("2027-03-20", 1200, 50_000), // principal is capital, not income
        payment("2027-06-20", 1200, 0, isEstimated: true),
        payment("2027-09-20", 1200),
        payment("2027-12-20", 1200), // the 13th month: outside the year
    ]

    @Test("spreads the coming year of coupons over months against the goal")
    func spreads() throws {
        let r = try IncomeGoal.calculate(
            payments: payments, target: 500, couponTaxRate: 0, currentYield: 0.12, now: now, timeZone: zone
        )
        #expect(r.months.first?.month.description == "2026-12")
        #expect(r.months.count == 12)
        #expect(r.averageMonthly == 400) // 4 × 1200 / 12
        #expect(BondFixtures.close(r.progress, 0.8, 9))
        #expect(r.shortfall == 100)
        #expect(r.extraCapital == 10_000) // 100 × 12 / 0.12
        #expect(r.monthsBelowGoal == 8)
        #expect(r.months.first { $0.month.description == "2027-06" }?.isEstimated == true)
    }

    @Test("counts coupons after tax, and the extra capital at the after-tax yield")
    func afterTax() throws {
        let r = try IncomeGoal.calculate(
            payments: payments, target: 500, couponTaxRate: BondFixtures.d("0.13"), currentYield: 0.12,
            now: now, timeZone: zone
        )
        #expect(r.averageMonthly == 348) // 400 × 0.87
        #expect(BondFixtures.close(r.extraCapital.map(ModelBoundary.double), 152.0 * 12 / (0.12 * 0.87), 6))
    }

    @Test("a met goal needs nothing more; an unknown yield gives no estimate")
    func metGoalAndUnknownYield() throws {
        #expect(try IncomeGoal.calculate(
            payments: payments, target: 300, couponTaxRate: 0, currentYield: nil, now: now, timeZone: zone
        ).extraCapital == 0)
        #expect(try IncomeGoal.calculate(
            payments: payments, target: 500, couponTaxRate: 0, currentYield: nil, now: now, timeZone: zone
        ).extraCapital == nil)
        #expect(throws: CalculationError.self) {
            _ = try IncomeGoal.calculate(
                payments: payments, target: 0, couponTaxRate: 0, currentYield: 0.1, now: now, timeZone: zone
            )
        }
    }

    @Test("months roll over the year end")
    func yearMonthArithmetic() {
        let december = IncomeGoal.YearMonth(year: 2026, month: 12)
        #expect(december.adding(months: 1) == IncomeGoal.YearMonth(year: 2027, month: 1))
        #expect(december.adding(months: -12) == IncomeGoal.YearMonth(year: 2025, month: 12))
    }
}
