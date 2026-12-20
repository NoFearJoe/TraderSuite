import { d } from '../core/decimal'
import { expectDec } from '../test/support'
import {
  AveragingCalcDraft, AveragingCalcInputs, AveragingLeg, type AveragingDisplay, CalcOutcome, LotCalcDraft, LotCalcInputs,
  type LotCalcResult, RiskChoice,
} from './Calculators'
import { spec } from './futuresTestSupport'

function valueOf<T>(outcome: CalcOutcome<T>): T {
  expect(outcome.kind).toBe('value')
  return (outcome as { value: T }).value
}

describe('LotCalcInputs', () => {
  const inputs = (entry: string, stop: string, risk = '2') => {
    const model = new LotCalcInputs()
    model.direction = 'LONG'
    model.riskChoice = RiskChoice.Preset(d(risk))
    model.entryText = entry
    model.stopText = stop
    return model
  }

  const moded = (mode: 'risk' | 'stop', entry: string, other: string, lots: string, risk = '2') => {
    const model = inputs(entry, mode === 'risk' ? other : '', risk)
    model.mode = mode
    model.lotsText = lots
    return model
  }

  it('finds the risk of typed lots at the stop, ignoring the chosen risk', () => {
    const model = moded('risk', '100', '90', '3')
    model.riskChoice = RiskChoice.Custom // unset: the risk mode doesn't need it
    const result = valueOf<LotCalcResult>(model.outcome(d('100000'), spec('X', '5000', '1')))
    expect(result.lots).toBe(3)
    expectDec(result.stop, 90)
    expectDec(result.lossAtStop, 36) // 3 lots * (10 ticks + 2 round trip)
    expectDec(result.riskShare, '0.00036')
    expectDec(result.margin, 15000)
    expect(result.exceedsMargin).toBe(false)
  })

  it('finds the stop of typed lots within the chosen risk', () => {
    const model = moded('stop', '100', '', '4', '1')
    model.stopText = '50' // a stale typed stop is not an input here
    const result = valueOf<LotCalcResult>(model.outcome(d('5000'), spec('X', '1000', '1')))
    // 50 / 4 = 12.5 per lot - 2 round trip = 10.5 -> 10 ticks.
    expectDec(result.stop, 90)
    expectDec(result.adverseTicks, 10)
    expectDec(result.lossAtStop, 48)
    expect(result.exceedsMargin).toBe(false)
    model.direction = 'SHORT'
    expectDec(valueOf<LotCalcResult>(model.outcome(d('5000'), spec('X', '1000', '1'))).stop, 110)
  })

  it('warns when the typed lots need more margin than the deposit', () => {
    const result = valueOf<LotCalcResult>(moded('risk', '100', '90', '30').outcome(d('100000'), spec()))
    expect(result.exceedsMargin).toBe(true)
    expect(result.limitedByMargin).toBe(false)
  })

  it('asks for whole lots and is empty without them', () => {
    expect(moded('risk', '100', '90', '').outcome(d('100000'), spec())).toEqual(CalcOutcome.Empty)
    expect(moded('risk', '100', '90', '1,5').outcome(d('100000'), spec())).toEqual(CalcOutcome.Invalid('web_error_enter_lots'))
    expect(moded('stop', '100', '', '0').outcome(d('100000'), spec())).toEqual(CalcOutcome.Invalid('web_error_enter_lots'))
  })

  it('explains a stop it cannot place', () => {
    // 1 % of 1 000 = 10 over 5 lots = 2 per lot, all of it commission.
    expect(moded('stop', '100', '', '5', '1').outcome(d('1000'), spec('X', '100', '1')))
      .toEqual(CalcOutcome.Invalid('web_error_risk_below_tick'))
    // 5 % of 100 000 = 5 000 on one lot: 5 000 ticks below an entry of 100.
    expect(moded('stop', '100', '', '1', '5').outcome(d('100000'), spec()))
      .toEqual(CalcOutcome.Invalid('web_error_stop_not_positive'))
  })

  it('carries what a mode solved into its field when switching', () => {
    const model = inputs('100,5', '90,5', '1')
    const sized = valueOf<LotCalcResult>(model.outcome(d('100000'), spec('X', '1000')))
    model.switchMode('stop', sized)
    expect(model.mode).toBe('stop')
    expect(model.lotsText).toBe('100')
    const placed = valueOf<LotCalcResult>(model.outcome(d('100000'), spec('X', '1000')))
    expectDec(placed.stop, '90.5')
    model.stopText = ''
    model.switchMode('risk', placed)
    expect(model.stopText).toBe('90,5') // the entry's decimal comma
    // A typed stop stays.
    model.switchMode('stop', null)
    model.stopText = '95'
    model.switchMode('lots', placed)
    expect(model.stopText).toBe('95')
    expect(model.lotsText).toBe('100')
    // Zero lots are not carried, and a repeated choice changes nothing.
    const fresh = inputs('100', '99', '1')
    fresh.switchMode('stop', { ...sized, lots: 0 })
    expect(fresh.lotsText).toBe('')
    fresh.switchMode('stop', null)
    expect(fresh.mode).toBe('stop')
  })

  it('never moves a typed stop when switching, so every mode shows the same trade', () => {
    // The reported case: SiZ6-like, 1 % of 1 000 000, entry 80 000, stop 79 500, 3.81 a side.
    const si = { symbol: 'SiZ6', minStep: d(1), stepPrice: d(1), initialMargin: d('12631.31'), exchangeFeePerSide: d('3.81') }
    const model = inputs('80000', '79500', '1')
    const solve = () => valueOf<LotCalcResult>(model.outcome(d(1_000_000), si))
    const lots = solve()
    expect(lots.lots).toBe(19) // 10 000 / 507.62 = 19.7, rounded down
    for (const next of ['risk', 'stop', 'risk', 'lots', 'risk'] as const) {
      model.switchMode(next, solve())
      expect(model.stopText).toBe('79500')
      expect(model.lotsText).toBe('19')
    }
    const risk = solve()
    expectDec(risk.lossAtStop, lots.lossAtStop)
    expectDec(risk.riskShare, '0.00964478')
    // Under the set 1 % only because 19 is the most lots 1 % allows.
    expect(risk.setRisk).toEqual({ percent: d(1), relation: 'roundedDown' })
  })

  it('compares the found risk with the set one', () => {
    const at = (lots: string, risk = '2') => valueOf<LotCalcResult>(moded('risk', '100', '90', lots, risk).outcome(d('100000'), spec())).setRisk
    // 2 % = 2 000 = 200 lots of 10 exactly: nothing to say.
    expect(at('200')).toBeNull()
    expect(at('201')).toEqual({ percent: d(2), relation: 'over' })
    // Fewer lots than the risk allows: not a rounding, the user's choice.
    expect(at('50')).toBeNull()
    expect(at('5', '0.055')).toEqual({ percent: d('0.055'), relation: 'roundedDown' }) // 55 / 10 = 5.5 -> 5
    const unset = moded('risk', '100', '90', '5')
    unset.riskChoice = RiskChoice.Custom
    expect(valueOf<LotCalcResult>(unset.outcome(d('100000'), spec())).setRisk).toBeNull()
  })

  it('keeps the mode and the lots in the draft, the mode through a clear', () => {
    const model = moded('stop', '100', '', '7')
    const decoded = LotCalcDraft.decode(LotCalcDraft.encode(model.draft))
    expect(decoded?.mode).toBe('stop')
    expect(decoded?.lotsText).toBe('7')
    expect(LotCalcDraft.isEmpty(LotCalcDraft({ lotsText: '7' }))).toBe(false)
    model.clear()
    expect(model.mode).toBe('stop')
    expect(model.lotsText).toBe('')
    // Older drafts and unknown modes decode as the lots mode.
    expect(LotCalcDraft.decode('{"entryText":"1"}')?.mode).toBe('lots')
    expect(LotCalcDraft.decode('{"mode":"margin"}')?.mode).toBe('lots')
  })

  it('sizes a long trade capped by margin', () => {
    const result = valueOf<LotCalcResult>(inputs('100', '90').outcome(d('100000'), spec()))
    expect(result.lots).toBe(20) // min(risk 200, margin 20)
    expectDec(result.lossAtStop, '200') // 20 lots * 10 loss/lot
    expectDec(result.margin, '100000') // 20 lots * 5000 ГО
    expectDec(result.positionValue, '2000') // 20 lots * entry 100 * (1/1)
    expect(result.limitedByMargin).toBe(true)
  })

  it('reports a stop on the wrong side', () => {
    expect(inputs('100', '110', '1').outcome(d('100000'), spec())).toEqual(CalcOutcome.Invalid('error_stop_below_entry_long'))
    const short = inputs('100', '90', '1')
    short.direction = 'SHORT'
    expect(short.outcome(d('100000'), spec())).toEqual(CalcOutcome.Invalid('error_stop_above_entry_short'))
  })

  it('is empty with no error while there are no prices yet', () => {
    expect(new LotCalcInputs().outcome(d('100000'), spec())).toEqual(CalcOutcome.Empty)
  })

  it('is empty while the spec loads', () => {
    expect(inputs('100', '90').outcome(d('100000'), null)).toEqual(CalcOutcome.Empty)
  })

  it('asks for a missing deposit or risk', () => {
    expect(inputs('100', '90').outcome(null, spec())).toEqual(CalcOutcome.Invalid('web_error_enter_deposit'))
    const noRisk = inputs('100', '90')
    noRisk.riskChoice = RiskChoice.Custom
    expect(noRisk.outcome(d('100000'), spec())).toEqual(CalcOutcome.Invalid('error_enter_risk'))
  })

  it('accepts a decimal comma and grouping spaces', () => {
    const result = valueOf<LotCalcResult>(inputs('85 000,5', '84 500,5').outcome(d('100000'), spec('X', '100')))
    expect(result.lots).toBe(4) // 2 000 risk / 500 per lot
  })

  it('round-trips the draft through apply', () => {
    const model = new LotCalcInputs()
    model.direction = 'SHORT'
    model.entryText = '100,5'
    model.stopText = '98'
    model.riskChoice = RiskChoice.Custom
    model.customRiskText = '2.5'
    const restored = new LotCalcInputs()
    restored.apply(model.draft)
    expect(restored.direction).toBe('SHORT')
    expect(restored.entryText).toBe('100,5')
    expect(restored.stopText).toBe('98')
    expect(restored.riskChoice).toEqual(RiskChoice.Custom)
    expect(restored.customRiskText).toBe('2.5')
  })

  it('keeps the draft through JSON, a preset included', () => {
    const model = inputs('100', '', '3')
    const decoded = LotCalcDraft.decode(LotCalcDraft.encode(model.draft))
    expect(decoded).toEqual(model.draft)
    const restored = new LotCalcInputs()
    restored.apply(decoded!)
    expect(RiskChoice.equals(restored.riskChoice, RiskChoice.Preset(d('3')))).toBe(true)
  })

  it('resets every field on clear and marks the draft empty', () => {
    const model = inputs('100', '90')
    expect(LotCalcDraft.isEmpty(model.draft)).toBe(false)
    model.clear()
    expect(LotCalcDraft.isEmpty(model.draft)).toBe(true)
    expect(model.entryText).toBe('')
    expect(model.direction).toBe('LONG')
    expect(RiskChoice.equals(model.riskChoice, RiskChoice.DEFAULT)).toBe(true)
  })
})

describe('AveragingCalcInputs', () => {
  const model = () => {
    const m = new AveragingCalcInputs()
    m.direction = 'LONG'
    m.riskChoice = RiskChoice.Preset(d('2'))
    m.commitLeg(null, '100', '3')
    m.newEntryText = '90'
    m.stopText = '80'
    return m
  }

  it('sizes the new leg and reports per-position lots', () => {
    // budget = 100_000 * 2% * 2 legs = 4000
    // existing leg risk at stop 80: (100-80)*1*3 = 60
    // remaining = 3940; risk/new lot = (90-80)*1 = 10  => 394 by risk
    // margin: remaining margin (100_000 - 3*1000)=97_000 / 1000 = 97 => margin binds
    const display = valueOf<AveragingDisplay>(model().outcome(d('100000'), spec('X', '1000')))
    expect(display.newLots).toBe(97)
    expect(display.perPositionLots).toEqual([3, 97])
    expect(display.totalLots).toBe(100)
    expect(display.limitedByMargin).toBe(true)
    expect(display.canAdd).toBe(true)
  })

  it('keeps the outcome empty with incomplete legs', () => {
    const m = model()
    m.legs = [AveragingLeg.make('100', '')]
    expect(m.outcome(d('100000'), spec('X', '1000'))).toEqual(CalcOutcome.Empty)
  })

  it('treats no open positions as a valid state', () => {
    const m = model()
    m.legs = []
    expect(m.outcome(d('100000'), spec('X', '1000')).kind).toBe('value')
  })

  it('reports a wrong-side stop', () => {
    const m = model()
    m.stopText = '95'
    expect(m.outcome(d('100000'), spec('X', '1000'))).toEqual(CalcOutcome.Invalid('error_stop_below_entry_new_long'))
  })

  it('adds, edits and removes legs through the popup rules', () => {
    const m = new AveragingCalcInputs()
    m.commitLeg(null, '  ', '') // blank input adds nothing
    expect(m.legs).toHaveLength(0)

    m.commitLeg(null, ' 100 ', '2')
    expect(m.legs).toHaveLength(1)
    const leg = m.legs[0]
    expect(leg.entryText).toBe('100')
    expect(AveragingLeg.isFilled(leg)).toBe(true)

    m.commitLeg(leg.id, '95', '')
    expect(m.legs[0].entryText).toBe('95')
    expect(AveragingLeg.isFilled(m.legs[0])).toBe(false)

    m.removeLeg(leg.id)
    expect(m.legs).toHaveLength(0)
  })

  it('round-trips legs through the draft and drops blank ones', () => {
    const m = model()
    m.commitLeg(null, '95', '1')
    const restored = new AveragingCalcInputs()
    restored.apply(AveragingCalcDraft.decode(AveragingCalcDraft.encode(m.draft))!)
    expect(restored.legs.map((it) => it.entryText)).toEqual(['100', '95'])
    expect(restored.legs.map((it) => it.lotsText)).toEqual(['3', '1'])
    expect(restored.newEntryText).toBe('90')
    expect(restored.stopText).toBe('80')

    const blank = new AveragingCalcInputs()
    blank.apply(AveragingCalcDraft({ legs: [{ entryText: '', lotsText: '' }] }))
    expect(blank.legs).toHaveLength(0)
  })

  it('clears to no legs', () => {
    const m = model()
    m.clear()
    expect(m.legs).toHaveLength(0)
    expect(AveragingCalcDraft.isEmpty(m.draft)).toBe(true)
  })
})
