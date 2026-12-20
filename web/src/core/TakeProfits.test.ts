import { TakeProfits, type TakeProfitTarget } from './TakeProfits'
import { d } from './decimal'
import { expectDec } from '../test/support'

const target = (price: string | number, lots: number | null = null): TakeProfitTarget => ({ price: d(price), lots })

const plan = (args: { direction?: 'LONG' | 'SHORT'; entry?: string | number; lots?: number; targets: TakeProfitTarget[] }) =>
  TakeProfits.plan({
    direction: args.direction ?? 'LONG',
    entry: d(args.entry ?? 100),
    lots: args.lots ?? 4,
    targets: args.targets,
    minStep: d('0.5'),
    stepPrice: d(5),
    commissionRoundTripPerLot: d(4),
  })

describe('TakeProfits.allocate', () => {
  it('splits the position evenly between blank levels, the first ones taking the remainder', () => {
    expect(TakeProfits.allocate([target(1), target(2), target(3)], 7)).toEqual([3, 2, 2])
    expect(TakeProfits.allocate([target(1), target(2)], 1)).toEqual([1, 0])
  })

  it('keeps typed lots and shares only what remains', () => {
    expect(TakeProfits.allocate([target(1, 5), target(2), target(3)], 9)).toEqual([5, 2, 2])
    expect(TakeProfits.allocate([target(1, 2), target(2, 1)], 5)).toEqual([2, 1])
  })

  it('refuses typed lots beyond the position', () => {
    expect(TakeProfits.allocate([target(1, 3), target(2, 2)], 4)).toBeNull()
    expect(TakeProfits.allocate([target(1, -1)], 4)).toBeNull()
  })
})

describe('TakeProfits.plan', () => {
  it('long: each level makes its ticks times step price, minus round-trip commission per lot', () => {
    // 110: 20 ticks * 5 = 100 - 4 = 96 per lot * 2 = 192; 120: 40 ticks * 5 = 200 - 4 = 196 * 2 = 392.
    const outcome = plan({ targets: [target(110), target(120)] })
    if (outcome.kind !== 'plan') throw new Error(outcome.kind)
    expect(outcome.plan.legs.map((it) => it.lots)).toEqual([2, 2])
    expectDec(outcome.plan.legs[0].profit, 192)
    expectDec(outcome.plan.legs[1].profit, 392)
    expectDec(outcome.plan.totalProfit, 584)
    expect(outcome.plan.assignedLots).toBe(4)
    expect(outcome.plan.unassignedLots).toBe(0)
  })

  it('short profits below the entry', () => {
    const outcome = plan({ direction: 'SHORT', lots: 1, targets: [target(90)] })
    if (outcome.kind !== 'plan') throw new Error(outcome.kind)
    expectDec(outcome.plan.totalProfit, 96)
  })

  it('typed lots short of the position leave lots without a level', () => {
    const outcome = plan({ targets: [target(110, 1)] })
    if (outcome.kind !== 'plan') throw new Error(outcome.kind)
    expect(outcome.plan.unassignedLots).toBe(3)
    expectDec(outcome.plan.totalProfit, 96)
  })

  it('a level without lots makes nothing and pays no commission', () => {
    const outcome = plan({ lots: 1, targets: [target(110), target(120)] })
    if (outcome.kind !== 'plan') throw new Error(outcome.kind)
    expectDec(outcome.plan.legs[1].profit, 0)
  })

  it('works from an average entry off the tick grid', () => {
    // (101 - 100.25) / 0.5 = 1.5 ticks * 5 = 7.5 - 4 = 3.5 per lot.
    const outcome = plan({ entry: '100.25', lots: 2, targets: [target(101)] })
    if (outcome.kind !== 'plan') throw new Error(outcome.kind)
    expectDec(outcome.plan.totalProfit, 7)
  })

  it('rejects a level at or behind the entry, naming it', () => {
    expect(plan({ targets: [target(110), target(100)] })).toEqual({ kind: 'invalid', problem: { kind: 'wrongSide', index: 1 } })
    expect(plan({ direction: 'SHORT', targets: [target(101)] })).toEqual({ kind: 'invalid', problem: { kind: 'wrongSide', index: 0 } })
  })

  it('rejects typed lots beyond the position', () => {
    expect(plan({ lots: 2, targets: [target(110, 3)] })).toEqual({ kind: 'invalid', problem: { kind: 'tooManyLots' } })
  })

  it('reward to risk divides by a positive risk only', () => {
    expectDec(TakeProfits.rewardToRisk(d(300), d(150)) as never, 2)
    expect(TakeProfits.rewardToRisk(d(300), d(0))).toBeNull()
  })
})
