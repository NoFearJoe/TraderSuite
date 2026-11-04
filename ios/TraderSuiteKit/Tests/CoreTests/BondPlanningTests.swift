import Testing
import Foundation
@testable import Core

private func d(_ s: String) -> Decimal { Decimal(string: s)! }

private func approx(_ value: Decimal, _ expected: Decimal, tolerance: Decimal) -> Bool {
    abs(value - expected) <= tolerance
}

private let settlement = Date(timeIntervalSince1970: 1_750_000_000)
private func days(_ n: Int) -> Date { settlement.addingTimeInterval(TimeInterval(n) * 86_400) }

@Suite("Bond planning: tax, sizing, ladder, reinvestment")
struct BondPlanningTests {

    // MARK: - Tax & deposit comparison

    @Test("Net holding result taxes coupons and the principal gain")
    func taxedHolding() throws {
        let flows = [
            BondCashFlow(date: days(365), amount: 50, kind: .coupon),
            BondCashFlow(date: days(365), amount: 1000, kind: .principal),
        ]
        let result = try BondTax.holdingResult(
            purchaseDirtyPrice: 950, flows: flows, settlement: settlement, taxRate: d("0.13")
        )
        // Gross = 1050 - 950 = 100; taxable = 50 coupon + 50 gain; tax = 13.
        #expect(result.grossIncome == 100)
        #expect(result.tax == 13)
        #expect(result.netIncome == 87)
        #expect(approx(result.netAnnualYield, d("0.0915789"), tolerance: d("0.000001")))
    }

    @Test("A negative principal gain is not taxed")
    func lossNotTaxed() throws {
        let flows = [
            BondCashFlow(date: days(365), amount: 50, kind: .coupon),
            BondCashFlow(date: days(365), amount: 1000, kind: .principal),
        ]
        let result = try BondTax.holdingResult(
            purchaseDirtyPrice: 1050, flows: flows, settlement: settlement, taxRate: d("0.13")
        )
        // Only the coupon is taxed: 50 * 13% = 6.5.
        #expect(result.tax == d("6.5"))
        #expect(result.netIncome == d("-6.5"))
    }

    @Test("Purchase commission increases the cost basis")
    func commissionInCost() throws {
        let flows = [BondCashFlow(date: days(365), amount: 1000, kind: .principal)]
        let result = try BondTax.holdingResult(
            purchaseDirtyPrice: 950, purchaseCommission: 50,
            flows: flows, settlement: settlement, taxRate: d("0.13")
        )
        #expect(result.grossIncome == 0)
        #expect(result.tax == 0)
    }

    @Test("Advantage over a deposit is a plain spread")
    func depositComparison() {
        let spread = BondTax.advantageOverDeposit(
            netAnnualYield: d("0.0915789"), depositAnnualRate: d("0.08")
        )
        #expect(approx(spread, d("0.0115789"), tolerance: d("0.0000001")))
    }

    // MARK: - Sizing

    @Test("Budget sizing floors by dirty price plus percent commission")
    func sizing() throws {
        let result = try BondSizing.calculate(
            budget: 100_000, dirtyPrice: d("1017.7"), commissionRate: d("0.003")
        )
        // Cost per bond = 1017.7 * 1.003 = 1020.7531 -> 97 bonds.
        #expect(result.costPerBond == d("1020.7531"))
        #expect(result.quantity == 97)
        #expect(result.totalCost == d("99013.0507"))
        #expect(result.remainingBudget == d("986.9493"))
    }

    @Test("Sizing validates inputs")
    func sizingValidates() {
        #expect(throws: CalculationError.nonPositiveDeposit) {
            _ = try BondSizing.calculate(budget: 0, dirtyPrice: 1000)
        }
        #expect(throws: CalculationError.self) {
            _ = try BondSizing.calculate(budget: 1000, dirtyPrice: 0)
        }
    }

    // MARK: - Ladder

    @Test("Ladder calendar merges holdings by payment date")
    func ladderCalendar() {
        let bondA = BondHolding(name: "A", quantity: 10, flows: [
            BondCashFlow(date: days(30), amount: 30, kind: .coupon),
            BondCashFlow(date: days(400), amount: 1000, kind: .principal),
        ])
        let bondB = BondHolding(name: "B", quantity: 5, flows: [
            BondCashFlow(date: days(30), amount: 40, kind: .coupon),
        ])
        let calendar = BondLadder.calendar(holdings: [bondA, bondB], from: settlement)
        #expect(calendar.count == 2)
        #expect(calendar[0].date == days(30))
        #expect(calendar[0].amount == 500)          // 10*30 + 5*40
        #expect(calendar[0].sources == ["A", "B"])
        #expect(calendar[1].amount == 10_000)
        #expect(calendar[1].sources == ["A"])
    }

    @Test("Weekend payouts shift to the next business day and merge there")
    func weekendShift() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Europe/Moscow")!
        func mskDay(_ y: Int, _ m: Int, _ d: Int) -> Date {
            calendar.date(from: DateComponents(year: y, month: m, day: d))!
        }
        // 2026-07-05 is a Sunday, 2026-07-06 the following Monday.
        let sundayBond = BondHolding(name: "Воскресная", quantity: 10, flows: [
            BondCashFlow(date: mskDay(2026, 7, 5), amount: 10, kind: .coupon),
        ])
        let mondayBond = BondHolding(name: "Понедельничная", quantity: 1, flows: [
            BondCashFlow(date: mskDay(2026, 7, 6), amount: 50, kind: .coupon),
        ])

        // "Now" is Sunday midday: the Sunday-dated coupon actually pays on
        // Monday, so it must stay in the calendar, merged with Monday's.
        let now = mskDay(2026, 7, 5).addingTimeInterval(12 * 3600)
        let payments = BondLadder.calendar(
            holdings: [sundayBond, mondayBond],
            from: now,
            shiftingToBusinessDays: calendar
        )
        #expect(payments.count == 1)
        #expect(payments[0].date == mskDay(2026, 7, 6))
        #expect(payments[0].amount == 150)
        #expect(payments[0].sources == ["Воскресная", "Понедельничная"])

        // Without the shift the Sunday coupon would be silently dropped.
        let unshifted = BondLadder.calendar(holdings: [sundayBond, mondayBond], from: now)
        #expect(unshifted.count == 1)
        #expect(unshifted[0].amount == 50)
    }

    @Test("Payments split coupon and principal money, and carry the estimate flag")
    func paymentComposition() {
        let amortizing = BondHolding(name: "Амортизируемая", quantity: 100, flows: [
            BondCashFlow(date: days(370), amount: d("13.71"), kind: .coupon, isEstimated: true),
            BondCashFlow(date: days(370), amount: 100, kind: .principal),
        ])
        let payments = BondLadder.calendar(holdings: [amortizing], from: settlement)
        #expect(payments.count == 1)
        #expect(payments[0].couponAmount == 1371)
        #expect(payments[0].principalAmount == 10_000)
        #expect(payments[0].amount == 11_371)
        #expect(payments[0].isEstimated)
    }

    @Test("Ladder calendar drops payments on or before the start date")
    func ladderDropsPast() {
        let bond = BondHolding(name: "A", quantity: 1, flows: [
            BondCashFlow(date: settlement, amount: 30, kind: .coupon),
            BondCashFlow(date: days(-5), amount: 30, kind: .coupon),
        ])
        #expect(BondLadder.calendar(holdings: [bond], from: settlement).isEmpty)
    }

    @Test("Even allocation splits the budget per rung")
    func evenAllocation() throws {
        let quantities = try BondLadder.evenAllocation(
            budget: 300_000, unitCosts: [1000, 1500, 2000]
        )
        // Each rung gets 100,000.
        #expect(quantities == [100, 66, 50])
    }

    @Test("Even allocation validates costs")
    func allocationValidates() {
        #expect(throws: CalculationError.self) {
            _ = try BondLadder.evenAllocation(budget: 1000, unitCosts: [])
        }
        #expect(throws: CalculationError.self) {
            _ = try BondLadder.evenAllocation(budget: 1000, unitCosts: [100, 0])
        }
    }

    // MARK: - Reinvestment into the same bond

    @Test("Coupons buy more bonds; later payouts scale with the grown position")
    func reinvestmentSimulation() throws {
        // 10 bonds at 1000: the 100-per-bond coupon at 6 months buys 1 more
        // bond; at maturity 11 bonds pay coupon + principal.
        let flows = [
            BondCashFlow(date: days(182), amount: 100, kind: .coupon),
            BondCashFlow(date: days(365), amount: 100, kind: .coupon),
            BondCashFlow(date: days(365), amount: 1000, kind: .principal),
        ]
        let result = try BondReinvestment.simulate(
            quantity: 10, dirtyPrice: 1000, flows: flows, settlement: settlement
        )
        #expect(result.initialInvestment == 10_000)
        #expect(result.finalQuantity == 11)
        #expect(result.purchasedQuantity == 1)
        #expect(result.finalCapital == 12_100)          // 11 × (100 + 1000)
        #expect(result.finalCapitalWithoutReinvestment == 12_000)
        // 10,000 -> 12,100 over exactly one year.
        #expect(approx(result.effectiveAnnualYield, d("0.21"), tolerance: d("0.000001")))
    }

    @Test("A coupon smaller than the price just piles up as cash")
    func reinvestmentTooSmallToBuy() throws {
        let flows = [
            BondCashFlow(date: days(182), amount: 50, kind: .coupon),
            BondCashFlow(date: days(365), amount: 50, kind: .coupon),
            BondCashFlow(date: days(365), amount: 1000, kind: .principal),
        ]
        let result = try BondReinvestment.simulate(
            quantity: 1, dirtyPrice: 950, flows: flows, settlement: settlement
        )
        #expect(result.finalQuantity == 1)
        #expect(result.finalCapital == 1100)
        #expect(result.finalCapital == result.finalCapitalWithoutReinvestment)
    }

    @Test("Reinvestment simulation validates its inputs")
    func reinvestmentValidates() {
        let flows = [BondCashFlow(date: days(365), amount: 1000, kind: .principal)]
        #expect(throws: CalculationError.self) {
            _ = try BondReinvestment.simulate(quantity: 0, dirtyPrice: 1000, flows: flows, settlement: settlement)
        }
        #expect(throws: CalculationError.self) {
            _ = try BondReinvestment.simulate(quantity: 1, dirtyPrice: 0, flows: flows, settlement: settlement)
        }
        #expect(throws: CalculationError.self) {
            _ = try BondReinvestment.simulate(quantity: 1, dirtyPrice: 1000, flows: [], settlement: settlement)
        }
    }

    // MARK: - Compound interest

    @Test("Compound future value is exact Decimal")
    func compounding() throws {
        let value = try Reinvestment.futureValue(
            principal: 100_000, ratePerPeriod: d("0.1"), periods: 5
        )
        #expect(value == 161_051)
    }

    @Test("Annual-rate convenience compounds per period")
    func annualConvenience() throws {
        let value = try Reinvestment.futureValue(
            principal: 100_000, annualRate: d("0.16"), compoundingsPerYear: 2, years: 1
        )
        // (1 + 0.08)^2 = 1.1664.
        #expect(value == 116_640)
    }

    @Test("Zero periods returns the principal unchanged")
    func zeroPeriods() throws {
        let value = try Reinvestment.futureValue(principal: 500, ratePerPeriod: d("0.1"), periods: 0)
        #expect(value == 500)
    }
}
