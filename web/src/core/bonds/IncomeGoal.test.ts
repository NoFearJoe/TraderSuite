import { describe, expect, it } from 'vitest'
import { Temporal } from 'temporal-polyfill'
import type { LadderPayment } from './BondLadder'
import { IncomeGoal } from './IncomeGoal'
import { d, ZERO } from '../decimal'
import { expectCalculationError, expectDec } from '../../test/support'

const ZONE = 'Europe/Moscow'
const NOW = Temporal.Instant.from('2026-12-06T09:00:00Z')
const on = (date: string) => Temporal.PlainDate.from(date).toZonedDateTime({ timeZone: ZONE }).toInstant()

function payment(date: string, coupons: number, principal = 0, isEstimated = false): LadderPayment {
  return {
    date: on(date),
    amount: d(coupons + principal),
    couponAmount: d(coupons),
    principalAmount: d(principal),
    sources: ['B'],
    isEstimated,
  }
}

describe('IncomeGoal', () => {
  const payments = [
    payment('2026-12-20', 1200),
    payment('2027-03-20', 1200, 50_000), // principal is capital, not income
    payment('2027-06-20', 1200, 0, true),
    payment('2027-09-20', 1200),
    payment('2027-12-20', 1200), // the 13th month: outside the year
  ]

  it('spreads the coming year of coupons over months against the goal', () => {
    const r = IncomeGoal.calculate({ payments, target: d(500), couponTaxRate: ZERO, currentYield: 0.12, now: NOW, zone: ZONE })
    expect(r.months.map((m) => m.month.toString())[0]).toBe('2026-12')
    expect(r.months).toHaveLength(12)
    expectDec(r.averageMonthly, '400') // 4 × 1200 / 12
    expect(r.progress).toBeCloseTo(0.8, 9)
    expectDec(r.shortfall, '100')
    expectDec(r.extraCapital, '10000') // 100 × 12 / 0.12
    expect(r.monthsBelowGoal).toBe(8)
    expect(r.months.find((m) => m.month.toString() === '2027-06')?.isEstimated).toBe(true)
  })

  it('counts coupons after tax, and the extra capital at the after-tax yield', () => {
    const r = IncomeGoal.calculate({ payments, target: d(500), couponTaxRate: d('0.13'), currentYield: 0.12, now: NOW, zone: ZONE })
    expectDec(r.averageMonthly, '348') // 400 × 0.87
    expect(r.extraCapital?.toNumber()).toBeCloseTo(152 * 12 / (0.12 * 0.87), 6)
  })

  it('a met goal needs nothing more; an unknown yield gives no estimate', () => {
    expectDec(IncomeGoal.calculate({ payments, target: d(300), couponTaxRate: ZERO, currentYield: null, now: NOW, zone: ZONE }).extraCapital, '0')
    expect(IncomeGoal.calculate({ payments, target: d(500), couponTaxRate: ZERO, currentYield: null, now: NOW, zone: ZONE }).extraCapital).toBeNull()
    expectCalculationError(() => IncomeGoal.calculate({ payments, target: ZERO, couponTaxRate: ZERO, currentYield: 0.1, now: NOW, zone: ZONE }))
  })
})
