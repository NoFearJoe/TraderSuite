import { CalculationError, type Decimal, over } from './decimal'
import type { TradeDirection } from './TradeDirection'

/**
 * Outcome math for a *closed* trade, mirroring the sizing model: price moves in ticks
 * ([stepPrice] money per [minStep] of price) and the round-trip commission is paid once per lot.
 */
export const TradePerformance = {
  /** Signed money result of a closed position, commission included. Positive means profit. */
  profit(args: {
    direction: TradeDirection
    entry: Decimal
    exit: Decimal
    lots: number
    minStep: Decimal
    stepPrice: Decimal
    commissionRoundTripPerLot: Decimal
  }): Decimal {
    const { direction, entry, exit, lots, minStep, stepPrice, commissionRoundTripPerLot } = args
    if (minStep.lte(0) || stepPrice.lte(0)) {
      throw CalculationError.invalidSpec('minStep and stepPrice must be > 0')
    }
    if (lots <= 0) throw CalculationError.invalidSpec('lots must be > 0')
    const favorableTicks =
      direction === 'LONG' ? over(exit.minus(entry), minStep) : over(entry.minus(exit), minStep)
    return favorableTicks.times(stepPrice).minus(commissionRoundTripPerLot).times(lots)
  },

  /**
   * R-multiple: the result expressed in units of the planned risk (profit / plannedRisk).
   * `null` when the planned risk is not positive — there is nothing to normalize by.
   */
  rMultiple(profit: Decimal, plannedRisk: Decimal): Decimal | null {
    return plannedRisk.gt(0) ? over(profit, plannedRisk) : null
  },
}
