import Foundation
@testable import Core

/// Shared bond-test fixtures (port of the web's `BondFixtures.ts`).
enum BondFixtures {
    /// Fixed settlement instant; offsets in whole days keep ACT/365 fractions exact (365 days = 1.0 years).
    static let settlement = Date(timeIntervalSince1970: 1_750_000_000)

    static func days(_ n: Int) -> Date {
        settlement.addingTimeInterval(TimeInterval(n) * 86_400)
    }

    /// Exact Decimal from a literal string.
    static func d(_ s: String) -> Decimal { Decimal(string: s)! }

    /// Vitest's `toBeCloseTo(expected, digits)`: |actual − expected| < 10^−digits / 2.
    static func close(_ actual: Double?, _ expected: Double, _ digits: Int = 2) -> Bool {
        guard let actual else { return false }
        return abs(actual - expected) < pow(10, -Double(digits)) / 2
    }

    static func coupon(_ day: Int, _ amount: Decimal, isEstimated: Bool = false) -> BondCashFlow {
        BondCashFlow(date: days(day), amount: amount, kind: .coupon, isEstimated: isEstimated)
    }

    static func principal(_ day: Int, _ amount: Decimal) -> BondCashFlow {
        BondCashFlow(date: days(day), amount: amount, kind: .principal)
    }

    static let moscow = TimeZone(identifier: "Europe/Moscow")!
}
