import { CalculationError, type Decimal, ZERO, d, floorLots, over } from '../decimal'
import type { PositionSizeResult } from '../PositionSizing'

function result(
  deposit: Decimal,
  riskPercent: Decimal,
  riskPerContract: Decimal,
  cashPerContract: Decimal,
): PositionSizeResult {
  const lotsByRisk = floorLots(over(deposit.times(riskPercent), riskPerContract))
  const lotsByMargin = floorLots(over(deposit, cashPerContract))
  const recommended = Math.min(lotsByRisk, lotsByMargin)
  return {
    lotsByRisk,
    lotsByMargin,
    recommendedLots: recommended,
    limitedByMargin: lotsByRisk > lotsByMargin,
    riskPerLot: riskPerContract,
    totalRisk: d(recommended).times(riskPerContract),
  }
}

/**
 * Risk-based contract sizing for options, mirroring futures `PositionSizing`.
 * All money values (premium, commission, margin) are per contract, in exchange currency.
 */
export const OptionPositionSizing = {
  /**
   * Sizing for BUYING options: the worst case is losing the whole premium,
   * so risk per contract = premium + round-trip commission.
   *
   * [marginPerContract] is the buyer's margin for margined (futures-style) options — MOEX
   * IMBUY. Pass 0 for premium-style options: the cash cap is then the premium itself.
   */
  long(args: {
    deposit: Decimal
    riskPercent: Decimal
    premiumPerContract: Decimal
    commissionRoundTripPerContract?: Decimal
    marginPerContract?: Decimal
  }): PositionSizeResult {
    const { deposit, riskPercent, premiumPerContract, commissionRoundTripPerContract = ZERO, marginPerContract = ZERO } =
      args
    if (deposit.lte(0)) throw CalculationError.nonPositiveDeposit()
    if (premiumPerContract.lte(0)) {
      throw CalculationError.invalidInput('premiumPerContract must be > 0')
    }
    return result(
      deposit,
      riskPercent,
      premiumPerContract.plus(commissionRoundTripPerContract),
      marginPerContract.gt(0) ? marginPerContract : premiumPerContract,
    )
  },

  /**
   * Sizing for SELLING options with a stop on the premium: the position is closed if the premium
   * rises to [stopPremiumPerContract], so risk per contract = (stop premium − received premium)
   * + round-trip commission. The seller's margin (MOEX IMNP) is required — naked shorts are
   * always margin-capped.
   */
  short(args: {
    deposit: Decimal
    riskPercent: Decimal
    premiumReceivedPerContract: Decimal
    stopPremiumPerContract: Decimal
    commissionRoundTripPerContract?: Decimal
    marginPerContract: Decimal
  }): PositionSizeResult {
    const {
      deposit,
      riskPercent,
      premiumReceivedPerContract,
      stopPremiumPerContract,
      commissionRoundTripPerContract = ZERO,
      marginPerContract,
    } = args
    if (deposit.lte(0)) throw CalculationError.nonPositiveDeposit()
    if (marginPerContract.lte(0)) {
      throw CalculationError.invalidInput('marginPerContract must be > 0 for short options')
    }
    const adverse = stopPremiumPerContract.minus(premiumReceivedPerContract)
    if (adverse.lte(0)) throw CalculationError.stopOnWrongSide()
    return result(deposit, riskPercent, adverse.plus(commissionRoundTripPerContract), marginPerContract)
  },
}
