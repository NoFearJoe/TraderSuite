import { Averaging } from './Averaging'
import { CommissionModel } from './CommissionModel'
import type { ContractSpec } from './ContractSpec'
import { d, over } from './decimal'
import { expectDec } from '../test/support'

const siSpec: ContractSpec = { symbol: 'Si-3.25', minStep: d(1), stepPrice: d(1), initialMargin: d(15_000) }
const noFees = CommissionModel.of(d(0), d(0))

describe('Averaging', () => {
  it('Adds lots within the per-position budget', () => {
    const r = Averaging.calculate({
      deposit: d(1_000_000), riskPercentPerPosition: d('0.02'), direction: 'LONG',
      existing: [{ entry: d(90_000), lots: 10 }],
      newEntry: d(89_000),
      newStop: d(88_500),
      spec: siSpec,
      commission: noFees,
    })
    // 2 legs => budget = 1,000,000 * 0.02 * 2 = 40,000.
    // Existing loss at 88,500 = 1500 * 10 = 15,000 -> remaining 25,000.
    // riskPerNewLot = 500 -> 50 lots (margin allows 56, so risk binds).
    expectDec(r.riskBudget, 40_000)
    expectDec(r.existingRisk, 15_000)
    expect(r.newLots).toBe(50)
    expect(r.totalLots).toBe(60)
    expect(r.limitedByMargin).toBe(false)
    expect(r.canAdd).toBe(true)
    // Total risk at the common stop equals the full budget.
    expectDec(r.totalRiskAtStop, 40_000)
    // Weighted average = (90000*10 + 89000*50) / 60.
    expectDec(r.newAveragePrice, over(d('5350000'), d(60)))
  })

  it('A leg in profit at the stop frees budget (averaging up)', () => {
    const r = Averaging.calculate({
      deposit: d(1_000_000), riskPercentPerPosition: d('0.02'), direction: 'LONG',
      existing: [{ entry: d(88_000), lots: 10 }],
      newEntry: d(89_000),
      newStop: d(88_500), // existing leg is +500 ticks here
      spec: siSpec,
      commission: noFees,
    })
    // Existing "risk" is negative (-5,000): it's in profit at the stop.
    expectDec(r.existingRisk, -5_000)
    // remaining = 40,000 + 5,000 = 45,000 -> riskPerNewLot 500 -> 90 lots by risk,
    // but free margin allows floor((1,000,000 - 150,000)/15,000) = 56.
    expect(r.newLots).toBe(56)
    expect(r.limitedByMargin).toBe(true)
  })

  it('Budget already exhausted - cannot add', () => {
    const r = Averaging.calculate({
      deposit: d(1_000_000), riskPercentPerPosition: d('0.02'), direction: 'LONG',
      existing: [{ entry: d(90_000), lots: 100 }],
      newEntry: d(89_000),
      newStop: d(88_500),
      spec: siSpec,
      commission: noFees,
    })
    // Existing loss = 1500 * 100 = 150,000 > budget 40,000.
    expect(r.canAdd).toBe(false)
    expect(r.newLots).toBe(0)
    expectDec(r.newAveragePrice, 90_000)
  })

  it('Breakeven shifts by commission', () => {
    const r = Averaging.calculate({
      deposit: d(1_000_000), riskPercentPerPosition: d('0.02'), direction: 'LONG',
      existing: [{ entry: d(90_000), lots: 10 }],
      newEntry: d(90_000),
      newStop: d(89_000),
      spec: siSpec,
      commission: CommissionModel.of(d('2.5'), d('2.5')),
    })
    // Average = 90,000; round-trip per lot = (2.5+2.5)*2 = 10; stepPrice 1, minStep 1
    // -> breakeven = 90,000 + 10 = 90,010 (a long must clear fees above average).
    expectDec(r.newAveragePrice, 90_000)
    expectDec(r.breakeven, 90_010)
  })
})
