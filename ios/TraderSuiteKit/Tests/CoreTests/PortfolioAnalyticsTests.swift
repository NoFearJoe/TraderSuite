import Testing
import Foundation
@testable import Core

// Port of web/src/core/bonds/PortfolioAnalytics.test.ts, case by case.

private typealias F = BondFixtures
private let settlement = F.settlement
private func d(_ s: String) -> Decimal { F.d(s) }
private func close(_ a: Double?, _ e: Double, _ digits: Int) -> Bool { F.close(a, e, digits) }

private func position(
    symbol: String = "B1",
    name: String = "Bond 1",
    quantity: Int = 10,
    flows: [BondCashFlow] = [F.principal(365, 1000)],
    faceValue: Decimal = 1000,
    marketPricePercent: Decimal? = 90,
    accruedInterest: Decimal? = 0,
    purchasePrice: Decimal? = nil,
    purchaseDate: Date = F.days(-30),
    categoryKey: String = "corporate",
    currencyCode: String = "RUB",
    issuerID: String = "I1",
    issuerName: String = "Issuer 1",
    isGovernment: Bool = false,
    isFloating: Bool = false,
    offerDate: Date? = nil,
    buybackPrice: Decimal? = nil
) -> AnalyticsPosition {
    AnalyticsPosition(
        symbol: symbol, name: name, quantity: quantity, flows: flows, faceValue: faceValue,
        marketPricePercent: marketPricePercent, accruedInterest: accruedInterest, purchasePrice: purchasePrice,
        purchaseDate: purchaseDate, categoryKey: categoryKey, currencyCode: currencyCode, issuerID: issuerID,
        issuerName: issuerName, isGovernment: isGovernment, isFloating: isFloating, offerDate: offerDate,
        buybackPrice: buybackPrice
    )
}

private func metricsOf(_ p: AnalyticsPosition) -> PositionMetrics {
    PortfolioAnalytics.metrics(p, now: settlement)
}

@Suite("PortfolioAnalytics.metrics")
struct PortfolioAnalyticsMetricsTests {

    @Test("values a zero-coupon bond at the market and solves its yield and duration")
    func zeroCoupon() {
        let m = metricsOf(position())
        #expect(m.dirtyPrice == 900)
        #expect(m.value == 9000)
        #expect(m.priceSource == .market)
        #expect(close(m.yield, 1000.0 / 900 - 1, 6))
        #expect(close(m.macaulayYears, 1, 6))
        #expect(close(m.modifiedDuration, 1 / (1000.0 / 900), 6))
        #expect(m.cost == nil)
        #expect(m.isAmortizing == false)
    }

    @Test("adds the accrued coupon to the market price")
    func accrued() {
        let m = metricsOf(position(flows: [F.coupon(180, 50), F.principal(365, 1000)], accruedInterest: d("12.5")))
        #expect(m.dirtyPrice == d("912.5"))
        #expect(close(m.currentYield, 50.0 / 900, 9))
    }

    @Test("falls back to the price paid, then to the face, when the market has no price")
    func fallbacks() {
        let paid = metricsOf(position(marketPricePercent: nil, purchasePrice: 950))
        #expect(paid.dirtyPrice == 950)
        #expect(paid.priceSource == .purchase)
        #expect(paid.cost == 9500)
        let face = metricsOf(position(marketPricePercent: nil))
        #expect(face.dirtyPrice == 1000)
        #expect(face.priceSource == .face)
    }

    @Test("prices a currency bond on the schedule money, not the face currency")
    func currencyBond() {
        // MOEX pays a USD bond's flows in rubles: 1000 USD of face is 90 000 ₽ in the schedule.
        let m = metricsOf(position(flows: [F.principal(365, 90_000)], marketPricePercent: 95, accruedInterest: 900))
        #expect(m.dirtyPrice == 86_400) // 95 % of 90 000 + the НКД in rubles
    }

    @Test("values a bond with a put offer to the offer, the buyback in percent of face")
    func putOffer() {
        let m = metricsOf(position(
            flows: [F.coupon(365, 100), F.coupon(730, 100), F.principal(730, 1000)],
            marketPricePercent: 100,
            offerDate: F.days(365),
            buybackPrice: 100
        ))
        #expect(m.toOffer)
        #expect(m.horizonDate == F.days(365))
        #expect(m.horizonFlows.map(\.amount) == [100, 1000])
        #expect(close(m.yield, 0.1, 6))
    }

    @Test("an offer after the last flow changes nothing")
    func lateOffer() {
        let m = metricsOf(position(offerDate: F.days(800), buybackPrice: 100))
        #expect(m.toOffer == false)
    }

    @Test("a perpetual (coupons only, no face back) has no yield, duration or horizon date")
    func perpetual() {
        let m = metricsOf(position(flows: [F.coupon(180, 50), F.coupon(365, 50)]))
        #expect(m.redeems == false)
        #expect(m.yield == nil)
        #expect(m.macaulayYears == nil)
        #expect(m.horizonDate == nil)
        #expect(close(m.currentYield, 100.0 / 900, 9))
        // It drops out of the averages instead of dragging them down.
        let fixed = metricsOf(position(symbol: "F", flows: [F.principal(365, 1000)]))
        let summary = PortfolioAnalytics.summary([m, fixed], now: settlement)
        #expect(close(summary.yield, fixed.yield ?? 0, 9))
        // A default recovers a share of its face.
        #expect(PortfolioAnalytics.issuerDefault([m], issuerKey: "I1", recovery: 0.5).recovered == 5000)
    }

    @Test("flags amortizing and estimated schedules")
    func amortizingEstimated() {
        let m = metricsOf(position(flows: [
            F.coupon(100, 30, isEstimated: true), F.principal(180, 500), F.principal(365, 500),
        ]))
        #expect(m.isAmortizing)
        #expect(m.isEstimated)
    }
}

@Suite("PortfolioAnalytics.summary and breakdowns")
struct PortfolioAnalyticsSummaryTests {
    let a = metricsOf(position(symbol: "A", name: "A", marketPricePercent: 90)) // 9000
    let b = metricsOf(position(
        symbol: "B", name: "B", quantity: 1, flows: [F.coupon(365, 100), F.principal(365, 1000)],
        marketPricePercent: 100, purchasePrice: 980, categoryKey: "government",
        issuerID: "I2", issuerName: "Issuer 2", isGovernment: true, isFloating: true
    )) // 1000

    @Test("weights the averages by value")
    func weights() {
        let s = PortfolioAnalytics.summary([a, b], now: settlement)
        #expect(s.value == 10_000)
        #expect(s.cost == 980)
        #expect(s.unrealizedGain == 20) // only B has a price paid: 1000 − 980
        #expect(close(s.yield, 0.9 * (1000.0 / 900 - 1) + 0.1 * 0.1, 6))
        #expect(close(s.floatingShare, 0.1, 9))
        #expect(close(s.yearsToRedemption, 1, 6))
        #expect(s.isEstimated == false)
    }

    @Test("groups the value by a key, largest first")
    func breakdown() {
        let slices = PortfolioAnalytics.breakdown([b, a], key: { $0.position.categoryKey })
        #expect(slices.map(\.key) == ["corporate", "government"])
        #expect(slices.map(\.share) == [0.9, 0.1])
    }

    @Test("measures issuer concentration and flags non-government issuers over the threshold")
    func concentration() {
        let c = PortfolioAnalytics.concentration([a, b], warnAbove: 0.15)
        #expect(close(c.topShare, 0.9, 9))
        #expect(close(c.herfindahl, 0.82, 9))
        #expect(close(c.effectiveIssuers, 1 / 0.82, 9))
        #expect(c.overweight == ["I1"])
        #expect(c.issuers.first { $0.key == "I2" }?.isGovernment == true)
    }

    @Test("a bond with an unknown issuer is its own debtor")
    func unknownIssuer() {
        let unknown = metricsOf(position(symbol: "X", issuerID: "", issuerName: ""))
        #expect(PortfolioAnalytics.issuerKey(of: unknown.position) == "symbol:X")
        let c = PortfolioAnalytics.concentration([unknown, a])
        #expect(c.issuers.map(\.label).sorted() == ["Bond 1", "Issuer 1"])
    }

    @Test("sums principal coming back per year, to the offer")
    func redemptions() {
        let offer = metricsOf(position(
            symbol: "O", name: "O", quantity: 2, flows: [F.principal(200, 400), F.principal(1200, 600)],
            offerDate: F.days(400), buybackPrice: 100
        ))
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = F.moscow
        func year(_ day: Int) -> Int { calendar.component(.year, from: F.days(day)) }
        let rows = PortfolioAnalytics.redemptionsByYear([a, offer], timeZone: F.moscow)
        let byYear = Dictionary(uniqueKeysWithValues: rows.map { ($0.year, $0.amount) })
        // A: 10 × 1000 at day 365; O: 2 × 400 at day 200 and its remaining 600 at the offer (day 400).
        var expected: [Int: Decimal] = [:]
        for (day, amount) in [(365, Decimal(10_000)), (200, 800), (400, 1200)] {
            expected[year(day), default: 0] += amount
        }
        #expect(byYear == expected)
        #expect(rows.map(\.year) == rows.map(\.year).sorted())
    }
}

@Suite("PortfolioAnalytics risk map and scenarios")
struct PortfolioAnalyticsScenarioTests {
    let curve = [CurvePoint(years: 1, yieldPercent: 10), CurvePoint(years: 3, yieldPercent: 14)]

    @Test("interpolates the curve linearly and holds it flat beyond the ends")
    func curveYield() {
        #expect(close(PortfolioAnalytics.curveYield(curve, years: 2), 12, 9))
        #expect(PortfolioAnalytics.curveYield(curve, years: 0.25) == 10)
        #expect(PortfolioAnalytics.curveYield(curve, years: 30) == 14)
        #expect(PortfolioAnalytics.curveYield([], years: 1) == nil)
    }

    @Test("places each bond by duration and yield, with its spread over the curve")
    func riskMap() throws {
        let m = metricsOf(position())
        let point = try #require(PortfolioAnalytics.riskMap([m], curve: curve).first)
        #expect(close(point.years, 1, 6))
        #expect(close(point.yieldPercent, 11.111, 3))
        #expect(point.spreadBp == 111)
        #expect(point.share == 1)
        #expect(PortfolioAnalytics.riskMap([m], curve: curve, onCurve: { _ in false }).first?.spreadBp == nil)
    }

    @Test("reprices fixed-coupon bonds exactly when rates move; floaters stay put")
    func rateShock() {
        let fixed = metricsOf(position())
        let floater = metricsOf(position(symbol: "F", isFloating: true))
        let rows = PortfolioAnalytics.rateShock([fixed, floater], shiftsBp: [-100, 100], now: settlement)
        let (down, up) = (rows[0], rows[1])
        let y = 1000.0 / 900 - 1
        #expect(close(ModelBoundary.double(up.change), (1000 / (1 + y + 0.01) - 900) * 10, 4))
        #expect(close(ModelBoundary.double(down.change), (1000 / (1 + y - 0.01) - 900) * 10, 4))
        #expect(up.change < 0)
        #expect(up.byPosition.map(\.symbol) == ["B1"])
        #expect(close(up.changeShare, ModelBoundary.double(up.change) / 18_000, 9))
    }

    @Test("an issuer default loses its value minus the recovery")
    func issuerDefault() {
        let a = metricsOf(position(symbol: "A")) // 9000, 10 000 of face to come
        let b = metricsOf(position(symbol: "B", quantity: 1, marketPricePercent: 100, issuerID: "I2")) // 1000
        let none = PortfolioAnalytics.issuerDefault([a, b], issuerKey: "I1", recovery: 0)
        #expect(none.loss == 9000)
        #expect(close(none.lossShare, 0.9, 9))
        #expect(none.paymentsBefore == 11_000)
        #expect(none.paymentsAfter == 1000)
        let some = PortfolioAnalytics.issuerDefault([a, b], issuerKey: "I1", recovery: 0.3)
        #expect(some.recovered == 3000)
        #expect(some.loss == 6000)
        #expect(some.paymentsAfter == 4000)
        // A recovery above the price is no gain.
        #expect(PortfolioAnalytics.issuerDefault([a, b], issuerKey: "I1", recovery: 1).loss == 0)
    }
}
