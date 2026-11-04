import Testing
import Foundation
@testable import Core

@Suite("Bond income (monthly coupon coverage)")
struct BondIncomeTests {
    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }

    private func date(_ year: Int, _ month: Int, _ day: Int) -> Date {
        calendar.date(from: DateComponents(year: year, month: month, day: day))!
    }

    @Test("A semiannual payer covers two months, a quarterly one four")
    func couponMonths() {
        let semiannual = BondIncome.couponMonths(
            nextCoupon: date(2026, 8, 15), couponPeriodDays: 182, calendar: calendar
        )
        #expect(semiannual == [8, 2])

        let quarterly = BondIncome.couponMonths(
            nextCoupon: date(2026, 1, 20), couponPeriodDays: 91, calendar: calendar
        )
        #expect(quarterly == [1, 4, 7, 10])

        let monthly = BondIncome.couponMonths(
            nextCoupon: date(2026, 3, 1), couponPeriodDays: 30, calendar: calendar
        )
        #expect(monthly.count >= 12 || monthly.count == 12)
        #expect(monthly.isSuperset(of: [3, 4, 5, 6]))

        #expect(BondIncome.couponMonths(
            nextCoupon: date(2026, 3, 1), couponPeriodDays: 0, calendar: calendar
        ).isEmpty)
    }

    @Test("Greedy cover picks the biggest gain first and reports coverage")
    func greedyCover() {
        let a = BondIncome.Candidate(symbol: "A", months: [1, 4, 7, 10])   // quarterly
        let b = BondIncome.Candidate(symbol: "B", months: [2, 8])
        let c = BondIncome.Candidate(symbol: "C", months: [3, 9])
        let d = BondIncome.Candidate(symbol: "D", months: [5, 11])
        let e = BondIncome.Candidate(symbol: "E", months: [6, 12])
        let duplicate = BondIncome.Candidate(symbol: "F", months: [1, 7])  // adds nothing new

        let picked = BondIncome.greedyCover(candidates: [b, duplicate, a, c, d, e])
        #expect(picked.first?.symbol == "A")                // biggest gain first
        #expect(Set(picked.map(\.symbol)) == ["A", "B", "C", "D", "E"])
        #expect(BondIncome.coverage(of: picked) == Set(1...12))
    }

    @Test("Impossible coverage stops without spinning")
    func partialCover() {
        let only = BondIncome.Candidate(symbol: "A", months: [1, 7])
        let picked = BondIncome.greedyCover(candidates: [only])
        #expect(picked.map(\.symbol) == ["A"])
        #expect(BondIncome.coverage(of: picked) == [1, 7])
    }
}
