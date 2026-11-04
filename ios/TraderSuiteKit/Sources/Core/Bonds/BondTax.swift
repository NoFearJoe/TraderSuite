import Foundation

/// Net result of buying a bond schedule at a dirty price and holding it to the
/// last flow, after tax and purchase commission.
public struct BondHoldingResult: Sendable, Hashable {
    /// Everything the schedule pays minus what was paid for it, before tax.
    public let grossIncome: Decimal
    public let tax: Decimal
    public let netIncome: Decimal
    /// Simple annual rate: netIncome / cost / years to the last flow.
    public let netAnnualYield: Decimal
}

/// After-tax holding math and the "bond vs bank deposit" comparison.
///
/// Tax model (simplified, matches the common RU retail case): coupons are taxed
/// in full at `taxRate`; the principal gain — max(0, principal received − cost) —
/// is taxed at the same rate at redemption. Reliefs like ЛДВ are out of scope.
public enum BondTax {

    public static func holdingResult(
        purchaseDirtyPrice: Decimal,
        purchaseCommission: Decimal = 0,
        flows: [BondCashFlow],
        settlement: Date,
        taxRate: Decimal
    ) throws -> BondHoldingResult {
        guard purchaseDirtyPrice > 0 else {
            throw CalculationError.invalidInput("purchaseDirtyPrice must be > 0")
        }
        guard taxRate >= 0, taxRate < 1 else {
            throw CalculationError.invalidInput("taxRate must be within [0, 1)")
        }
        let future = BondMath.futureFlows(flows, settlement: settlement)
        guard let last = future.last else {
            throw CalculationError.invalidInput("no cash flows after settlement")
        }

        let cost = purchaseDirtyPrice + purchaseCommission
        let coupons = future.filter { $0.kind == .coupon }.reduce(Decimal(0)) { $0 + $1.amount }
        let principal = future.filter { $0.kind == .principal }.reduce(Decimal(0)) { $0 + $1.amount }

        let grossIncome = coupons + principal - cost
        let principalGain = max(0, principal - cost)
        let tax = (coupons + principalGain) * taxRate
        let netIncome = grossIncome - tax

        let years = BondMath.yearFraction(from: settlement, to: last.date)
        guard years > 0 else { throw CalculationError.invalidInput("last flow is not in the future") }

        return BondHoldingResult(
            grossIncome: grossIncome,
            tax: tax,
            netIncome: netIncome,
            netAnnualYield: netIncome / cost / Decimal(years)
        )
    }

    /// Positive when the bond beats the deposit. Compare net vs net: bank
    /// deposit interest may itself be taxed — pass the deposit's net rate.
    public static func advantageOverDeposit(
        netAnnualYield: Decimal,
        depositAnnualRate: Decimal
    ) -> Decimal {
        netAnnualYield - depositAnnualRate
    }
}
