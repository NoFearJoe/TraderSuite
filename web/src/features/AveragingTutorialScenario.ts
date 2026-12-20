import { Averaging, type AveragingResult } from '../core/Averaging'
import { CommissionModel } from '../core/CommissionModel'
import { d, ZERO, type Decimal } from '../core/decimal'
import { LotTutorialScenario, type LotTutorialScenario as LotScenario } from './LotCalcTutorialScenario'

/**
 * The practice position of the averaging tutorial, on the lot tutorial's contract and deposit (RU =
 * MOEX Si, others = CME MES): a buy already open, an addition lower down with one common stop, then
 * an addition on the way up where the first leg is in profit at the stop. Fixed, round numbers so the
 * arithmetic in the copy is easy to follow.
 */
export interface AveragingTutorialScenario {
  readonly base: LotScenario
  /** The leg already open, as typed in the leg dialog. */
  readonly legEntry: string
  readonly legLots: string
  /** Adding lower down: the new entry and the common stop. */
  readonly entry: string
  readonly stop: string
  /** Adding on the way up: the stop sits above the first leg's entry, which is then in profit. */
  readonly pyramidEntry: string
  readonly pyramidStop: string
}

/** The figures the copy quotes, from the same engine the calculator runs. */
export interface AveragingFigures {
  readonly result: AveragingResult
  /** Deposit × risk per position: one position's share of the budget. */
  readonly perPosition: Decimal
  /** What one open lot loses at the common stop, fees included (negative = it earns). */
  readonly legRiskPerLot: Decimal
  /** What one new lot loses at the common stop, fees included. */
  readonly newRiskPerLot: Decimal
  /** The budget left for the new leg once the open one is counted. */
  readonly remaining: Decimal
  /** Total margin of the whole position, as the calculator shows it. */
  readonly margin: Decimal
}

const RISK = d('0.01')

export const AveragingTutorialScenario = {
  forLanguage(language: string): AveragingTutorialScenario {
    const base = LotTutorialScenario.forLanguage(language)
    return language === 'ru'
      ? { base, legEntry: '92000', legLots: '8', entry: '91800', stop: '91400', pyramidEntry: '92600', pyramidStop: '92100' }
      : { base, legEntry: '6000', legLots: '2', entry: '5990', stop: '5980', pyramidEntry: '6020', pyramidStop: '6005' }
  },

  /** The calculation the calculator makes for [entry] and [stop] with the scenario's open leg (a buy, 1 % per position). */
  figures(scenario: AveragingTutorialScenario, entry: string, stop: string): AveragingFigures {
    const { spec, deposit } = scenario.base
    const commission = CommissionModel.fromSpec(spec, ZERO)
    const roundTrip = CommissionModel.roundTripPerLot(commission)
    const lots = Number(scenario.legLots)
    const result = Averaging.calculate({
      deposit,
      riskPercentPerPosition: RISK,
      direction: 'LONG',
      existing: [{ entry: d(scenario.legEntry), lots }],
      newEntry: d(entry),
      newStop: d(stop),
      spec,
      commission,
    })
    const ticks = (from: string) => d(from).minus(stop).div(spec.minStep)
    return {
      result,
      perPosition: deposit.times(RISK),
      legRiskPerLot: ticks(scenario.legEntry).times(spec.stepPrice).plus(roundTrip),
      newRiskPerLot: ticks(entry).times(spec.stepPrice).plus(roundTrip),
      remaining: result.riskBudget.minus(result.existingRisk),
      margin: d(result.totalLots).times(spec.initialMargin),
    }
  },
}
