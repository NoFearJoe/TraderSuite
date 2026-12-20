import { CalculationError, type Decimal, d, floorLots, over } from './decimal'
import { CommissionModel } from './CommissionModel'
import type { ContractSpec } from './ContractSpec'
import { adverseTicks, type TradeDirection } from './TradeDirection'

/** Result of sizing a single new position. */
export interface PositionSizeResult {
  /** Lots allowed by the risk budget alone. */
  readonly lotsByRisk: number
  /** Lots allowed by available margin alone. */
  readonly lotsByMargin: number
  /** What you can actually take: min(lotsByRisk, lotsByMargin). */
  readonly recommendedLots: number
  /** True when margin — not risk — is the binding constraint. */
  readonly limitedByMargin: boolean
  /** Money risked per lot if stopped out, incl. round-trip commission. */
  readonly riskPerLot: Decimal
  /** Total money at risk for [recommendedLots]. */
  readonly totalRisk: Decimal
}

/** Shared by futures and averaging: minStep, stepPrice and initialMargin must all be > 0. */
export function requireSizingSpec(spec: ContractSpec): void {
  if (spec.minStep.lte(0) || spec.stepPrice.lte(0) || spec.initialMargin.lte(0)) {
    throw CalculationError.invalidSpec('minStep, stepPrice and initialMargin must be > 0')
  }
}

export const PositionSizing = {
  /**
   * Number of lots for a new trade so that the loss at the stop (including round-trip
   * commission) does not exceed `deposit * riskPercent`, also capped by available margin.
   *
   * @param deposit balance of the selected deposit, in exchange currency.
   * @param riskPercent fraction of the deposit to risk, e.g. 0.02 for 2%.
   */
  calculate(args: {
    deposit: Decimal
    riskPercent: Decimal
    direction: TradeDirection
    entry: Decimal
    stop: Decimal
    spec: ContractSpec
    commission: CommissionModel
  }): PositionSizeResult {
    const { deposit, riskPercent, direction, entry, stop, spec, commission } = args
    if (deposit.lte(0)) throw CalculationError.nonPositiveDeposit()
    requireSizingSpec(spec)

    const adverse = adverseTicks({ direction, entry, stop, minStep: spec.minStep })
    if (adverse.lte(0)) throw CalculationError.stopOnWrongSide()

    const lossPerLot = adverse.times(spec.stepPrice)
    const riskPerLot = lossPerLot.plus(CommissionModel.roundTripPerLot(commission))
    const riskMoney = deposit.times(riskPercent)

    const lotsByRisk = floorLots(over(riskMoney, riskPerLot))
    const lotsByMargin = floorLots(over(deposit, spec.initialMargin))
    const recommended = Math.min(lotsByRisk, lotsByMargin)

    return {
      lotsByRisk,
      lotsByMargin,
      recommendedLots: recommended,
      limitedByMargin: lotsByRisk > lotsByMargin,
      riskPerLot,
      totalRisk: d(recommended).times(riskPerLot),
    }
  },
}

/** Result of pricing the risk of a given number of lots. */
export interface RiskForLotsResult {
  /** Money risked per lot if stopped out, incl. round-trip commission. */
  readonly riskPerLot: Decimal
  /** Total money at risk for the lots, commission included. */
  readonly totalRisk: Decimal
  /** Lots the deposit's margin allows. */
  readonly lotsByMargin: number
  /** True when the deposit can't cover the initial margin (ГО) of the lots. */
  readonly exceedsMargin: boolean
}

/** Result of placing the stop for a given number of lots and risk. */
export interface StopForRiskResult {
  /** The stop: the farthest whole tick from the entry whose loss stays within the risk. */
  readonly stop: Decimal
  /** Whole ticks between the entry and [stop]. */
  readonly adverseTicks: number
  /** Money risked per lot at [stop], incl. round-trip commission. */
  readonly riskPerLot: Decimal
  /** Total money at risk for the lots at [stop]: at most `deposit * riskPercent`. */
  readonly totalRisk: Decimal
  /** Lots the deposit's margin allows. */
  readonly lotsByMargin: number
  /** True when the deposit can't cover the initial margin (ГО) of the lots. */
  readonly exceedsMargin: boolean
}

function requireLots(lots: number): void {
  if (!Number.isInteger(lots) || lots <= 0) throw CalculationError.invalidInput('lots must be a whole number > 0')
}

export const InverseSizing = {
  /**
   * The inverse of [PositionSizing.calculate] for the risk: what [lots] lose at [stop], commission
   * included. The deposit only checks the margin; the risk is what it is, even over the deposit.
   */
  riskForLots(args: {
    deposit: Decimal
    direction: TradeDirection
    entry: Decimal
    stop: Decimal
    lots: number
    spec: ContractSpec
    commission: CommissionModel
  }): RiskForLotsResult {
    const { deposit, direction, entry, stop, lots, spec, commission } = args
    if (deposit.lte(0)) throw CalculationError.nonPositiveDeposit()
    requireSizingSpec(spec)
    requireLots(lots)

    const adverse = adverseTicks({ direction, entry, stop, minStep: spec.minStep })
    if (adverse.lte(0)) throw CalculationError.stopOnWrongSide()

    const riskPerLot = adverse.times(spec.stepPrice).plus(CommissionModel.roundTripPerLot(commission))
    const lotsByMargin = floorLots(over(deposit, spec.initialMargin))
    return {
      riskPerLot,
      totalRisk: d(lots).times(riskPerLot),
      lotsByMargin,
      exceedsMargin: lots > lotsByMargin,
    }
  },

  /**
   * The inverse of [PositionSizing.calculate] for the stop: the farthest stop from [entry] at which
   * [lots] lose at most `deposit * riskPercent`, commission included. Whole ticks, rounded toward the
   * entry, so the loss never exceeds the risk; an entry off the tick grid keeps its offset.
   *
   * @throws CalculationError `noSolution` when the risk doesn't cover even one tick past the
   *   commission; `invalidInput` when a long's stop would not be above zero.
   */
  stopForRisk(args: {
    deposit: Decimal
    riskPercent: Decimal
    direction: TradeDirection
    entry: Decimal
    lots: number
    spec: ContractSpec
    commission: CommissionModel
  }): StopForRiskResult {
    const { deposit, riskPercent, direction, entry, lots, spec, commission } = args
    if (deposit.lte(0)) throw CalculationError.nonPositiveDeposit()
    requireSizingSpec(spec)
    requireLots(lots)

    const roundTrip = CommissionModel.roundTripPerLot(commission)
    const budgetPerLot = over(deposit.times(riskPercent), d(lots)).minus(roundTrip)
    const ticks = floorLots(over(budgetPerLot, spec.stepPrice))
    if (ticks < 1) throw CalculationError.noSolution('the risk does not cover one tick past the commission')

    const distance = d(ticks).times(spec.minStep)
    const stop = direction === 'LONG' ? entry.minus(distance) : entry.plus(distance)
    if (stop.lte(0)) throw CalculationError.invalidInput('the stop would not be above zero')

    const riskPerLot = d(ticks).times(spec.stepPrice).plus(roundTrip)
    const lotsByMargin = floorLots(over(deposit, spec.initialMargin))
    return {
      stop,
      adverseTicks: ticks,
      riskPerLot,
      totalRisk: d(lots).times(riskPerLot),
      lotsByMargin,
      exceedsMargin: lots > lotsByMargin,
    }
  },
}
