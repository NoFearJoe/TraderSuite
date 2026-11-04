import Foundation

/// How many bonds a budget buys, commission included.
public struct BondSizeResult: Sendable, Hashable {
    public let quantity: Int
    /// Dirty price plus commission, per bond.
    public let costPerBond: Decimal
    public let totalCost: Decimal
    public let remainingBudget: Decimal
}

public enum BondSizing {

    /// Bond commissions are a percentage of trade value (unlike per-contract
    /// futures fees), so `commissionRate` is a fraction: 0.003 = 0.3%.
    public static func calculate(
        budget: Decimal,
        dirtyPrice: Decimal,
        commissionRate: Decimal = 0
    ) throws -> BondSizeResult {
        guard budget > 0 else { throw CalculationError.nonPositiveDeposit }
        guard dirtyPrice > 0 else { throw CalculationError.invalidInput("dirtyPrice must be > 0") }
        guard commissionRate >= 0 else { throw CalculationError.invalidInput("commissionRate must be >= 0") }

        let costPerBond = dirtyPrice * (1 + commissionRate)
        let quantity = DecimalMath.floorLots(budget / costPerBond)
        let totalCost = Decimal(quantity) * costPerBond
        return BondSizeResult(
            quantity: quantity,
            costPerBond: costPerBond,
            totalCost: totalCost,
            remainingBudget: budget - totalCost
        )
    }
}
