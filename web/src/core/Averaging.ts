import { CalculationError, type Decimal, ZERO, d, floorLots, over } from './decimal'
import { CommissionModel } from './CommissionModel'
import type { ContractSpec } from './ContractSpec'
import { requireSizingSpec } from './PositionSizing'
import { adverseTicks, type TradeDirection } from './TradeDirection'

/** One already-open leg of the position being averaged. */
export interface ExistingPosition {
  readonly entry: Decimal
  readonly lots: number
}

export interface AveragingResult {
  /** Lots to add now (0 if the budget is already exhausted). */
  readonly newLots: number
  /** Total lots after adding. */
  readonly totalLots: number
  /** New volume-weighted average entry price. */
  readonly newAveragePrice: Decimal
  /** Price at which the combined position breaks even (covers all commissions). */
  readonly breakeven: Decimal
  /** Risk budget = deposit * riskPercentPerPosition * (legs incl. the new one). */
  readonly riskBudget: Decimal
  /** Net risk of the existing legs at the common stop (profitable legs offset). */
  readonly existingRisk: Decimal
  /** Total money at risk at the common stop after adding [newLots]. */
  readonly totalRiskAtStop: Decimal
  /** True when margin — not risk — is the binding constraint on [newLots]. */
  readonly limitedByMargin: boolean
  /** False when existing legs already exceed the budget (newLots == 0). */
  readonly canAdd: boolean
}

/**
 * Price that covers round-trip commission on the whole position.
 * For a long it sits above the average, for a short below it.
 */
function breakeven(
  direction: TradeDirection,
  average: Decimal,
  roundTripPerLot: Decimal,
  spec: ContractSpec,
): Decimal {
  // Per-lot commission expressed in price = (rt / stepPrice) * minStep.
  const shift = over(roundTripPerLot, spec.stepPrice).times(spec.minStep)
  return direction === 'LONG' ? average.plus(shift) : average.minus(shift)
}

export const Averaging = {
  /**
   * Lots to add when averaging, such that the total loss at a single common stop (applied to
   * all legs, including the new one) does not exceed
   * `deposit * riskPercentPerPosition * numberOfPositions`.
   *
   * ASSUMPTION: `numberOfPositions` counts ALL legs including the new one (existing.length + 1).
   * Unconfirmed with the product owner — flag before changing it.
   */
  calculate(args: {
    deposit: Decimal
    riskPercentPerPosition: Decimal
    direction: TradeDirection
    existing: readonly ExistingPosition[]
    newEntry: Decimal
    newStop: Decimal
    spec: ContractSpec
    commission: CommissionModel
  }): AveragingResult {
    const { deposit, riskPercentPerPosition, direction, existing, newEntry, newStop, spec, commission } = args
    if (deposit.lte(0)) throw CalculationError.nonPositiveDeposit()
    requireSizingSpec(spec)

    // The new leg must carry real risk: stop on its loss side.
    const newAdverse = adverseTicks({ direction, entry: newEntry, stop: newStop, minStep: spec.minStep })
    if (newAdverse.lte(0)) throw CalculationError.stopOnWrongSide()

    const rt = CommissionModel.roundTripPerLot(commission)

    const positionCount = existing.length + 1
    const riskBudget = deposit.times(riskPercentPerPosition).times(positionCount)

    // Aggregate existing legs at the common stop.
    let existingRisk = ZERO // net (profitable legs offset)
    let existingMarginUsed = ZERO
    let weightedEntry = ZERO
    let existingLots = 0
    for (const leg of existing) {
      const lots = d(leg.lots)
      const adverse = adverseTicks({ direction, entry: leg.entry, stop: newStop, minStep: spec.minStep })
      existingRisk = existingRisk.plus(adverse.times(spec.stepPrice).times(lots)).plus(rt.times(lots))
      existingMarginUsed = existingMarginUsed.plus(spec.initialMargin.times(lots))
      weightedEntry = weightedEntry.plus(leg.entry.times(lots))
      existingLots += leg.lots
    }

    const remaining = riskBudget.minus(existingRisk)
    const riskPerNewLot = newAdverse.times(spec.stepPrice).plus(rt)

    // Budget already blown by existing legs — cannot add.
    if (remaining.lte(0)) {
      const average = existingLots > 0 ? over(weightedEntry, d(existingLots)) : newEntry
      return {
        newLots: 0,
        totalLots: existingLots,
        newAveragePrice: average,
        breakeven: breakeven(direction, average, rt, spec),
        riskBudget,
        existingRisk,
        totalRiskAtStop: existingRisk,
        limitedByMargin: false,
        canAdd: false,
      }
    }

    const lotsByRisk = floorLots(over(remaining, riskPerNewLot))
    const remainingMargin = deposit.minus(existingMarginUsed)
    const lotsByMargin = floorLots(over(remainingMargin, spec.initialMargin))
    const newLots = Math.min(lotsByRisk, lotsByMargin)

    const totalLots = existingLots + newLots
    const average =
      totalLots > 0 ? over(weightedEntry.plus(newEntry.times(newLots)), d(totalLots)) : newEntry

    return {
      newLots,
      totalLots,
      newAveragePrice: average,
      breakeven: breakeven(direction, average, rt, spec),
      riskBudget,
      existingRisk,
      totalRiskAtStop: existingRisk.plus(d(newLots).times(riskPerNewLot)),
      limitedByMargin: lotsByRisk > lotsByMargin,
      canAdd: true,
    }
  },
}
