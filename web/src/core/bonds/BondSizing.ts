import { CalculationError, type Decimal, ONE, ZERO, d, floorLots, over } from '../decimal'

/** How many bonds a budget buys, commission included. */
export interface BondSizeResult {
  readonly quantity: number
  /** Dirty price plus commission, per bond. */
  readonly costPerBond: Decimal
  readonly totalCost: Decimal
  readonly remainingBudget: Decimal
}

export const BondSizing = {
  /**
   * Bond commissions are a percentage of trade value (unlike per-contract futures fees), so
   * [commissionRate] is a fraction: 0.003 = 0.3%.
   */
  calculate(budget: Decimal, dirtyPrice: Decimal, commissionRate: Decimal = ZERO): BondSizeResult {
    if (budget.lte(0)) throw CalculationError.nonPositiveDeposit()
    if (dirtyPrice.lte(0)) throw CalculationError.invalidInput('dirtyPrice must be > 0')
    if (commissionRate.lt(0)) throw CalculationError.invalidInput('commissionRate must be >= 0')

    const costPerBond = dirtyPrice.times(ONE.plus(commissionRate))
    const quantity = floorLots(over(budget, costPerBond))
    const totalCost = d(quantity).times(costPerBond)
    return {
      quantity,
      costPerBond,
      totalCost,
      remainingBudget: budget.minus(totalCost),
    }
  },
}
