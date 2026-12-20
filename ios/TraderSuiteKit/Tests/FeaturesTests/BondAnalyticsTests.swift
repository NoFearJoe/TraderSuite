import Testing
import Foundation
import Core
import ExchangeKit
@testable import Features

// A port of the pure cases of the web's `BondAnalytics.test.ts` and the compare half of
// `BondScreener.test.ts` (iOS 2026-12-20).

private func msk(_ y: Int, _ m: Int, _ d: Int) -> Date {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "Europe/Moscow")!
    return calendar.date(from: DateComponents(year: y, month: m, day: d))!
}

private let now = msk(2026, 12, 6)
private func coupon(_ date: Date, _ amount: Decimal) -> BondCashFlow { BondCashFlow(date: date, amount: amount, kind: .coupon) }
private func principal(_ date: Date, _ amount: Decimal) -> BondCashFlow { BondCashFlow(date: date, amount: amount, kind: .principal) }

private func summary(_ symbol: String, category: BondCategory = .corporate, couponType: BondCouponType? = nil) -> BondSummary {
    var s = BondSummary(symbol: symbol, isin: nil, displayName: symbol, faceValue: 1000, currencyCode: "RUB", couponValue: nil,
                        couponPercent: nil, couponPeriodDays: 182, nextCouponDate: nil, maturityDate: msk(2027, 12, 6),
                        offerDate: nil, buybackPrice: nil, accruedInterest: nil, listingLevel: 1, category: category, lastPricePercent: 100)
    s.couponType = couponType
    return s
}

@Suite("BondAnalytics")
struct BondAnalyticsTests {
    @Test("Accrued reads the schedule's current coupon period")
    func accruedFromSchedule() {
        let flows = [coupon(msk(2026, 9, 6), 50), coupon(msk(2027, 3, 6), 60), principal(msk(2027, 3, 6), 1000)]
        let accrued = accruedInScheduleMoney(published: 10, publishedAt: now, faceValue: 1000, flows: flows, now: now)
        let expected = Decimal(60) * 91 / 181
        #expect(abs(NSDecimalNumber(decimal: accrued - expected).doubleValue) < 0.01)
    }

    @Test("A fresh published НКД converts at the schedule's rate; a stale one is dropped")
    func accruedPublished() {
        let flows = [coupon(msk(2027, 3, 6), 6000), principal(msk(2027, 3, 6), 90000)]
        #expect(accruedInScheduleMoney(published: 10, publishedAt: now, faceValue: 1000, flows: flows, now: now) == 900)
        #expect(accruedInScheduleMoney(published: 10, publishedAt: msk(2026, 11, 1), faceValue: 1000, flows: flows, now: now) == 0)
    }

    @Test("Drops the legal form and the quotes ISS spells out")
    func issuerNames() {
        #expect(shortIssuerName("открытое акционерное общество \"Российские железные дороги\"") == "Российские железные дороги")
        #expect(shortIssuerName("ПАО «Сбербанк»") == "Сбербанк")
        #expect(shortIssuerName("Министерство финансов Российской Федерации") == "Министерство финансов Российской Федерации")
        #expect(shortIssuerName("U.S. Department of the Treasury") == "U.S. Department of the Treasury")
        #expect(shortIssuerName("Аорта") == "Аорта")
    }

    @Test("Compare computes each bond's figures from its schedule at the market price")
    func compare() throws {
        let flows = [coupon(msk(2027, 12, 6), 100), principal(msk(2027, 12, 6), 1000)]
        let fix = compareColumn(summary: summary("FIX"), issuer: BondIssuer(id: "1", name: "Эмитент FIX"), flows: flows,
                                compounding: .annual, now: now)
        let flt = compareColumn(summary: summary("FLT", couponType: .floating), issuer: nil, flows: flows, compounding: .annual, now: now)
        #expect(abs(try #require(fix.metrics?.yield) - 0.1) < 1e-6)
        #expect(abs(try #require(fix.netYield) - 0.087) < 1e-6)
        #expect(try #require(fix.shockUp) < 0)
        #expect(flt.shockUp == 0)
        #expect(fix.issuer?.name == "Эмитент FIX")
        #expect(fix.couponsPerYear == 2)
        #expect(compareColumn(summary: summary("X"), issuer: nil, flows: nil, compounding: .annual, now: now).failed)
    }

    @Test("Previews a purchase: before and after; more of a held bond grows that position")
    func preview() throws {
        let held = candidatePosition(summary: summary("A"), flows: [coupon(msk(2027, 12, 6), 100), principal(msk(2027, 12, 6), 1000)],
                                     issuer: BondIssuer(id: "10", name: "ООО А"), quantity: 10, price: 900, now: now)
        let gov = candidatePosition(summary: summary("B", category: .government),
                                    flows: [coupon(msk(2027, 12, 6), 100), principal(msk(2027, 12, 6), 1000)],
                                    issuer: BondIssuer(id: "1228", name: "Минфин России"), quantity: 5, price: nil, now: now)
        let candidate = candidatePosition(summary: summary("C"), flows: [coupon(msk(2027, 12, 6), 150), principal(msk(2027, 12, 6), 1000)],
                                          issuer: BondIssuer(id: "20", name: "ООО В"), quantity: 20, price: nil, now: now)
        let impact = purchaseImpact(current: [held, gov], candidate: candidate, now: now, compounding: .annual)
        let before = try #require(impact.before)
        #expect(impact.after.positionCount == 3)
        #expect(impact.after.value > before.value)
        #expect(abs(try #require(impact.candidateYield) - 0.15) < 1e-6)
        #expect(impact.issuerOverweight)
        let more = purchaseImpact(current: [held, gov], candidate: held.with(quantity: 5), now: now, compounding: .annual)
        #expect(more.after.positionCount == 2)
    }

    @Test("Bad stored settings fall back to the defaults")
    func settings() throws {
        let json = #"{"account":"NOPE","rate":"0.5","goalText":7}"#
        let value = try JSONDecoder().decode(AnalyticsSettings.self, from: Data(json.utf8))
        #expect(value == AnalyticsSettings())
        var custom = AnalyticsSettings()
        custom.account = .iis3
        custom.goalText = "1 000"
        let round = try JSONDecoder().decode(AnalyticsSettings.self, from: JSONEncoder().encode(custom))
        #expect(round == custom)
    }
}
