import { AveragingTutorialScenario } from './AveragingTutorialScenario'
import { AveragingCalcInputs, AveragingLeg, CalcOutcome } from './Calculators'

/** What the calculator screen shows for the scenario typed in (the view model behind the screen). */
function screen(scenario: AveragingTutorialScenario, entry: string, stop: string) {
  const inputs = new AveragingCalcInputs()
  inputs.legs = [AveragingLeg.make(scenario.legEntry, scenario.legLots)]
  inputs.newEntryText = entry
  inputs.stopText = stop
  const result = CalcOutcome.valueOf(inputs.outcome(scenario.base.deposit, scenario.base.spec))
  if (!result) throw new Error('no result')
  return result
}

describe('AveragingTutorialScenario', () => {
  it('adds lower down in RU: the numbers the copy quotes', () => {
    const scenario = AveragingTutorialScenario.forLanguage('ru')
    const figures = AveragingTutorialScenario.figures(scenario, scenario.entry, scenario.stop)
    // Budget 2 × 5 000; the 8 open lots lose 8 × 604 = 4 832 at the stop; 5 168 / 404 = 12 new lots.
    expect(figures.perPosition.eq(5000)).toBe(true)
    expect(figures.result.riskBudget.eq(10000)).toBe(true)
    expect(figures.legRiskPerLot.eq(604)).toBe(true)
    expect(figures.result.existingRisk.eq(4832)).toBe(true)
    expect(figures.remaining.eq(5168)).toBe(true)
    expect(figures.newRiskPerLot.eq(404)).toBe(true)
    expect(figures.result.newLots).toBe(12)
    expect(figures.result.totalLots).toBe(20)
    expect(figures.result.newAveragePrice.eq(91880)).toBe(true)
    expect(figures.result.totalRiskAtStop.eq(9680)).toBe(true)
    expect(figures.result.limitedByMargin).toBe(false)

    const shown = screen(scenario, scenario.entry, scenario.stop)
    expect(shown.newLots).toBe(12)
    expect(shown.averagePrice.eq(figures.result.newAveragePrice)).toBe(true)
    expect(shown.lossAtStop.eq(figures.result.totalRiskAtStop)).toBe(true)
    expect(shown.margin.eq(figures.margin)).toBe(true)
  })

  it('frees budget in RU when the open leg is in profit at the stop', () => {
    const scenario = AveragingTutorialScenario.forLanguage('ru')
    const figures = AveragingTutorialScenario.figures(scenario, scenario.pyramidEntry, scenario.pyramidStop)
    // The open leg earns 8 × 96 = 768 at the stop: 10 768 for the new leg, 504 per lot -> 21.
    expect(figures.legRiskPerLot.eq(-96)).toBe(true)
    expect(figures.result.existingRisk.eq(-768)).toBe(true)
    expect(figures.remaining.eq(10768)).toBe(true)
    expect(figures.newRiskPerLot.eq(504)).toBe(true)
    expect(figures.result.newLots).toBe(21)
    expect(figures.result.limitedByMargin).toBe(false)
    expect(screen(scenario, scenario.pyramidEntry, scenario.pyramidStop).newLots).toBe(21)
  })

  it('adds lower down and on the way up in the other languages', () => {
    const scenario = AveragingTutorialScenario.forLanguage('en')
    const lower = AveragingTutorialScenario.figures(scenario, scenario.entry, scenario.stop)
    expect(lower.result.riskBudget.eq(400)).toBe(true)
    expect(lower.result.existingRisk.eq('201.4')).toBe(true)
    expect(lower.remaining.eq('198.6')).toBe(true)
    expect(lower.newRiskPerLot.eq('50.7')).toBe(true)
    expect(lower.result.newLots).toBe(3)
    expect(lower.result.totalLots).toBe(5)
    expect(lower.result.newAveragePrice.eq(5994)).toBe(true)
    expect(lower.result.totalRiskAtStop.eq('353.5')).toBe(true)
    expect(screen(scenario, scenario.entry, scenario.stop).newLots).toBe(3)

    const up = AveragingTutorialScenario.figures(scenario, scenario.pyramidEntry, scenario.pyramidStop)
    expect(up.result.existingRisk.eq('-48.6')).toBe(true)
    expect(up.remaining.eq('448.6')).toBe(true)
    expect(up.newRiskPerLot.eq('75.7')).toBe(true)
    expect(up.result.newLots).toBe(5)
    expect(up.result.limitedByMargin).toBe(false)
    expect(screen(scenario, scenario.pyramidEntry, scenario.pyramidStop).newLots).toBe(5)
  })
})
