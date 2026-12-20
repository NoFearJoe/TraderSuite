import { describe, expect, it } from 'vitest'
import type { BondCashFlow } from './BondCashFlow'
import { days, settlement } from './BondFixtures'
import { type AnalyticsPosition, PortfolioAnalytics, issuerKeyOf } from './PortfolioAnalytics'
import { d } from '../decimal'
import { expectDec } from '../../test/support'

const coupon = (day: number, amount: number | string, isEstimated = false): BondCashFlow =>
  ({ date: days(day), amount: d(amount), kind: 'COUPON', isEstimated })
const principal = (day: number, amount: number | string): BondCashFlow => ({ date: days(day), amount: d(amount), kind: 'PRINCIPAL' })

function position(init: Partial<AnalyticsPosition> = {}): AnalyticsPosition {
  return {
    symbol: 'B1',
    name: 'Bond 1',
    quantity: 10,
    flows: [principal(365, 1000)],
    faceValue: d(1000),
    marketPricePercent: d(90),
    accruedInterest: d(0),
    purchasePrice: null,
    purchaseDate: days(-30),
    categoryKey: 'corporate',
    currencyCode: 'RUB',
    issuerID: 'I1',
    issuerName: 'Issuer 1',
    isGovernment: false,
    isFloating: false,
    offerDate: null,
    buybackPrice: null,
    ...init,
  }
}

const metricsOf = (p: AnalyticsPosition) => PortfolioAnalytics.metrics(p, settlement)

describe('PortfolioAnalytics.metrics', () => {
  it('values a zero-coupon bond at the market and solves its yield and duration', () => {
    const m = metricsOf(position())
    expectDec(m.dirtyPrice, '900')
    expectDec(m.value, '9000')
    expect(m.priceSource).toBe('MARKET')
    expect(m.yield).toBeCloseTo(1000 / 900 - 1, 6)
    expect(m.macaulayYears).toBeCloseTo(1, 6)
    expect(m.modifiedDuration).toBeCloseTo(1 / (1000 / 900), 6)
    expect(m.cost).toBeNull()
    expect(m.isAmortizing).toBe(false)
  })

  it('adds the accrued coupon to the market price', () => {
    const m = metricsOf(position({ flows: [coupon(180, 50), principal(365, 1000)], accruedInterest: d('12.5') }))
    expectDec(m.dirtyPrice, '912.5')
    expect(m.currentYield).toBeCloseTo(50 / 900, 9)
  })

  it('falls back to the price paid, then to the face, when the market has no price', () => {
    const paid = metricsOf(position({ marketPricePercent: null, purchasePrice: d(950) }))
    expectDec(paid.dirtyPrice, '950')
    expect(paid.priceSource).toBe('PURCHASE')
    expectDec(paid.cost, '9500')
    const face = metricsOf(position({ marketPricePercent: null }))
    expectDec(face.dirtyPrice, '1000')
    expect(face.priceSource).toBe('FACE')
  })

  it('prices a currency bond on the schedule money, not the face currency', () => {
    // MOEX pays a USD bond's flows in rubles: 1000 USD of face is 90 000 ₽ in the schedule.
    const m = metricsOf(position({ flows: [principal(365, 90_000)], marketPricePercent: d(95), accruedInterest: d(900) }))
    expectDec(m.dirtyPrice, '86400') // 95 % of 90 000 + the НКД in rubles
  })

  it('values a bond with a put offer to the offer, the buyback in percent of face', () => {
    const p = position({
      flows: [coupon(365, 100), coupon(730, 100), principal(730, 1000)],
      offerDate: days(365),
      buybackPrice: d(100),
      marketPricePercent: d(100),
    })
    const m = metricsOf(p)
    expect(m.toOffer).toBe(true)
    expect(m.horizonDate?.equals(days(365))).toBe(true)
    expect(m.horizonFlows.map((f) => f.amount.toString())).toEqual(['100', '1000'])
    expect(m.yield).toBeCloseTo(0.1, 6)
  })

  it('an offer after the last flow changes nothing', () => {
    const m = metricsOf(position({ offerDate: days(800), buybackPrice: d(100) }))
    expect(m.toOffer).toBe(false)
  })

  it('a perpetual (coupons only, no face back) has no yield, duration or horizon date', () => {
    const m = metricsOf(position({ flows: [coupon(180, 50), coupon(365, 50)] }))
    expect(m.redeems).toBe(false)
    expect(m.yield).toBeNull()
    expect(m.macaulayYears).toBeNull()
    expect(m.horizonDate).toBeNull()
    expect(m.currentYield).toBeCloseTo(100 / 900, 9)
    // It drops out of the averages instead of dragging them down.
    const fixed = metricsOf(position({ symbol: 'F', flows: [principal(365, 1000)] }))
    const summary = PortfolioAnalytics.summary([m, fixed], settlement)
    expect(summary.yield).toBeCloseTo(fixed.yield ?? 0, 9)
    // A default recovers a share of its face.
    expectDec(PortfolioAnalytics.issuerDefault([m], 'I1', 0.5).recovered, '5000')
  })

  it('flags amortizing and estimated schedules', () => {
    const m = metricsOf(position({ flows: [coupon(100, 30, true), principal(180, 500), principal(365, 500)] }))
    expect(m.isAmortizing).toBe(true)
    expect(m.isEstimated).toBe(true)
  })
})

describe('PortfolioAnalytics.summary and breakdowns', () => {
  const a = metricsOf(position({ symbol: 'A', name: 'A', marketPricePercent: d(90) })) // 9000
  const b = metricsOf(position({
    symbol: 'B', name: 'B', issuerID: 'I2', issuerName: 'Issuer 2', quantity: 1, marketPricePercent: d(100),
    flows: [coupon(365, 100), principal(365, 1000)], isFloating: true, categoryKey: 'government', isGovernment: true,
    purchasePrice: d(980),
  })) // 1000

  it('weights the averages by value', () => {
    const s = PortfolioAnalytics.summary([a, b], settlement)
    expectDec(s.value, '10000')
    expectDec(s.cost, '980')
    expectDec(s.unrealizedGain, '20') // only B has a price paid: 1000 − 980
    expect(s.yield).toBeCloseTo(0.9 * (1000 / 900 - 1) + 0.1 * 0.1, 6)
    expect(s.floatingShare).toBeCloseTo(0.1, 9)
    expect(s.yearsToRedemption).toBeCloseTo(1, 6)
    expect(s.isEstimated).toBe(false)
  })

  it('groups the value by a key, largest first', () => {
    const slices = PortfolioAnalytics.breakdown([b, a], (m) => m.position.categoryKey)
    expect(slices.map((s) => [s.key, s.share])).toEqual([['corporate', 0.9], ['government', 0.1]])
  })

  it('measures issuer concentration and flags non-government issuers over the threshold', () => {
    const c = PortfolioAnalytics.concentration([a, b], 0.15)
    expect(c.topShare).toBeCloseTo(0.9, 9)
    expect(c.herfindahl).toBeCloseTo(0.82, 9)
    expect(c.effectiveIssuers).toBeCloseTo(1 / 0.82, 9)
    expect(c.overweight).toEqual(['I1'])
    expect(c.issuers.find((s) => s.key === 'I2')?.isGovernment).toBe(true)
  })

  it('a bond with an unknown issuer is its own debtor', () => {
    const unknown = metricsOf(position({ symbol: 'X', issuerID: '', issuerName: '' }))
    expect(issuerKeyOf(unknown.position)).toBe('symbol:X')
    const c = PortfolioAnalytics.concentration([unknown, a])
    expect(c.issuers.map((s) => s.label).sort()).toEqual(['Bond 1', 'Issuer 1'])
  })

  it('sums principal coming back per year, to the offer', () => {
    const offer = metricsOf(position({
      symbol: 'O', name: 'O', quantity: 2, flows: [principal(200, 400), principal(1200, 600)], offerDate: days(400), buybackPrice: d(100),
    }))
    const year = (day: number) => days(day).toZonedDateTimeISO('Europe/Moscow').year
    const rows = PortfolioAnalytics.redemptionsByYear([a, offer], 'Europe/Moscow')
    const byYear = new Map(rows.map((r) => [r.year, r.amount.toString()]))
    // A: 10 × 1000 at day 365; O: 2 × 400 at day 200 and its remaining 600 at the offer (day 400).
    const expected = new Map<number, number>()
    for (const [day, amount] of [[365, 10_000], [200, 800], [400, 1200]] as const) {
      expected.set(year(day), (expected.get(year(day)) ?? 0) + amount)
    }
    expect(byYear).toEqual(new Map([...expected].map(([y, v]) => [y, String(v)])))
  })
})

describe('PortfolioAnalytics risk map and scenarios', () => {
  const curve = [{ years: 1, yieldPercent: 10 }, { years: 3, yieldPercent: 14 }]

  it('interpolates the curve linearly and holds it flat beyond the ends', () => {
    expect(PortfolioAnalytics.curveYield(curve, 2)).toBeCloseTo(12, 9)
    expect(PortfolioAnalytics.curveYield(curve, 0.25)).toBe(10)
    expect(PortfolioAnalytics.curveYield(curve, 30)).toBe(14)
    expect(PortfolioAnalytics.curveYield([], 1)).toBeNull()
  })

  it('places each bond by duration and yield, with its spread over the curve', () => {
    const m = metricsOf(position())
    const [point] = PortfolioAnalytics.riskMap([m], curve)
    expect(point.years).toBeCloseTo(1, 6)
    expect(point.yieldPercent).toBeCloseTo(11.111, 3)
    expect(point.spreadBp).toBe(111)
    expect(point.share).toBe(1)
    expect(PortfolioAnalytics.riskMap([m], curve, () => false)[0].spreadBp).toBeNull()
  })

  it('reprices fixed-coupon bonds exactly when rates move; floaters stay put', () => {
    const fixed = metricsOf(position())
    const floater = metricsOf(position({ symbol: 'F', isFloating: true }))
    const [down, up] = PortfolioAnalytics.rateShock([fixed, floater], [-100, 100], settlement)
    const y = 1000 / 900 - 1
    expect(up.change.toNumber()).toBeCloseTo((1000 / (1 + y + 0.01) - 900) * 10, 4)
    expect(down.change.toNumber()).toBeCloseTo((1000 / (1 + y - 0.01) - 900) * 10, 4)
    expect(up.change.lt(0)).toBe(true)
    expect(up.byPosition.map((p) => p.symbol)).toEqual(['B1'])
    expect(up.changeShare).toBeCloseTo(up.change.toNumber() / 18_000, 9)
  })

  it('an issuer default loses its value minus the recovery', () => {
    const a = metricsOf(position({ symbol: 'A' })) // 9000, 10 000 of face to come
    const b = metricsOf(position({ symbol: 'B', issuerID: 'I2', quantity: 1, marketPricePercent: d(100) })) // 1000
    const none = PortfolioAnalytics.issuerDefault([a, b], 'I1', 0)
    expectDec(none.loss, '9000')
    expect(none.lossShare).toBeCloseTo(0.9, 9)
    expectDec(none.paymentsBefore, '11000')
    expectDec(none.paymentsAfter, '1000')
    const some = PortfolioAnalytics.issuerDefault([a, b], 'I1', 0.3)
    expectDec(some.recovered, '3000')
    expectDec(some.loss, '6000')
    expectDec(some.paymentsAfter, '4000')
    // A recovery above the price is no gain.
    expectDec(PortfolioAnalytics.issuerDefault([a, b], 'I1', 1).loss, '0')
  })
})
