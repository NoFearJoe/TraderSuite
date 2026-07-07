import Testing
import Foundation
@testable import Core

/// Shorthand for exact Decimal literals (avoids Double imprecision in tests).
private func d(_ s: String) -> Decimal { Decimal(string: s)! }

private func approx(_ value: Decimal, _ expected: Decimal, tolerance: Decimal) -> Bool {
    abs(value - expected) <= tolerance
}

/// Fixed settlement instant; offsets in whole days keep ACT/365 fractions exact
/// (365 days = exactly 1.0 years).
private let settlement = Date(timeIntervalSince1970: 1_750_000_000)
private func days(_ n: Int) -> Date { settlement.addingTimeInterval(TimeInterval(n) * 86_400) }

@Suite("Bond math")
struct BondMathTests {

    // MARK: - Accrued / prices / current yield

    @Test("Accrued coupon (НКД) is the elapsed fraction of the coupon")
    func accrued() throws {
        let accrued = try BondMath.accruedInterest(
            couponValue: d("35.4"), couponPeriodDays: 182, daysSinceCouponStart: 91
        )
        #expect(accrued == d("17.7"))
    }

    @Test("Accrued coupon rejects a day count outside the period")
    func accruedValidates() {
        #expect(throws: CalculationError.self) {
            _ = try BondMath.accruedInterest(couponValue: 30, couponPeriodDays: 182, daysSinceCouponStart: 200)
        }
        #expect(throws: CalculationError.self) {
            _ = try BondMath.accruedInterest(couponValue: 30, couponPeriodDays: 0, daysSinceCouponStart: 0)
        }
    }

    @Test("Dirty price = percent of face + accrued")
    func dirty() {
        let dirty = BondMath.dirtyPrice(
            cleanPricePercent: d("98.5"), faceValue: 1000, accruedInterest: d("17.7")
        )
        #expect(dirty == d("1002.7"))
    }

    @Test("Current yield")
    func currentYield() throws {
        let yield = try BondMath.currentYield(annualCoupon: d("70.8"), cleanPrice: 985)
        #expect(approx(yield, d("0.0718781"), tolerance: d("0.0000001")))
    }

    // MARK: - YTM

    @Test("Zero-coupon YTM over exactly one year")
    func zeroCouponYTM() throws {
        let flows = [BondCashFlow(date: days(365), amount: 1000, kind: .principal)]
        let ytm = try BondMath.yieldToMaturity(dirtyPrice: 950, flows: flows, settlement: settlement)
        // 1000 / 950 - 1 = 5.2631...%
        #expect(approx(ytm, d("0.0526316"), tolerance: d("0.000001")))
    }

    @Test("Coupon bond priced at par yields its coupon rate")
    func parBondYTM() throws {
        // 80 in a year, 1080 in two: at y = 8% the PV is exactly 1000.
        let flows = [
            BondCashFlow(date: days(365), amount: 80, kind: .coupon),
            BondCashFlow(date: days(730), amount: 1000, kind: .principal),
            BondCashFlow(date: days(730), amount: 80, kind: .coupon),
        ]
        let ytm = try BondMath.yieldToMaturity(dirtyPrice: 1000, flows: flows, settlement: settlement)
        #expect(approx(ytm, d("0.08"), tolerance: d("0.000001")))
    }

    @Test("price() is the inverse of yieldToMaturity()")
    func priceRoundTrip() throws {
        let flows = [
            BondCashFlow(date: days(365), amount: 80, kind: .coupon),
            BondCashFlow(date: days(730), amount: 1080, kind: .coupon),
        ]
        let price = try BondMath.price(yield: d("0.08"), flows: flows, settlement: settlement)
        #expect(approx(price, 1000, tolerance: d("0.001")))
    }

    @Test("Past flows are ignored")
    func pastFlowsIgnored() throws {
        let flows = [
            BondCashFlow(date: days(-10), amount: 500, kind: .coupon),
            BondCashFlow(date: days(365), amount: 1000, kind: .principal),
        ]
        let ytm = try BondMath.yieldToMaturity(dirtyPrice: 950, flows: flows, settlement: settlement)
        #expect(approx(ytm, d("0.0526316"), tolerance: d("0.000001")))
    }

    @Test("Unreachable price throws noSolution")
    func unreachablePrice() {
        let flows = [BondCashFlow(date: days(365), amount: 1000, kind: .principal)]
        #expect(throws: CalculationError.self) {
            _ = try BondMath.yieldToMaturity(dirtyPrice: 1_000_000, flows: flows, settlement: settlement)
        }
    }

    @Test("Empty schedule throws")
    func emptySchedule() {
        #expect(throws: CalculationError.self) {
            _ = try BondMath.yieldToMaturity(dirtyPrice: 950, flows: [], settlement: settlement)
        }
    }

    // MARK: - Simple yield / offer

    @Test("Simple yield spreads the total payout over the holding years")
    func simpleYield() throws {
        let flows = [
            BondCashFlow(date: days(365), amount: 50, kind: .coupon),
            BondCashFlow(date: days(365), amount: 1000, kind: .principal),
        ]
        let yield = try BondMath.simpleYield(dirtyPrice: 950, flows: flows, settlement: settlement)
        // (1050 - 950) / 950 / 1 year.
        #expect(approx(yield, d("0.1052632"), tolerance: d("0.000001")))
    }

    @Test("flowsToOffer keeps coupons up to the offer and swaps the principal")
    func flowsToOffer() throws {
        let flows = [
            BondCashFlow(date: days(182), amount: 40, kind: .coupon),
            BondCashFlow(date: days(365), amount: 40, kind: .coupon),
            BondCashFlow(date: days(547), amount: 40, kind: .coupon),
            BondCashFlow(date: days(547), amount: 1000, kind: .principal),
        ]
        let toOffer = BondMath.flowsToOffer(flows, offerDate: days(365), offerPrice: 990)
        #expect(toOffer.count == 3)
        #expect(toOffer.last == BondCashFlow(date: days(365), amount: 990, kind: .principal))
        // And the truncated schedule is a valid YTM input (yield to offer).
        let yieldToOffer = try BondMath.yieldToMaturity(dirtyPrice: 1000, flows: toOffer, settlement: settlement)
        #expect(yieldToOffer > 0)
    }

    // MARK: - Duration / convexity

    @Test("Macaulay and modified duration of a two-flow bond")
    func duration() throws {
        let flows = [
            BondCashFlow(date: days(365), amount: 80, kind: .coupon),
            BondCashFlow(date: days(730), amount: 1080, kind: .coupon),
        ]
        let macaulay = try BondMath.macaulayDuration(yield: d("0.08"), flows: flows, settlement: settlement)
        // (1 * 74.074 + 2 * 925.926) / 1000 = 1.925926.
        #expect(approx(macaulay, d("1.925926"), tolerance: d("0.0001")))
        let modified = BondMath.modifiedDuration(macaulayDuration: macaulay, yield: d("0.08"))
        #expect(approx(modified, d("1.783264"), tolerance: d("0.0001")))
    }

    @Test("Zero-coupon duration equals its maturity")
    func zeroCouponDuration() throws {
        let flows = [BondCashFlow(date: days(730), amount: 1000, kind: .principal)]
        let macaulay = try BondMath.macaulayDuration(yield: d("0.1"), flows: flows, settlement: settlement)
        #expect(approx(macaulay, 2, tolerance: d("0.0000001")))
    }

    @Test("Zero-coupon convexity at zero yield is t(t+1)")
    func convexity() throws {
        let flows = [BondCashFlow(date: days(730), amount: 1000, kind: .principal)]
        let convexity = try BondMath.convexity(yield: 0, flows: flows, settlement: settlement)
        #expect(approx(convexity, 6, tolerance: d("0.000000001")))
    }

    @Test("Price change estimate: duration pulls down, convexity cushions")
    func priceChange() {
        let change = BondMath.priceChangeEstimate(
            price: 1000, modifiedDuration: 5, convexity: 30, yieldChange: d("0.01")
        )
        // 1000 * (-5 * 0.01 + 30 * 0.0001 / 2) = -48.5.
        #expect(change == d("-48.5"))
    }

    // MARK: Semiannual (US Treasury) convention

    /// A 2-year 4% semiannual bond at par: coupons of 2 every half year plus
    /// the principal. Half-year offsets are exactly 182.5 days so ACT/365
    /// fractions come out at 0.5/1.0/1.5/2.0.
    private var semiannualParFlows: [BondCashFlow] {
        let half: TimeInterval = 182.5 * 86_400
        var flows = (1...4).map { period in
            BondCashFlow(
                date: settlement.addingTimeInterval(Double(period) * half),
                amount: 2,
                kind: .coupon
            )
        }
        flows.append(BondCashFlow(
            date: settlement.addingTimeInterval(4 * half), amount: 100, kind: .principal
        ))
        return flows
    }

    @Test("A par bond yields exactly its coupon rate in the semiannual convention")
    func semiannualParYield() throws {
        let ytm = try BondMath.yieldToMaturity(
            dirtyPrice: 100,
            flows: semiannualParFlows,
            settlement: settlement,
            compounding: .semiannual
        )
        #expect(approx(ytm, d("0.04"), tolerance: d("0.000001")))

        // The same bond in the effective-annual convention: (1.02)² − 1.
        let annual = try BondMath.yieldToMaturity(
            dirtyPrice: 100,
            flows: semiannualParFlows,
            settlement: settlement
        )
        #expect(approx(annual, d("0.0404"), tolerance: d("0.000001")))
    }

    @Test("Semiannual price round-trips the semiannual yield")
    func semiannualPriceRoundTrip() throws {
        let price = try BondMath.price(
            yield: d("0.04"),
            flows: semiannualParFlows,
            settlement: settlement,
            compounding: .semiannual
        )
        #expect(approx(price, 100, tolerance: d("0.000001")))
    }

    @Test("Modified duration divides by (1 + y/m) for the convention")
    func semiannualModifiedDuration() {
        let annual = BondMath.modifiedDuration(macaulayDuration: 2, yield: d("0.04"))
        let semiannual = BondMath.modifiedDuration(
            macaulayDuration: 2, yield: d("0.04"), compounding: .semiannual
        )
        #expect(approx(annual, 2 / d("1.04"), tolerance: d("0.000000001")))
        #expect(approx(semiannual, 2 / d("1.02"), tolerance: d("0.000000001")))
        #expect(semiannual < 2 && semiannual > annual)
    }
}
