import Foundation

/// The "monthly coupon income" strategy math: which calendar months a bond
/// pays in, and a greedy pick of bonds that covers all twelve.
public enum BondIncome {

    /// Calendar months (1...12) in which a bond pays coupons, projected one
    /// year ahead from its next coupon with the coupon period. Semiannual
    /// payers cover 2 months, quarterly 4, monthly all 12.
    public static func couponMonths(
        nextCoupon: Date,
        couponPeriodDays: Int,
        calendar: Calendar
    ) -> Set<Int> {
        guard couponPeriodDays > 0 else { return [] }
        var months: Set<Int> = []
        var cursor = nextCoupon
        let horizon = calendar.date(byAdding: .day, value: 366, to: nextCoupon) ?? nextCoupon
        while cursor < horizon && months.count < 12 {
            if let month = calendar.dateComponents([.month], from: cursor).month {
                months.insert(month)
            }
            guard let next = calendar.date(byAdding: .day, value: couponPeriodDays, to: cursor) else {
                break
            }
            cursor = next
        }
        return months
    }

    /// One pickable bond: its symbol and the months it pays in.
    public struct Candidate: Sendable, Hashable {
        public let symbol: String
        public let months: Set<Int>

        public init(symbol: String, months: Set<Int>) {
            self.symbol = symbol
            self.months = months
        }
    }

    /// Greedy set cover of the 12 months: repeatedly take the candidate that
    /// adds the most still-uncovered months (ties: the earlier candidate, so
    /// callers can pre-sort by preference). Stops when every month is covered
    /// or no candidate adds anything — full coverage is NOT guaranteed, the
    /// caller shows the gaps.
    public static func greedyCover(candidates: [Candidate]) -> [Candidate] {
        var uncovered = Set(1...12)
        var remaining = candidates
        var picked: [Candidate] = []

        while !uncovered.isEmpty, !remaining.isEmpty {
            var bestIndex: Int?
            var bestGain = 0
            for (index, candidate) in remaining.enumerated() {
                let gain = candidate.months.intersection(uncovered).count
                if gain > bestGain {
                    bestGain = gain
                    bestIndex = index
                }
            }
            guard let bestIndex, bestGain > 0 else { break }
            let best = remaining.remove(at: bestIndex)
            picked.append(best)
            uncovered.subtract(best.months)
        }
        return picked
    }

    /// The months a set of bonds covers together.
    public static func coverage(of candidates: [Candidate]) -> Set<Int> {
        candidates.reduce(into: Set<Int>()) { $0.formUnion($1.months) }
    }
}
