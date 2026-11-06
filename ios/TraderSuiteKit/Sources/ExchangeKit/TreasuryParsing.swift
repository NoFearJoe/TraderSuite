import Foundation
import Core

/// Pure functions mapping TreasuryDirect auction records to domain types.
///
/// Verified field mapping (2026-07-07, `TA_WS/securities/search`):
///   symbol        <- cusip            (no ISIN in the feed)
///   coupon %      <- interestRate     (string, e.g. "4.375000")
///   maturity      <- maturityDate     ("yyyy-MM-dd'T'HH:mm:ss", US Eastern)
///   dated date    <- datedDate        (interest starts accruing)
///   reopenings    -> same cusip repeats once per auction; keep latest issue
///
/// US Treasuries pay EXACT semiannual coupons of rate/2 per 100 face and have
/// no amortization or offers, so the full schedule is generated locally — the
/// API has no cash-flow endpoint and needs none. НКД is computed from the
/// schedule too (the feed's accrued is as of the auction's issue date, stale
/// by construction).
enum TreasuryParsing {

    /// Treasury dates are calendar days in US Eastern time.
    static let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "America/New_York") ?? .current
        return calendar
    }()

    private static let dateFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: "America/New_York")
        formatter.dateFormat = "yyyy-MM-dd'T'HH:mm:ss"
        return formatter
    }()

    static func parseDate(_ raw: String?) -> Date? {
        guard let raw, !raw.isEmpty else { return nil }
        return dateFormatter.date(from: raw)
    }

    static func parseDecimal(_ raw: String?) -> Decimal? {
        guard let raw, !raw.isEmpty else { return nil }
        return Decimal(string: raw)
    }

    /// Outstanding fixed-coupon issues from a pile of auction records:
    /// reopenings deduped by CUSIP (latest issue wins — freshest reference),
    /// matured and inflation-linked rows dropped.
    static func summaries(from records: [TDSecurityRecord], now: Date) -> [BondSummary] {
        var latestByCusip: [String: TDSecurityRecord] = [:]
        for record in records {
            guard record.tips != "Yes" else { continue }
            guard let maturity = parseDate(record.maturityDate), maturity > now else { continue }
            guard parseDecimal(record.interestRate) != nil else { continue }
            if let current = latestByCusip[record.cusip] {
                let currentIssue = parseDate(current.issueDate) ?? .distantPast
                let candidateIssue = parseDate(record.issueDate) ?? .distantPast
                if candidateIssue <= currentIssue { continue }
            }
            latestByCusip[record.cusip] = record
        }
        return latestByCusip.values
            .compactMap { summary(from: $0, now: now) }
            .sorted { ($0.maturityDate ?? .distantFuture) < ($1.maturityDate ?? .distantFuture) }
    }

    static func summary(from record: TDSecurityRecord, now: Date) -> BondSummary? {
        guard let maturity = parseDate(record.maturityDate),
              let rate = parseDecimal(record.interestRate) else { return nil }
        let dated = parseDate(record.datedDate)
        let schedule = schedule(maturity: maturity, datedDate: dated, ratePercent: rate)
        let nextCoupon = schedule.flows.first { $0.kind == .coupon && $0.date > now }?.date

        return BondSummary(
            symbol: record.cusip,
            isin: nil,
            displayName: displayName(type: record.securityType, rate: rate, maturity: maturity),
            faceValue: 100,
            currencyCode: "USD",
            couponValue: rate / 2,          // per 100 face, exact by convention
            couponPercent: rate,
            couponPeriodDays: 182,
            nextCouponDate: nextCoupon,
            maturityDate: maturity,
            offerDate: nil,
            buybackPrice: nil,
            accruedInterest: accrued(schedule: schedule, ratePercent: rate, dated: dated, now: now),
            listingLevel: nil,
            category: .government
        )
    }

    /// "T-Note 4.375% · 05/2036" — locale-neutral, built from reference data.
    static func displayName(type: String, rate: Decimal, maturity: Date) -> String {
        let prefix = type == "Bond" ? "T-Bond" : "T-Note"
        let components = calendar.dateComponents([.month, .year], from: maturity)
        let month = String(format: "%02d", components.month ?? 0)
        let rateText = NSDecimalNumber(decimal: rate).stringValue
        return "\(prefix) \(rateText)% · \(month)/\(components.year ?? 0)"
    }

    /// The full coupon schedule, generated: semiannual dates anchored at the
    /// maturity and stepped back to the dated date, each paying rate/2 per
    /// 100 face; the principal (100) redeems at maturity. A note maturing on
    /// the last day of a month pays on month ends, so every date is computed
    /// from the maturity itself: stepping from the previous date would drift
    /// (Aug 31 -> Feb 28 -> Aug 28).
    static func schedule(maturity: Date, datedDate: Date?, ratePercent: Decimal) -> BondSchedule {
        let start = datedDate ?? calendar.date(byAdding: .year, value: -31, to: maturity)!
        let isMonthEnd = isLastDayOfMonth(maturity)
        var dates: [Date] = []
        var monthsBack = 0
        while let stepped = calendar.date(byAdding: .month, value: -monthsBack, to: maturity) {
            let date = isMonthEnd ? lastDayOfMonth(of: stepped) : stepped
            guard date > start else { break }
            dates.append(date)
            monthsBack += 6
        }
        var flows = dates.sorted().map {
            BondCashFlow(date: $0, amount: ratePercent / 2, kind: .coupon)
        }
        flows.append(BondCashFlow(date: maturity, amount: 100, kind: .principal))
        return BondSchedule(flows: flows, hasUndeterminedCoupons: false)
    }

    private static func isLastDayOfMonth(_ date: Date) -> Bool {
        calendar.isDate(date, inSameDayAs: lastDayOfMonth(of: date))
    }

    private static func lastDayOfMonth(of date: Date) -> Date {
        var components = calendar.dateComponents([.year, .month, .hour, .minute, .second], from: date)
        components.day = calendar.range(of: .day, in: .month, for: date)?.count
        return calendar.date(from: components) ?? date
    }

    /// НКД per 100 face at `now`: the elapsed fraction of the running coupon,
    /// actual/actual within the period (the UST street convention).
    static func accrued(
        schedule: BondSchedule,
        ratePercent: Decimal,
        dated: Date?,
        now: Date
    ) -> Decimal? {
        let coupons = schedule.flows.filter { $0.kind == .coupon }
        guard let next = coupons.first(where: { $0.date > now }) else { return nil }
        let previous = coupons.last { $0.date <= now }?.date ?? dated
        guard let previous, previous <= now else { return 0 }
        // Whole calendar days, not raw time intervals — a DST transition
        // inside the period would otherwise skew the fraction by an hour.
        let periodDays = calendar.dateComponents([.day], from: previous, to: next.date).day ?? 0
        guard periodDays > 0 else { return 0 }
        let elapsedDays = calendar.dateComponents([.day], from: previous, to: now).day ?? 0
        return ratePercent / 2 * Decimal(elapsedDays) / Decimal(periodDays)
    }
}
