import { BondMath } from './BondMath'
import type { BondCashFlow } from './BondCashFlow'
import { days, settlement } from './BondFixtures'
import { d, over } from '../decimal'
import { expectApprox, expectCalculationError, expectDec } from '../../test/support'

const coupon = (date: BondCashFlow['date'], amount: number): BondCashFlow => ({ date, amount: d(amount), kind: 'COUPON' })
const principal = (date: BondCashFlow['date'], amount: number): BondCashFlow => ({ date, amount: d(amount), kind: 'PRINCIPAL' })

describe('BondMath', () => {
  // Accrued / prices / current yield

  it('Accrued coupon (NKD) is the elapsed fraction of the coupon', () => {
    expectDec(BondMath.accruedInterest(d('35.4'), 182, 91), '17.7')
  })

  it('Accrued coupon rejects a day count outside the period', () => {
    expectCalculationError(() => BondMath.accruedInterest(d(30), 182, 200))
    expectCalculationError(() => BondMath.accruedInterest(d(30), 0, 0))
  })

  it('Dirty price = percent of face + accrued', () => {
    expectDec(BondMath.dirtyPrice(d('98.5'), d(1000), d('17.7')), '1002.7')
  })

  it('Current yield', () => {
    expectApprox(BondMath.currentYield(d('70.8'), d(985)), '0.0718781', '0.0000001')
  })

  // YTM

  it('Zero-coupon YTM over exactly one year', () => {
    const flows = [principal(days(365), 1000)]
    // 1000 / 950 - 1 = 5.2631...%
    expectApprox(BondMath.yieldToMaturity({ dirtyPrice: d(950), flows, settlement }), '0.0526316', '0.000001')
  })

  it('Coupon bond priced at par yields its coupon rate', () => {
    // 80 in a year, 1080 in two: at y = 8% the PV is exactly 1000.
    const flows = [coupon(days(365), 80), principal(days(730), 1000), coupon(days(730), 80)]
    expectApprox(BondMath.yieldToMaturity({ dirtyPrice: d(1000), flows, settlement }), '0.08', '0.000001')
  })

  it('price() is the inverse of yieldToMaturity()', () => {
    const flows = [coupon(days(365), 80), coupon(days(730), 1080)]
    expectApprox(BondMath.price({ yieldRate: d('0.08'), flows, settlement }), 1000, '0.001')
  })

  it('Past flows are ignored', () => {
    const flows = [coupon(days(-10), 500), principal(days(365), 1000)]
    expectApprox(BondMath.yieldToMaturity({ dirtyPrice: d(950), flows, settlement }), '0.0526316', '0.000001')
  })

  it('Unreachable price throws noSolution', () => {
    const flows = [principal(days(365), 1000)]
    expectCalculationError(() => BondMath.yieldToMaturity({ dirtyPrice: d(1_000_000), flows, settlement }))
  })

  it('Empty schedule throws', () => {
    expectCalculationError(() => BondMath.yieldToMaturity({ dirtyPrice: d(950), flows: [], settlement }))
  })

  // Simple yield / offer

  it('Simple yield spreads the total payout over the holding years', () => {
    const flows = [coupon(days(365), 50), principal(days(365), 1000)]
    // (1050 - 950) / 950 / 1 year.
    expectApprox(BondMath.simpleYield(d(950), flows, settlement), '0.1052632', '0.000001')
  })

  it('flowsToOffer keeps coupons up to the offer and swaps the principal', () => {
    const flows = [coupon(days(182), 40), coupon(days(365), 40), coupon(days(547), 40), principal(days(547), 1000)]
    const toOffer = BondMath.flowsToOffer(flows, days(365), d(990))
    expect(toOffer.length).toBe(3)
    const last = toOffer[toOffer.length - 1]
    expect(last.date.equals(days(365))).toBe(true)
    expectDec(last.amount, 990)
    expect(last.kind).toBe('PRINCIPAL')
    expect(last.isEstimated ?? false).toBe(false)
    // And the truncated schedule is a valid YTM input (yield to offer).
    expect(BondMath.yieldToMaturity({ dirtyPrice: d(1000), flows: toOffer, settlement }).gt(0)).toBe(true)
  })

  // Duration / convexity

  it('Macaulay and modified duration of a two-flow bond', () => {
    const flows = [coupon(days(365), 80), coupon(days(730), 1080)]
    const macaulay = BondMath.macaulayDuration({ yieldRate: d('0.08'), flows, settlement })
    // (1 * 74.074 + 2 * 925.926) / 1000 = 1.925926.
    expectApprox(macaulay, '1.925926', '0.0001')
    expectApprox(BondMath.modifiedDuration(macaulay, d('0.08')), '1.783264', '0.0001')
  })

  it('Zero-coupon duration equals its maturity', () => {
    const flows = [principal(days(730), 1000)]
    expectApprox(BondMath.macaulayDuration({ yieldRate: d('0.1'), flows, settlement }), 2, '0.0000001')
  })

  it('Zero-coupon convexity at zero yield is t(t+1)', () => {
    const flows = [principal(days(730), 1000)]
    expectApprox(BondMath.convexity({ yieldRate: d(0), flows, settlement }), 6, '0.000000001')
  })

  it('Price change estimate - duration pulls down, convexity cushions', () => {
    // 1000 * (-5 * 0.01 + 30 * 0.0001 / 2) = -48.5.
    expectDec(
      BondMath.priceChangeEstimate({ price: d(1000), modifiedDuration: d(5), convexity: d(30), yieldChange: d('0.01') }),
      '-48.5',
    )
  })

  // Semiannual (US Treasury) convention

  /**
   * A 2-year 4% semiannual bond at par: coupons of 2 every half year plus the principal.
   * Half-year offsets are exactly 182.5 days so ACT/365 fractions come out at 0.5/1.0/1.5/2.0.
   */
  const halves = (n: number) => settlement.add({ hours: (182 * 24 + 12) * n })
  const semiannualParFlows: BondCashFlow[] = [
    ...[1, 2, 3, 4].map((n) => coupon(halves(n), 2)),
    principal(halves(4), 100),
  ]

  it('A par bond yields exactly its coupon rate in the semiannual convention', () => {
    const ytm = BondMath.yieldToMaturity({
      dirtyPrice: d(100), flows: semiannualParFlows, settlement, compounding: 'SEMIANNUAL',
    })
    expectApprox(ytm, '0.04', '0.000001')

    // The same bond in the effective-annual convention: (1.02)² − 1.
    const annual = BondMath.yieldToMaturity({ dirtyPrice: d(100), flows: semiannualParFlows, settlement })
    expectApprox(annual, '0.0404', '0.000001')
  })

  it('Semiannual price round-trips the semiannual yield', () => {
    const price = BondMath.price({ yieldRate: d('0.04'), flows: semiannualParFlows, settlement, compounding: 'SEMIANNUAL' })
    expectApprox(price, 100, '0.000001')
  })

  it('Modified duration divides by (1 + y over m) for the convention', () => {
    const annual = BondMath.modifiedDuration(d(2), d('0.04'))
    const semiannual = BondMath.modifiedDuration(d(2), d('0.04'), 'SEMIANNUAL')
    expectApprox(annual, over(d(2), d('1.04')), '0.000000001')
    expectApprox(semiannual, over(d(2), d('1.02')), '0.000000001')
    expect(semiannual.lt(2) && semiannual.gt(annual)).toBe(true)
  })

  it('yearFraction is ACT/365 with sub-second precision', () => {
    expect(BondMath.yearFraction(settlement, days(365))).toBe(1)
    expect(BondMath.yearFraction(days(365), settlement)).toBe(-1)
    expect(BondMath.yearFraction(settlement, settlement.add({ nanoseconds: 500_000_000 }))).toBe(0.5 / (86_400 * 365))
  })
})
