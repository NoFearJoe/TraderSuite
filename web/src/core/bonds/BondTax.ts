import type { Temporal } from 'temporal-polyfill'
import { CalculationError, Decimal, ZERO, over, toModelDecimal } from '../decimal'
import type { BondCashFlow } from './BondCashFlow'
import { BondMath } from './BondMath'

/** Net result of buying a bond schedule at a dirty price and holding it to the last flow. */
export interface BondHoldingResult {
  /** Everything the schedule pays minus what was paid for it, before tax. */
  readonly grossIncome: Decimal
  readonly tax: Decimal
  readonly netIncome: Decimal
  /** Simple annual rate: netIncome / cost / years to the last flow. */
  readonly netAnnualYield: Decimal
}

/**
 * After-tax holding math and the "bond vs bank deposit" comparison.
 *
 * Tax model (simplified, matches the common RU retail case): coupons are taxed in full at
 * `taxRate`; the principal gain — max(0, principal received − cost) — is taxed at the same rate at
 * redemption. Reliefs like ЛДВ are out of scope.
 */
export const BondTax = {
  holdingResult(args: {
    purchaseDirtyPrice: Decimal
    purchaseCommission?: Decimal
    flows: readonly BondCashFlow[]
    settlement: Temporal.Instant
    taxRate: Decimal
  }): BondHoldingResult {
    const { purchaseDirtyPrice, purchaseCommission = ZERO, flows, settlement, taxRate } = args
    if (purchaseDirtyPrice.lte(0)) {
      throw CalculationError.invalidInput('purchaseDirtyPrice must be > 0')
    }
    if (taxRate.lt(0) || taxRate.gte(1)) {
      throw CalculationError.invalidInput('taxRate must be within [0, 1)')
    }
    const future = BondMath.futureFlows(flows, settlement)
    const last = future.at(-1)
    if (last == null) throw CalculationError.invalidInput('no cash flows after settlement')

    const cost = purchaseDirtyPrice.plus(purchaseCommission)
    const sum = (kind: BondCashFlow['kind']) =>
      future.filter((f) => f.kind === kind).reduce((total, f) => total.plus(f.amount), ZERO)
    const coupons = sum('COUPON')
    const principal = sum('PRINCIPAL')

    const grossIncome = coupons.plus(principal).minus(cost)
    const principalGain = Decimal.max(principal.minus(cost), ZERO)
    const tax = coupons.plus(principalGain).times(taxRate)
    const netIncome = grossIncome.minus(tax)

    const years = BondMath.yearFraction(settlement, last.date)
    if (years <= 0) throw CalculationError.invalidInput('last flow is not in the future')

    return {
      grossIncome,
      tax,
      netIncome,
      netAnnualYield: over(over(netIncome, cost), toModelDecimal(years)),
    }
  },

  /**
   * Positive when the bond beats the deposit. Compare net vs net: bank deposit interest may
   * itself be taxed — pass the deposit's net rate.
   */
  advantageOverDeposit(netAnnualYield: Decimal, depositAnnualRate: Decimal): Decimal {
    return netAnnualYield.minus(depositAnnualRate)
  },
}
