// Port of Android's `BondPlanningTest`: BondTax, BondSizing, BondLadder and Reinvestment together.
import { Temporal } from 'temporal-polyfill'
import type { BondCashFlow } from './BondCashFlow'
import { days, settlement } from './BondFixtures'
import { type BondHolding, BondLadder } from './BondLadder'
import { BondSizing } from './BondSizing'
import { BondTax } from './BondTax'
import { BondReinvestment, Reinvestment } from './Reinvestment'
import { d } from '../decimal'
import { expectApprox, expectCalculationError, expectDec } from '../../test/support'

const coupon = (date: Temporal.Instant, amount: number | string, isEstimated = false): BondCashFlow => ({
  date,
  amount: d(amount),
  kind: 'COUPON',
  isEstimated,
})
const principal = (date: Temporal.Instant, amount: number): BondCashFlow => ({ date, amount: d(amount), kind: 'PRINCIPAL' })

describe('BondPlanning', () => {
  // Tax & deposit comparison

  it('Net holding result taxes coupons and the principal gain', () => {
    const flows = [coupon(days(365), 50), principal(days(365), 1000)]
    const result = BondTax.holdingResult({ purchaseDirtyPrice: d(950), flows, settlement, taxRate: d('0.13') })
    // Gross = 1050 - 950 = 100; taxable = 50 coupon + 50 gain; tax = 13.
    expectDec(result.grossIncome, 100)
    expectDec(result.tax, 13)
    expectDec(result.netIncome, 87)
    expectApprox(result.netAnnualYield, '0.0915789', '0.000001')
  })

  it('A negative principal gain is not taxed', () => {
    const flows = [coupon(days(365), 50), principal(days(365), 1000)]
    const result = BondTax.holdingResult({ purchaseDirtyPrice: d(1050), flows, settlement, taxRate: d('0.13') })
    // Only the coupon is taxed: 50 * 13% = 6.5.
    expectDec(result.tax, '6.5')
    expectDec(result.netIncome, '-6.5')
  })

  it('Purchase commission increases the cost basis', () => {
    const flows = [principal(days(365), 1000)]
    const result = BondTax.holdingResult({
      purchaseDirtyPrice: d(950), purchaseCommission: d(50), flows, settlement, taxRate: d('0.13'),
    })
    expectDec(result.grossIncome, 0)
    expectDec(result.tax, 0)
  })

  it('Advantage over a deposit is a plain spread', () => {
    const spread = BondTax.advantageOverDeposit(d('0.0915789'), d('0.08'))
    expectApprox(spread, '0.0115789', '0.0000001')
  })

  // Sizing

  it('Budget sizing floors by dirty price plus percent commission', () => {
    const result = BondSizing.calculate(d(100_000), d('1017.7'), d('0.003'))
    // Cost per bond = 1017.7 * 1.003 = 1020.7531 -> 97 bonds.
    expectDec(result.costPerBond, '1020.7531')
    expect(result.quantity).toBe(97)
    expectDec(result.totalCost, '99013.0507')
    expectDec(result.remainingBudget, '986.9493')
  })

  it('Sizing validates inputs', () => {
    expectCalculationError(() => BondSizing.calculate(d(0), d(1000)), 'nonPositiveDeposit')
    expectCalculationError(() => BondSizing.calculate(d(1000), d(0)))
  })

  // Ladder

  it('Ladder calendar merges holdings by payment date', () => {
    const bondA: BondHolding = { name: 'A', quantity: 10, flows: [coupon(days(30), 30), principal(days(400), 1000)] }
    const bondB: BondHolding = { name: 'B', quantity: 5, flows: [coupon(days(30), 40)] }
    const calendar = BondLadder.calendar([bondA, bondB], settlement)
    expect(calendar.length).toBe(2)
    expect(calendar[0].date.equals(days(30))).toBe(true)
    expectDec(calendar[0].amount, 500) // 10*30 + 5*40
    expect(calendar[0].sources).toEqual(['A', 'B'])
    expectDec(calendar[1].amount, 10_000)
    expect(calendar[1].sources).toEqual(['A'])
  })

  it('Weekend payouts shift to the next business day and merge there', () => {
    const moscow = 'Europe/Moscow'
    const mskDay = (year: number, month: number, day: number) =>
      Temporal.PlainDate.from({ year, month, day }).toZonedDateTime(moscow).toInstant()
    // 2026-07-05 is a Sunday, 2026-07-06 the following Monday.
    const sundayBond: BondHolding = { name: 'Воскресная', quantity: 10, flows: [coupon(mskDay(2026, 7, 5), 10)] }
    const mondayBond: BondHolding = { name: 'Понедельничная', quantity: 1, flows: [coupon(mskDay(2026, 7, 6), 50)] }

    // "Now" is Sunday midday: the Sunday-dated coupon actually pays on Monday, so it must stay
    // in the calendar, merged with Monday's.
    const now = mskDay(2026, 7, 5).add({ hours: 12 })
    const payments = BondLadder.calendar([sundayBond, mondayBond], now, moscow)
    expect(payments.length).toBe(1)
    expect(payments[0].date.equals(mskDay(2026, 7, 6))).toBe(true)
    expectDec(payments[0].amount, 150)
    expect(payments[0].sources).toEqual(['Воскресная', 'Понедельничная'])

    // Without the shift the Sunday coupon would be silently dropped.
    const unshifted = BondLadder.calendar([sundayBond, mondayBond], now)
    expect(unshifted.length).toBe(1)
    expectDec(unshifted[0].amount, 50)
  })

  it('Payments split coupon and principal money, and carry the estimate flag', () => {
    const amortizing: BondHolding = {
      name: 'Амортизируемая',
      quantity: 100,
      flows: [coupon(days(370), '13.71', true), principal(days(370), 100)],
    }
    const payments = BondLadder.calendar([amortizing], settlement)
    expect(payments.length).toBe(1)
    expectDec(payments[0].couponAmount, 1371)
    expectDec(payments[0].principalAmount, 10_000)
    expectDec(payments[0].amount, 11_371)
    expect(payments[0].isEstimated).toBe(true)
  })

  it('Ladder calendar drops payments on or before the start date', () => {
    const bond: BondHolding = { name: 'A', quantity: 1, flows: [coupon(settlement, 30), coupon(days(-5), 30)] }
    expect(BondLadder.calendar([bond], settlement)).toEqual([])
  })

  it('Even allocation splits the budget per rung', () => {
    // Each rung gets 100,000.
    expect(BondLadder.evenAllocation(d(300_000), [d(1000), d(1500), d(2000)])).toEqual([100, 66, 50])
  })

  it('Even allocation validates costs', () => {
    expectCalculationError(() => BondLadder.evenAllocation(d(1000), []))
    expectCalculationError(() => BondLadder.evenAllocation(d(1000), [d(100), d(0)]))
  })

  // Reinvestment into the same bond

  it('Coupons buy more bonds, later payouts scale with the grown position', () => {
    // 10 bonds at 1000: the 100-per-bond coupon at 6 months buys 1 more bond; at maturity 11
    // bonds pay coupon + principal.
    const flows = [coupon(days(182), 100), coupon(days(365), 100), principal(days(365), 1000)]
    const result = BondReinvestment.simulate({ quantity: 10, dirtyPrice: d(1000), flows, settlement })
    expectDec(result.initialInvestment, 10_000)
    expect(result.finalQuantity).toBe(11)
    expect(result.purchasedQuantity).toBe(1)
    expectDec(result.finalCapital, 12_100) // 11 × (100 + 1000)
    expectDec(result.finalCapitalWithoutReinvestment, 12_000)
    // 10,000 -> 12,100 over exactly one year.
    expectApprox(result.effectiveAnnualYield, '0.21', '0.000001')
  })

  it('A coupon smaller than the price just piles up as cash', () => {
    const flows = [coupon(days(182), 50), coupon(days(365), 50), principal(days(365), 1000)]
    const result = BondReinvestment.simulate({ quantity: 1, dirtyPrice: d(950), flows, settlement })
    expect(result.finalQuantity).toBe(1)
    expectDec(result.finalCapital, 1100)
    expectDec(result.finalCapital, result.finalCapitalWithoutReinvestment)
  })

  it('Reinvestment simulation validates its inputs', () => {
    const flows = [principal(days(365), 1000)]
    expectCalculationError(() => BondReinvestment.simulate({ quantity: 0, dirtyPrice: d(1000), flows, settlement }))
    expectCalculationError(() => BondReinvestment.simulate({ quantity: 1, dirtyPrice: d(0), flows, settlement }))
    expectCalculationError(() => BondReinvestment.simulate({ quantity: 1, dirtyPrice: d(1000), flows: [], settlement }))
  })

  // Compound interest

  it('Compound future value is exact decimal', () => {
    expectDec(Reinvestment.futureValue(d(100_000), d('0.1'), 5), 161_051)
  })

  it('Annual-rate convenience compounds per period', () => {
    // (1 + 0.08)^2 = 1.1664.
    const value = Reinvestment.futureValue({ principal: d(100_000), annualRate: d('0.16'), compoundingsPerYear: 2, years: 1 })
    expectDec(value, 116_640)
  })

  it('Zero periods returns the principal unchanged', () => {
    expectDec(Reinvestment.futureValue(d(500), d('0.1'), 0), 500)
  })
})
