import { describe, expect, it } from 'vitest'
import { Temporal } from 'temporal-polyfill'
import type { BondCashFlow } from './BondCashFlow'
import { days, settlement } from './BondFixtures'
import { type AnalyticsPosition, PortfolioAnalytics } from './PortfolioAnalytics'
import { PortfolioTax, type TaxAccount } from './PortfolioTax'
import { d } from '../decimal'
import { expectDec } from '../../test/support'

const coupon = (day: number, amount: number): BondCashFlow => ({ date: days(day), amount: d(amount), kind: 'COUPON' })
const principal = (day: number, amount: number): BondCashFlow => ({ date: days(day), amount: d(amount), kind: 'PRINCIPAL' })

function position(init: Partial<AnalyticsPosition> = {}): AnalyticsPosition {
  return {
    symbol: 'B1', name: 'B1', quantity: 10,
    flows: [coupon(365, 100), principal(365, 1000)],
    faceValue: d(1000), marketPricePercent: d(95), accruedInterest: d(0),
    purchasePrice: d(900), purchaseDate: days(-30),
    categoryKey: 'corporate', currencyCode: 'RUB', issuerID: 'I1', issuerName: 'I1',
    isGovernment: false, isFloating: false, offerDate: null, buybackPrice: null,
    ...init,
  }
}

const tax = (positions: AnalyticsPosition[], account: TaxAccount = 'BROKERAGE', rate = '0.13') =>
  PortfolioTax.calculate({
    metrics: positions.map((p) => PortfolioAnalytics.metrics(p, settlement)),
    settings: { account, rate: d(rate) },
    now: settlement,
  })

describe('PortfolioTax', () => {
  it('taxes coupons and the gain at redemption on a brokerage account', () => {
    const t = tax([position()])
    expectDec(t.coupons, '1000') // 10 × 100
    expectDec(t.priceResult, '1000') // 10 × (1000 − 900)
    expectDec(t.couponTax, '130')
    expectDec(t.priceTax, '130')
    expectDec(t.totalTax, '260')
    expectDec(t.netIncome, '1740')
    // After tax at today's 950: (100 × 0.87 + 1000 − 13) / 950 − 1
    expect(t.netYield).toBeCloseTo((87 + 1000 - 13) / 950 - 1, 6)
  })

  it('a perpetual taxes its coupons only: no face back, so no loss of the cost', () => {
    const result = tax([position({ flows: [coupon(180, 50), coupon(365, 50)] })])
    expectDec(result.priceResult, '0')
    expectDec(result.totalTax, '130') // 13 % of 1000 in coupons
    expect(result.positions[0].netYield).toBeNull()
  })

  it('the 15 % rate', () => {
    expectDec(tax([position()], 'BROKERAGE', '0.15').totalTax, '300')
  })

  it('a loss at redemption lowers the tax on coupons, never below zero', () => {
    const t = tax([position({ purchasePrice: d(1050) })])
    expectDec(t.priceResult, '-500')
    expectDec(t.totalTax, '65') // (1000 − 500) × 13 %
    expectDec(t.priceTax, '-65')
    const deep = tax([position({ purchasePrice: d(1200) })])
    expectDec(deep.totalTax, '0')
  })

  it('IIS-B and IIS-3 are exempt; IIS-A is taxed and has no ЛДВ', () => {
    expectDec(tax([position()], 'IIS_B').totalTax, '0')
    expectDec(tax([position()], 'IIS_3').totalTax, '0')
    const old = position({ purchaseDate: days(-4 * 365) })
    expectDec(tax([old], 'IIS_A').totalTax, '260')
    expect(tax([old], 'IIS_A').positions[0].ldvApplies).toBe(false)
  })

  it('ЛДВ frees the gain once three years are held by redemption', () => {
    const held = position({ purchaseDate: days(-3 * 365) }) // three years reached before day 365
    const t = tax([held])
    expect(t.positions[0].ldvApplies).toBe(true)
    expectDec(t.ldvExemptGain, '1000')
    expectDec(t.ldvSaving, '130')
    expectDec(t.totalTax, '130') // coupons only
    // Not yet: redemption comes before the three years.
    expect(tax([position({ purchaseDate: days(-365) })]).positions[0].ldvApplies).toBe(false)
    // Bought before 2014: no ЛДВ.
    const ancient = position({ purchaseDate: Temporal.Instant.from('2013-06-01T00:00:00Z'), flows: [principal(365, 1000)] })
    expect(tax([ancient]).positions[0].ldvApplies).toBe(false)
  })

  it('ЛДВ never hides a loss: it still offsets coupons', () => {
    const t = tax([position({ purchaseDate: days(-4 * 365), purchasePrice: d(1050) })])
    expectDec(t.totalTax, '65')
  })

  it('without a price paid, the cost is today’s price', () => {
    const t = tax([position({ purchasePrice: null })])
    expect(t.positions[0].costIsAssumed).toBe(true)
    expectDec(t.priceResult, '500') // 10 × (1000 − 950)
  })

  it('the three-year date is a calendar date in Moscow', () => {
    const bought = Temporal.Instant.from('2024-02-29T09:00:00Z')
    expect(PortfolioTax.ldvDate(bought).toZonedDateTimeISO('Europe/Moscow').toPlainDate().toString()).toBe('2027-02-28')
  })
})
