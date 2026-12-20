import Testing
import Foundation
@testable import Core

// Port of web/src/core/bonds/PortfolioTax.test.ts, case by case.

private typealias F = BondFixtures
private func d(_ s: String) -> Decimal { F.d(s) }

private func position(
    flows: [BondCashFlow] = [F.coupon(365, 100), F.principal(365, 1000)],
    purchasePrice: Decimal? = 900,
    purchaseDate: Date = F.days(-30)
) -> AnalyticsPosition {
    AnalyticsPosition(
        symbol: "B1", name: "B1", quantity: 10, flows: flows,
        faceValue: 1000, marketPricePercent: 95, accruedInterest: 0,
        purchasePrice: purchasePrice, purchaseDate: purchaseDate,
        categoryKey: "corporate", currencyCode: "RUB", issuerID: "I1", issuerName: "I1",
        isGovernment: false, isFloating: false, offerDate: nil, buybackPrice: nil
    )
}

private func tax(_ positions: [AnalyticsPosition], _ account: TaxAccount = .brokerage, rate: String = "0.13") -> PortfolioTaxResult {
    PortfolioTax.calculate(
        metrics: positions.map { PortfolioAnalytics.metrics($0, now: F.settlement) },
        settings: TaxSettings(account: account, rate: d(rate)),
        now: F.settlement
    )
}

/// An ISO-8601 instant ("2013-06-01T00:00:00Z").
private func instant(_ iso: String) -> Date { ISO8601DateFormatter().date(from: iso)! }

@Suite("PortfolioTax")
struct PortfolioTaxTests {

    @Test("taxes coupons and the gain at redemption on a brokerage account")
    func brokerage() {
        let t = tax([position()])
        #expect(t.coupons == 1000) // 10 × 100
        #expect(t.priceResult == 1000) // 10 × (1000 − 900)
        #expect(t.couponTax == 130)
        #expect(t.priceTax == 130)
        #expect(t.totalTax == 260)
        #expect(t.netIncome == 1740)
        // After tax at today's 950: (100 × 0.87 + 1000 − 13) / 950 − 1
        #expect(F.close(t.netYield, (87.0 + 1000 - 13) / 950 - 1, 6))
    }

    @Test("a perpetual taxes its coupons only: no face back, so no loss of the cost")
    func perpetual() {
        let result = tax([position(flows: [F.coupon(180, 50), F.coupon(365, 50)])])
        #expect(result.priceResult == 0)
        #expect(result.totalTax == 130) // 13 % of 1000 in coupons
        #expect(result.positions[0].netYield == nil)
    }

    @Test("the 15 % rate")
    func rate15() {
        #expect(tax([position()], .brokerage, rate: "0.15").totalTax == 300)
    }

    @Test("a loss at redemption lowers the tax on coupons, never below zero")
    func loss() {
        let t = tax([position(purchasePrice: 1050)])
        #expect(t.priceResult == -500)
        #expect(t.totalTax == 65) // (1000 − 500) × 13 %
        #expect(t.priceTax == -65)
        let deep = tax([position(purchasePrice: 1200)])
        #expect(deep.totalTax == 0)
    }

    @Test("IIS-B and IIS-3 are exempt; IIS-A is taxed and has no ЛДВ")
    func iis() {
        #expect(tax([position()], .iisB).totalTax == 0)
        #expect(tax([position()], .iis3).totalTax == 0)
        let old = position(purchaseDate: F.days(-4 * 365))
        #expect(tax([old], .iisA).totalTax == 260)
        #expect(tax([old], .iisA).positions[0].ldvApplies == false)
    }

    @Test("ЛДВ frees the gain once three years are held by redemption")
    func ldv() {
        let held = position(purchaseDate: F.days(-3 * 365)) // three years reached before day 365
        let t = tax([held])
        #expect(t.positions[0].ldvApplies)
        #expect(t.ldvExemptGain == 1000)
        #expect(t.ldvSaving == 130)
        #expect(t.totalTax == 130) // coupons only
        // Not yet: redemption comes before the three years.
        #expect(tax([position(purchaseDate: F.days(-365))]).positions[0].ldvApplies == false)
        // Bought before 2014: no ЛДВ.
        let ancient = position(flows: [F.principal(365, 1000)], purchaseDate: instant("2013-06-01T00:00:00Z"))
        #expect(tax([ancient]).positions[0].ldvApplies == false)
    }

    @Test("ЛДВ never hides a loss: it still offsets coupons")
    func ldvLoss() {
        let t = tax([position(purchasePrice: 1050, purchaseDate: F.days(-4 * 365))])
        #expect(t.totalTax == 65)
    }

    @Test("without a price paid, the cost is today’s price")
    func assumedCost() {
        let t = tax([position(purchasePrice: nil)])
        #expect(t.positions[0].costIsAssumed)
        #expect(t.priceResult == 500) // 10 × (1000 − 950)
    }

    @Test("the three-year date is a calendar date in Moscow")
    func ldvDateInMoscow() {
        let bought = instant("2024-02-29T09:00:00Z")
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = F.moscow
        let parts = calendar.dateComponents([.year, .month, .day], from: PortfolioTax.ldvDate(bought))
        #expect([parts.year, parts.month, parts.day] == [2027, 2, 28])
    }
}
