import { d } from '../core/decimal'
import type { BondIssuer, BondSummary } from '../exchange/Capabilities'
import { ExchangeRegistry } from '../exchange/ExchangeRegistry'
import { notNull } from '../exchange/testSupport'
import { InMemoryKeyValueStore } from '../persistence/KeyValueStore'
import { FakeBondAdapter, bondSummary, coupon, mskDay, principal } from './BondFixtures'
import {
  BondCompareViewModel, BondScreener, BondScreenerViewModel, ScreenerFilters, compareSymbols, yearsToRedemption,
} from './BondScreener'

const NOW = mskDay(2026, 12, 6)

function bond(symbol: string, overrides: Partial<BondSummary> = {}): BondSummary {
  return { ...bondSummary(symbol, symbol, symbol), category: 'CORPORATE', maturityDate: mskDay(2029, 12, 6), ...overrides }
}

const list: BondSummary[] = [
  bond('OFZ', { category: 'GOVERNMENT', yieldPercent: d('15.1'), durationDays: 1200, couponType: 'FIXED', isAmortizing: false, listingLevel: 1, spreadBp: 0 }),
  bond('FLOAT', { yieldPercent: d('19.5'), durationDays: 30, couponType: 'FLOATING', isAmortizing: false, listingLevel: 2, spreadBp: 300 }),
  bond('AMORT', { yieldPercent: d('24'), durationDays: 500, couponType: null, isAmortizing: true, listingLevel: 3, spreadBp: 800 }),
  bond('OFFER', { yieldPercent: d('17'), durationDays: 300, couponType: 'FIXED', offerDate: mskDay(2027, 12, 6), listingLevel: 2 }),
  bond('USD', { currencyCode: 'USD', couponType: 'FIXED', listingLevel: 1 }),
  bond('GONE', { maturityDate: mskDay(2026, 12, 1) }),
]

const apply = (change: Partial<ScreenerFilters>) =>
  BondScreener.apply(list, { ...ScreenerFilters.DEFAULT, ...change }, NOW).map((b) => b.symbol)

describe('BondScreener', () => {
  it('by default lists every living bond, highest yield first, unquoted last', () => {
    expect(apply({})).toEqual(['AMORT', 'FLOAT', 'OFFER', 'OFZ', 'USD'])
  })

  it('filters by issuer type, coupon type, currency and listing tier', () => {
    expect(apply({ categories: ['GOVERNMENT'] })).toEqual(['OFZ'])
    expect(apply({ couponTypes: ['FLOATING'] })).toEqual(['FLOAT'])
    expect(apply({ couponTypes: ['UNKNOWN'] })).toEqual(['AMORT'])
    expect(apply({ currency: 'USD' })).toEqual(['USD'])
    expect(apply({ maxListingLevel: 1 })).toEqual(['OFZ', 'USD'])
  })

  it('includes, excludes or keeps only amortizing and offer bonds', () => {
    expect(apply({ amortizing: 'EXCLUDE' })).not.toContain('AMORT')
    expect(apply({ amortizing: 'ONLY' })).toEqual(['AMORT'])
    expect(apply({ offer: 'ONLY' })).toEqual(['OFFER'])
    expect(apply({ offer: 'EXCLUDE' })).not.toContain('OFFER')
  })

  it('filters by years to the offer or maturity, yield and duration; a bound drops unknowns', () => {
    expect(apply({ maxYears: '1,5' })).toEqual(['OFFER']) // its offer is a year away
    expect(apply({ minYield: '17', maxYield: '20' })).toEqual(['FLOAT', 'OFFER'])
    expect(apply({ maxDuration: '1' })).toEqual(['FLOAT', 'OFFER'])
    expect(yearsToRedemption(notNull(list.find((b) => b.symbol === 'OFFER')), NOW)).toBeCloseTo(1, 2)
  })

  it('sorts by any column, unknowns last both ways', () => {
    const sorted = (sort: ScreenerFilters['sort'], ascending: boolean) =>
      BondScreener.sort(list.slice(0, 5), sort, ascending, NOW).map((b) => b.symbol)
    expect(sorted('DURATION', true)).toEqual(['FLOAT', 'OFFER', 'AMORT', 'OFZ', 'USD'])
    expect(sorted('SPREAD', false)).toEqual(['AMORT', 'FLOAT', 'OFZ', 'OFFER', 'USD'])
    expect(sorted('NAME', true)).toEqual(['AMORT', 'FLOAT', 'OFFER', 'OFZ', 'USD'])
  })

  it('counts the active filters and lists currencies', () => {
    expect(ScreenerFilters.activeCount(ScreenerFilters.DEFAULT)).toBe(0)
    expect(ScreenerFilters.activeCount({ ...ScreenerFilters.DEFAULT, minYield: '10', maxYield: '20', offer: 'ONLY' })).toBe(2)
    expect(BondScreener.currencies(list)).toEqual(['RUB', 'USD'])
    expect(BondScreener.hasQuotedYields(list)).toBe(true)
    expect(BondScreener.hasQuotedYields([bond('X')])).toBe(false)
  })
})

describe('BondScreenerViewModel', () => {
  it('keeps the filters per exchange and resets them but not the sort', async () => {
    const preferences = new InMemoryKeyValueStore()
    const registry = new ExchangeRegistry([new FakeBondAdapter({ list })])
    const model = new BondScreenerViewModel(registry, preferences, 'MOEX')
    await model.load(NOW)
    model.update({ categories: ['GOVERNMENT'] }, NOW)
    expect(model.results.map((b) => b.symbol)).toEqual(['OFZ'])
    model.sortBy('MATURITY', NOW)
    expect(model.filters.ascending).toBe(true)
    model.sortBy('MATURITY', NOW)
    expect(model.filters.ascending).toBe(false)

    const again = new BondScreenerViewModel(registry, preferences, 'MOEX')
    expect(again.filters.categories).toEqual(['GOVERNMENT'])
    again.reset(NOW)
    expect(again.filters.categories).toEqual(ScreenerFilters.DEFAULT.categories)
    expect(again.filters.sort).toBe('MATURITY')
  })

  it('sorts by term where the exchange quotes no yields', async () => {
    const unquoted = [bond('LATE', { maturityDate: mskDay(2031, 1, 1) }), bond('SOON', { maturityDate: mskDay(2027, 1, 1) })]
    const model = new BondScreenerViewModel(new ExchangeRegistry([new FakeBondAdapter({ list: unquoted })]), new InMemoryKeyValueStore(), 'MOEX')
    await model.load(NOW)
    expect(model.filters.sort).toBe('MATURITY')
    expect(model.results.map((b) => b.symbol)).toEqual(['SOON', 'LATE'])
  })

  it('garbage in the preferences falls back to the defaults', () => {
    const preferences = new InMemoryKeyValueStore()
    preferences.putString(ScreenerFilters.key('MOEX'), '{"categories":"x","amortizing":"MAYBE","maxListingLevel":7}')
    const filters = ScreenerFilters.load(preferences, 'MOEX')
    expect(filters.categories).toEqual(ScreenerFilters.DEFAULT.categories)
    expect(filters.amortizing).toBe('ANY')
    expect(filters.maxListingLevel).toBe(0)
  })
})

describe('BondCompareViewModel', () => {
  class WithIssuers extends FakeBondAdapter {
    async fetchBondIssuers(symbols: readonly string[]): Promise<Map<string, BondIssuer>> {
      return new Map(symbols.map((s) => [s, { id: s, name: `Эмитент ${s}` }]))
    }
  }

  it('reads up to three symbols from the URL', () => {
    expect(compareSymbols('A, B,A,,C,D')).toEqual(['A', 'B', 'C'])
    expect(compareSymbols(null)).toEqual([])
  })

  it('computes each bond’s figures from its schedule at the market price', async () => {
    const fixed = { ...bond('FIX', { lastPricePercent: d(100), accruedInterest: null }) }
    const floater = { ...bond('FLT', { lastPricePercent: d(100), accruedInterest: null, couponType: 'FLOATING' as const }) }
    const adapter = new WithIssuers({
      list: [fixed, floater],
      flowsBySymbol: {
        FIX: [coupon(mskDay(2027, 12, 6), '100'), principal(mskDay(2027, 12, 6), '1000')],
        FLT: [coupon(mskDay(2027, 12, 6), '100'), principal(mskDay(2027, 12, 6), '1000')],
      },
    })
    const model = new BondCompareViewModel(new ExchangeRegistry([adapter]), 'MOEX')
    await model.load(['FIX', 'NOPE', 'FLT'], NOW)
    expect(model.unknown).toEqual(['NOPE'])
    expect(model.columns.map((c) => c.summary.symbol)).toEqual(['FIX', 'FLT'])
    const [fix, flt] = model.columns
    expect(fix.metrics?.yield).toBeCloseTo(0.1, 6)
    expect(fix.netYield).toBeCloseTo(0.087, 6) // the coupon after 13 %, bought at par
    expect(notNull(fix.shockUp)).toBeLessThan(0)
    expect(flt.shockUp).toBe(0)
    expect(fix.issuer?.name).toBe('Эмитент FIX')
    expect(fix.couponsPerYear).toBe(2)
    expect(model.search('fl', ['FIX']).map((b) => b.symbol)).toEqual(['FLT'])
    expect(model.search('fix', ['FIX'])).toEqual([])
  })
})

