import Testing
import Foundation
@testable import ExchangeKit

@Suite("TreasuryDirect parsing")
struct TreasuryParsingTests {

    private func record(
        cusip: String = "91282CQQ7",
        type: String = "Note",
        rate: String? = "4.375000",
        maturity: String? = "2036-05-15T00:00:00",
        dated: String? = "2026-05-15T00:00:00",
        issue: String? = "2026-05-15T00:00:00",
        tips: String = "No"
    ) -> TDSecurityRecord {
        TDSecurityRecord(
            cusip: cusip,
            securityType: type,
            interestRate: rate,
            maturityDate: maturity,
            datedDate: dated,
            issueDate: issue,
            firstInterestPaymentDate: nil,
            accruedInterestPer1000: "7.2520400000",
            tips: tips
        )
    }

    private var now: Date { TreasuryParsing.parseDate("2026-08-15T00:00:00")! }

    @Test("Reopenings dedupe by CUSIP; matured and TIPS rows drop")
    func summariesFilter() {
        let records = [
            record(issue: "2026-05-15T00:00:00"),
            record(issue: "2026-07-15T00:00:00"),                       // reopening, newer
            record(cusip: "MATURED", maturity: "2026-05-15T00:00:00"),  // in the past
            record(cusip: "LINKER", tips: "Yes"),                       // inflation-linked
            record(cusip: "NORATE", rate: ""),                          // no fixed coupon
            record(cusip: "912810TX1", type: "Bond", rate: "4.750000",
                   maturity: "2054-11-15T00:00:00", dated: "2024-11-15T00:00:00",
                   issue: "2024-11-15T00:00:00"),
        ]
        let summaries = TreasuryParsing.summaries(from: records, now: now)
        #expect(summaries.map(\.symbol) == ["91282CQQ7", "912810TX1"])   // maturity ascending
    }

    @Test("A note maps to a semiannual government bond on face 100 USD")
    func summaryMapping() {
        let summary = TreasuryParsing.summaries(from: [record()], now: now)[0]
        #expect(summary.displayName == "T-Note 4.375% · 05/2036")
        #expect(summary.faceValue == 100)
        #expect(summary.currencyCode == "USD")
        #expect(summary.couponPercent == Decimal(string: "4.375"))
        #expect(summary.couponValue == Decimal(string: "4.375")! / 2)
        #expect(summary.couponPeriodDays == 182)
        #expect(summary.category == .government)
        #expect(summary.listingLevel == nil)
        #expect(summary.isin == nil)
        #expect(summary.nextCouponDate == TreasuryParsing.parseDate("2026-11-15T00:00:00"))
        #expect(summary.offerDate == nil)
    }

    @Test("The schedule is generated: 20 semiannual coupons plus the principal")
    func scheduleGeneration() {
        let schedule = TreasuryParsing.schedule(
            maturity: TreasuryParsing.parseDate("2036-05-15T00:00:00")!,
            datedDate: TreasuryParsing.parseDate("2026-05-15T00:00:00")!,
            ratePercent: Decimal(string: "4.375")!
        )
        let coupons = schedule.flows.filter { $0.kind == .coupon }
        let principal = schedule.flows.filter { $0.kind == .principal }
        #expect(coupons.count == 20)
        #expect(coupons.first?.date == TreasuryParsing.parseDate("2026-11-15T00:00:00"))
        #expect(coupons.last?.date == TreasuryParsing.parseDate("2036-05-15T00:00:00"))
        #expect(coupons.allSatisfy { $0.amount == Decimal(string: "4.375")! / 2 })
        #expect(principal.count == 1)
        #expect(principal[0].amount == 100)
        #expect(principal[0].date == TreasuryParsing.parseDate("2036-05-15T00:00:00"))
        #expect(schedule.hasUndeterminedCoupons == false)
    }

    @Test("НКД is the elapsed fraction of the running coupon, actual/actual")
    func accruedInterest() {
        let summary = TreasuryParsing.summaries(from: [record()], now: now)[0]
        // 2026-05-15 -> 2026-11-15 is 184 days; 92 elapsed by Aug 15 —
        // exactly half the period, so half of the 2.1875 coupon.
        let expected = Decimal(string: "4.375")! / 2 * 92 / 184
        #expect(summary.accruedInterest == expected)
    }
}
