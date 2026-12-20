import { CommissionModel } from './CommissionModel'
import type { ContractSpec } from './ContractSpec'
import { InverseSizing, PositionSizing } from './PositionSizing'
import { d } from './decimal'
import { expectCalculationError, expectDec } from '../test/support'

/** A simple MOEX-like contract: 1 point = 1 step, 1 RUB per step. */
const siSpec: ContractSpec = { symbol: 'Si-3.25', minStep: d(1), stepPrice: d(1), initialMargin: d(15_000) }
const noFees = CommissionModel.of(d(0), d(0))

describe('PositionSizing', () => {
  it('Risk-limited long with no commission', () => {
    const r = PositionSizing.calculate({
      deposit: d(1_000_000), riskPercent: d('0.02'), direction: 'LONG',
      entry: d(90_000), stop: d(89_000), spec: siSpec, commission: noFees,
    })
    // 2% of 1,000,000 = 20,000 budget; loss per lot = 1000 -> 20 lots.
    expect(r.lotsByRisk).toBe(20)
    expect(r.recommendedLots).toBe(20)
    expect(r.limitedByMargin).toBe(false)
    expectDec(r.totalRisk, 20_000)
  })

  it('Commission reduces the lot count', () => {
    const fees = CommissionModel.of(d('2.5'), d('2.5'))
    const r = PositionSizing.calculate({
      deposit: d(1_000_000), riskPercent: d('0.02'), direction: 'LONG',
      entry: d(90_000), stop: d(89_000), spec: siSpec, commission: fees,
    })
    // round-trip per lot = (2.5 + 2.5) * 2 = 10.
    // riskPerLot = 1000 + 10 = 1010 -> floor(20000/1010) = 19.
    expectDec(r.riskPerLot, 1010)
    expect(r.recommendedLots).toBe(19)
  })

  it('Margin can be the binding constraint', () => {
    const tightMargin: ContractSpec = { symbol: 'X', minStep: d(1), stepPrice: d(1), initialMargin: d(60_000) }
    const r = PositionSizing.calculate({
      deposit: d(1_000_000), riskPercent: d('0.02'), direction: 'LONG',
      entry: d(90_000), stop: d(89_000), spec: tightMargin, commission: noFees,
    })
    // Risk allows 20 lots, but margin allows floor(1,000,000/60,000) = 16.
    expect(r.lotsByRisk).toBe(20)
    expect(r.lotsByMargin).toBe(16)
    expect(r.recommendedLots).toBe(16)
    expect(r.limitedByMargin).toBe(true)
  })

  it('Short sizing mirrors long', () => {
    const r = PositionSizing.calculate({
      deposit: d(1_000_000), riskPercent: d('0.02'), direction: 'SHORT',
      entry: d(90_000),
      stop: d(91_000), // stop above entry = loss side for a short
      spec: siSpec, commission: noFees,
    })
    expect(r.recommendedLots).toBe(20)
  })

  it('Stop on the wrong side throws', () => {
    expectCalculationError(
      () =>
        PositionSizing.calculate({
          deposit: d(1_000_000), riskPercent: d('0.02'), direction: 'LONG',
          entry: d(90_000),
          stop: d(91_000), // above entry: a long does not lose here
          spec: siSpec, commission: noFees,
        }),
      'stopOnWrongSide',
    )
  })

  it('A spec without an exchange fee takes it as 0 (Kotlin default)', () => {
    expectDec(CommissionModel.roundTripPerLot(CommissionModel.fromSpec(siSpec, d('1.5'))), 3)
    const withFee: ContractSpec = { ...siSpec, exchangeFeePerSide: d(2) }
    expectDec(CommissionModel.roundTripPerLot(CommissionModel.fromSpec(withFee, d('1.5'))), 7)
  })
})

/** Brent-like: 0.01 step worth 7.5 money, margin 10,000, 2.5 per side on the exchange. */
const brSpec: ContractSpec = {
  symbol: 'BR', minStep: d('0.01'), stepPrice: d('7.5'), initialMargin: d(10_000), exchangeFeePerSide: d('2.5'),
}
const brFees = CommissionModel.fromSpec(brSpec, d(0))

describe('InverseSizing.riskForLots', () => {
  it('Prices the loss of the lots at the stop, commission included', () => {
    const r = InverseSizing.riskForLots({
      deposit: d(1_000_000), direction: 'LONG', entry: d('80.00'), stop: d('79.50'), lots: 4, spec: brSpec, commission: brFees,
    })
    // 50 ticks * 7.5 = 375 + round trip 5 = 380 per lot; 4 lots = 1520.
    expectDec(r.riskPerLot, 380)
    expectDec(r.totalRisk, 1520)
    expect(r.lotsByMargin).toBe(100)
    expect(r.exceedsMargin).toBe(false)
  })

  it('Is the inverse of the sizing: the sized lots risk what the sizing said', () => {
    const sized = PositionSizing.calculate({
      deposit: d(1_000_000), riskPercent: d('0.02'), direction: 'SHORT', entry: d(90_000), stop: d(91_000), spec: siSpec, commission: noFees,
    })
    const r = InverseSizing.riskForLots({
      deposit: d(1_000_000), direction: 'SHORT', entry: d(90_000), stop: d(91_000), lots: sized.recommendedLots, spec: siSpec, commission: noFees,
    })
    expectDec(r.totalRisk, sized.totalRisk)
  })

  it('Flags lots whose margin the deposit cannot cover, and still prices them', () => {
    const r = InverseSizing.riskForLots({
      deposit: d(50_000), direction: 'LONG', entry: d(90_000), stop: d(89_900), lots: 4, spec: siSpec, commission: noFees,
    })
    expect(r.lotsByMargin).toBe(3)
    expect(r.exceedsMargin).toBe(true)
    expectDec(r.totalRisk, 400)
  })

  it('Rejects a stop on the wrong side and lots that are not a positive whole number', () => {
    const base = { deposit: d(1_000_000), direction: 'LONG' as const, entry: d(90_000), spec: siSpec, commission: noFees }
    expectCalculationError(() => InverseSizing.riskForLots({ ...base, stop: d(90_000), lots: 1 }), 'stopOnWrongSide')
    expectCalculationError(() => InverseSizing.riskForLots({ ...base, stop: d(89_000), lots: 0 }), 'invalidInput')
    expectCalculationError(() => InverseSizing.riskForLots({ ...base, stop: d(89_000), lots: 1.5 }), 'invalidInput')
    expectCalculationError(() => InverseSizing.riskForLots({ ...base, deposit: d(0), stop: d(89_000), lots: 1 }), 'nonPositiveDeposit')
  })
})

describe('InverseSizing.stopForRisk', () => {
  it('Places a long stop at the farthest whole tick within the risk', () => {
    const r = InverseSizing.stopForRisk({
      deposit: d(1_000_000), riskPercent: d('0.01'), direction: 'LONG', entry: d('80.00'), lots: 3, spec: brSpec, commission: brFees,
    })
    // 10,000 / 3 = 3333.33 per lot - 5 commission = 3328.33 / 7.5 = 443.77 -> 443 ticks = 4.43.
    expect(r.adverseTicks).toBe(443)
    expectDec(r.stop, '75.57')
    expectDec(r.riskPerLot, '3327.5')
    expectDec(r.totalRisk, '9982.5')
    expect(r.totalRisk.lte(10_000)).toBe(true)
    expect(r.exceedsMargin).toBe(false)
  })

  it('Places a short stop above the entry', () => {
    const r = InverseSizing.stopForRisk({
      deposit: d(1_000_000), riskPercent: d('0.02'), direction: 'SHORT', entry: d(90_000), lots: 20, spec: siSpec, commission: noFees,
    })
    // 20,000 / 20 = 1000 per lot = 1000 ticks.
    expectDec(r.stop, 91_000)
    expectDec(r.totalRisk, 20_000)
  })

  it('Round-trips with the sizing: the stop it finds sizes back to the same lots', () => {
    const r = InverseSizing.stopForRisk({
      deposit: d(1_000_000), riskPercent: d('0.01'), direction: 'LONG', entry: d('80.00'), lots: 3, spec: brSpec, commission: brFees,
    })
    const sized = PositionSizing.calculate({
      deposit: d(1_000_000), riskPercent: d('0.01'), direction: 'LONG', entry: d('80.00'), stop: r.stop, spec: brSpec, commission: brFees,
    })
    expect(sized.recommendedLots).toBe(3)
  })

  it('Keeps an off-grid entry\'s offset', () => {
    const r = InverseSizing.stopForRisk({
      deposit: d(100_000), riskPercent: d('0.01'), direction: 'LONG', entry: d('80.005'), lots: 1, spec: brSpec, commission: brFees,
    })
    // 1000 - 5 = 995 / 7.5 = 132.67 -> 132 ticks = 1.32.
    expectDec(r.stop, '78.685')
  })

  it('Has no stop when the risk does not cover one tick past the commission', () => {
    expectCalculationError(
      () => InverseSizing.stopForRisk({
        deposit: d(10_000), riskPercent: d('0.01'), direction: 'LONG', entry: d('80.00'), lots: 10, spec: brSpec, commission: brFees,
      }),
      'noSolution',
    )
  })

  it('Refuses a long stop at or below zero', () => {
    expectCalculationError(
      () => InverseSizing.stopForRisk({
        deposit: d(1_000_000), riskPercent: d('0.5'), direction: 'LONG', entry: d(100), lots: 1, spec: siSpec, commission: noFees,
      }),
      'invalidInput',
    )
  })

  it('Flags lots over the margin', () => {
    const r = InverseSizing.stopForRisk({
      deposit: d(50_000), riskPercent: d('0.02'), direction: 'LONG', entry: d(90_000), lots: 4, spec: siSpec, commission: noFees,
    })
    expect(r.exceedsMargin).toBe(true)
    expectDec(r.stop, 89_750)
  })
})
