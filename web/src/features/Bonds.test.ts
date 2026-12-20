import { Temporal } from 'temporal-polyfill'
import type { Decimal } from '../core/decimal'
import { ExchangeRegistry } from '../exchange/ExchangeRegistry'
import type { BondSummary } from '../exchange/Capabilities'
import { BondStore } from '../persistence/BondStore'
import { PortfolioStore } from '../persistence/PortfolioStore'
import { useStoreTest } from '../persistence/StoreTestSupport'
import { CalcDraftStore } from '../persistence/Stores'
import { notNull } from '../exchange/testSupport'
import { d, expectDec } from '../test/support'
import { FakeBondAdapter, at, bondSummary, coupon, flowValues, principal } from './BondFixtures'
import {
  BondCalcDraft, BondDetail, BondDetailViewModel, addSummary, BondReliability, BondSortOrder, BondsRegionPolicy, BondsViewModel, resolveBondDetail,
} from './Bonds'
import type { BondCashFlow } from '../core/bonds/BondCashFlow'

const MOEX = 'MOEX' as const

function approx(value: Decimal | null | undefined, expected: string, tolerance = '0.0001') {
  expect(value != null && value.minus(d(expected)).abs().lte(d(tolerance)), `expected ${expected}, got ${value}`).toBe(true)
}

describe('BondsViewModel', () => {
  const t = useStoreTest()
  const store = () => new BondStore(t.database)
  const makeAdapter = () => new FakeBondAdapter({
    list: [bondSummary(), bondSummary('RU000A105EX7', 'Корп БО-01', 'RU000A105EX7')],
  })
  const makeModel = (adapter = makeAdapter()) => new BondsViewModel(new ExchangeRegistry([adapter]))

  it('search filters by name and ISIN and fetches the list once', async () => {
    const adapter = makeAdapter()
    const model = makeModel(adapter)
    await model.search('офз', MOEX)
    expect(model.searchResults.map((s) => s.symbol)).toEqual(['SU26238RMFS4'])
    await model.search('105ex7', MOEX)
    expect(model.searchResults.map((s) => s.symbol)).toEqual(['RU000A105EX7'])
    await model.search('  ', MOEX)
    expect(model.searchResults).toEqual([])
    expect(adapter.listFetches).toBe(1)
  })

  it('addSummary caches a holding-only row and deduplicates', async () => {
    await addSummary(store(), bondSummary(), MOEX)
    await addSummary(store(), bondSummary(), MOEX) // re-add: update, not dup
    const all = await store().all()
    expect(all.length).toBe(1)
    const bond = all[0]
    expect(bond.isFavorite).toBe(false) // the web has no favorites
    expectDec(bond.faceValue, '1000')
    expect(bond.couponPeriodDays).toBe(182)
    expect(bond.isin).toBe('RU000A1038V6')
    expect(bond.categoryRaw).toBe('government')
    expect(BondDetail.ofEntity(bond)?.category).toBe('GOVERNMENT')
  })

  it('sort order applies to results and re-sorts on change', async () => {
    const sortable = makeModel(new FakeBondAdapter({
      list: [
        bondSummary('B', 'Бонд Б', 'B', { couponPercent: d('12'), maturity: at(2_400_000_000) }),
        bondSummary('A', 'Бонд А', 'A', { couponPercent: d('8'), maturity: at(2_100_000_000) }),
        bondSummary('C', 'Бонд В', 'C', { couponPercent: null, maturity: null }),
      ],
    }))
    const symbols = () => sortable.searchResults.map((s) => s.symbol)
    await sortable.search('бонд', MOEX)
    expect(symbols()).toEqual(['A', 'B', 'C']) // name А->Я (default)

    sortable.changeSort({ field: 'NAME', ascending: false })
    expect(symbols()).toEqual(['C', 'B', 'A'])
    sortable.changeSort({ field: 'COUPON', ascending: false })
    expect(symbols()).toEqual(['B', 'A', 'C']) // 12% > 8%, unknown last
    sortable.changeSort({ field: 'COUPON', ascending: true })
    expect(symbols()).toEqual(['A', 'B', 'C']) // unknown STILL last
    sortable.changeSort({ field: 'MATURITY', ascending: true })
    expect(symbols()).toEqual(['A', 'B', 'C'])
    sortable.changeSort({ field: 'MATURITY', ascending: false })
    expect(symbols()).toEqual(['B', 'A', 'C']) // unknown STILL last
  })

  it('picking a sort field applies its direction and again flips it', () => {
    const model = makeModel()
    model.selectSortField('COUPON')
    expect(model.sortOrder).toEqual({ field: 'COUPON', ascending: false })
    model.selectSortField('COUPON')
    expect(model.sortOrder).toEqual({ field: 'COUPON', ascending: true })
    model.selectSortField('MATURITY')
    expect(model.sortOrder).toEqual({ field: 'MATURITY', ascending: true })
    expect(BondSortOrder.DEFAULT).toEqual({ field: 'NAME', ascending: true })
  })

  it('reliability stars invert the listing level', () => {
    expect(BondReliability.stars(1)).toBe(3)
    expect(BondReliability.stars(2)).toBe(2)
    expect(BondReliability.stars(3)).toBe(1)
    expect(BondReliability.stars(0)).toBeNull()
    expect(BondReliability.stars(4)).toBeNull()
    expect(BondReliability.stars(null)).toBeNull()
  })

  it('an exchange without a bond capability reports an error', async () => {
    const bare = new BondsViewModel(new ExchangeRegistry())
    await bare.search('офз', MOEX)
    expect(bare.searchResults).toEqual([])
    expect(bare.errorMessage).toEqual({ key: 'error_bonds_unavailable', args: [] })
  })

  it('resolves the card from the store, the session list or a targeted fetch (web)', async () => {
    const adapter = new FakeBondAdapter({ list: [bondSummary('LISTED', 'В списке', 'LISTED')] })
    const registry = new ExchangeRegistry([adapter])
    expect((await resolveBondDetail({ exchange: MOEX, symbol: 'LISTED', store: store(), registry }))?.displayName).toBe('В списке')
    expect(adapter.listFetches).toBe(0) // a targeted fetch, not the market list
    await addSummaryRow(store(), bondSummary('STORED', 'Сохранённая', 'STORED'))
    expect((await resolveBondDetail({ exchange: MOEX, symbol: 'STORED', store: store(), registry }))?.displayName).toBe('Сохранённая')
    expect(await resolveBondDetail({ exchange: MOEX, symbol: 'NOPE', store: store(), registry })).toBeNull()
  })
})

function addSummaryRow(store: BondStore, summary: BondSummary) {
  return addSummary(store, summary, MOEX)
}

describe('BondsRegionPolicy', () => {
  it('RU gets MOEX, the euro area Eurex, everyone else US', () => {
    expect(BondsRegionPolicy.defaultExchange('RU')).toBe('MOEX')
    expect(BondsRegionPolicy.defaultExchange('DE')).toBe('EUREX')
    expect(BondsRegionPolicy.defaultExchange('FR')).toBe('EUREX')
    expect(BondsRegionPolicy.defaultExchange('US')).toBe('CME')
    expect(BondsRegionPolicy.defaultExchange('BR')).toBe('CME')
    expect(BondsRegionPolicy.defaultExchange('')).toBe('CME')
  })

  it('only regions with no home bond market get the notice', () => {
    for (const region of ['RU', 'US', 'DE', 'IT']) expect(BondsRegionPolicy.showsUnsupportedRegionNotice(region), region).toBe(false)
    for (const region of ['BR', 'JP', '']) expect(BondsRegionPolicy.showsUnsupportedRegionNotice(region), region).toBe(true)
  })
})

/** Fixed settlement instant; whole-day offsets keep ACT/365 math exact. */
const NOW = at(1_750_000_000)
const days = (n: number) => NOW.add({ hours: n * 24 })

describe('BondDetailViewModel', () => {
  const t = useStoreTest()
  const store = () => new BondStore(t.database)
  const portfolioStore = () => new PortfolioStore(t.database)
  const drafts = () => new CalcDraftStore(t.database)

  /** One-year bond: 50 coupon + 1000 principal in exactly 365 days. */
  const simpleFlows = [coupon(days(365), '50'), principal(days(365), '1000')]

  async function makeModel(args: {
    offerDate?: Temporal.Instant | null
    buybackPrice?: Decimal | null
    couponValue?: Decimal | null
    couponPeriodDays?: number
    nextCouponDate?: Temporal.Instant | null
    accruedInterest?: Decimal | null
    flows?: BondCashFlow[]
    withProvider?: boolean
    listSummaries?: BondSummary[]
    undetermined?: boolean
  } = {}): Promise<BondDetailViewModel> {
    const entity = await store().add({
      exchangeIDRaw: 'moex', symbol: 'BOND1', isin: 'RU000TEST', displayName: 'Тест-бонд', currencyCode: 'RUB',
      faceValue: d('1000'), couponValue: args.couponValue ?? null, couponPercent: null, couponPeriodDays: args.couponPeriodDays ?? 0,
      nextCouponDate: args.nextCouponDate ?? null, maturityDate: days(365), offerDate: args.offerDate ?? null,
      buybackPrice: args.buybackPrice ?? null, accruedInterest: args.accruedInterest ?? null, now: NOW,
    })
    const registry = args.withProvider === false
      ? new ExchangeRegistry()
      : new ExchangeRegistry([new FakeBondAdapter({
          list: args.listSummaries ?? [],
          flowsBySymbol: { BOND1: args.flows ?? simpleFlows },
          undeterminedSymbols: args.undetermined ? ['BOND1'] : [],
        })])
    const model = new BondDetailViewModel(notNull(BondDetail.ofEntity(entity)), store(), portfolioStore(), registry, drafts())
    await model.refreshPortfolios()
    return model
  }

  it("the market's yield convention comes from the provider", async () => {
    const entity = await store().add({
      exchangeIDRaw: 'moex', symbol: 'BOND1', isin: '', displayName: 'UST', currencyCode: 'USD', faceValue: d('100'),
      couponValue: d('2.1875'), couponPercent: d('4.375'), couponPeriodDays: 182, nextCouponDate: days(180),
      maturityDate: days(365), offerDate: null, buybackPrice: null, accruedInterest: d('0'), now: NOW,
    })
    const registry = new ExchangeRegistry([new FakeBondAdapter({ flowsBySymbol: { BOND1: simpleFlows }, yieldCompounding: 'SEMIANNUAL' })])
    const model = new BondDetailViewModel(notNull(BondDetail.ofEntity(entity)), store(), portfolioStore(), registry)
    expect(model.yieldCompounding).toBe('ANNUAL')
    await model.loadFlows(NOW)
    expect(model.yieldCompounding).toBe('SEMIANNUAL')
  })

  it('no output until a price is typed', async () => {
    const model = await makeModel()
    await model.loadFlows(NOW)
    expect(model.output(NOW)).toBeNull()
    model.priceText = '950'
    expect(model.output(NOW)).not.toBeNull()
  })

  it('a money price converts through the face value', async () => {
    const model = await makeModel()
    await model.loadFlows(NOW)
    model.priceText = '950'
    expect(model.priceMode).toBe('MONEY')
    expectDec(model.cleanPricePercent, '95')
    const output = notNull(model.output(NOW))
    expectDec(output.dirtyPrice, '950')
    approx(output.yieldToMaturity, '0.105263')
  })

  it('percent mode gives the same result', async () => {
    const model = await makeModel()
    await model.loadFlows(NOW)
    model.priceMode = 'PERCENT'
    model.priceText = '95'
    const output = notNull(model.output(NOW))
    expectDec(output.dirtyPrice, '950')
    approx(output.yieldToMaturity, '0.105263') // 1050 / 950 - 1
    expect(output.yieldToOffer).toBeNull()
  })

  it('yield to offer appears for bonds with a put date', async () => {
    const flows = [coupon(days(365), '50'), coupon(days(730), '50'), principal(days(730), '1000')]
    const model = await makeModel({ offerDate: days(365), buybackPrice: d('100'), flows }) // percent of face, as ISS
    await model.loadFlows(NOW)
    model.priceMode = 'PERCENT'
    model.priceText = '95'
    const output = notNull(model.output(NOW))
    expect(notNull(output.yieldToOffer).gt(notNull(output.yieldToMaturity))).toBe(true)
    approx(output.yieldToOffer, '0.105263')
  })

  it('tax and the deposit comparison', async () => {
    const model = await makeModel()
    await model.loadFlows(NOW)
    model.priceMode = 'PERCENT'
    model.priceText = '95'
    model.taxRateText = '13'
    model.depositRateText = '8'
    const output = notNull(model.output(NOW))
    expectDec(output.taxAmount, '13') // coupons 50 + gain 50 at 13%
    approx(output.netAnnualYield, '0.091579')
    approx(output.advantageOverDeposit, '0.011579')
  })

  it('a quantity from a search-opened card creates a holding-only row', async () => {
    const detail = BondDetail.ofSummary(bondSummary('BOND1', 'Тест-бонд'), MOEX, NOW)
    const model = new BondDetailViewModel(detail, store(), portfolioStore(), new ExchangeRegistry())
    await model.refreshPortfolios()
    expect(model.portfolios).toEqual([])

    // Typing a quantity with no portfolio yet creates the default one.
    await model.setPortfolioQuantity('5', 'П', NOW)
    expect((await store().bond('BOND1', 'moex'))?.isFavorite).toBe(false)
    const portfolio = (await portfolioStore().portfolios('moex'))[0]
    expect((await portfolioStore().position('BOND1', portfolio.id))?.quantity).toBe(5)
  })

  it('the portfolio picker offers only manual portfolios', async () => {
    const manual = await portfolioStore().createPortfolio({ name: 'Ручной', exchangeIDRaw: 'moex' })
    await portfolioStore().createPortfolio({ name: 'По стратегии', exchangeIDRaw: 'moex', isStrategyManaged: true })
    expect((await makeModel()).portfolios.map((p) => p.id)).toEqual([manual.id])
  })

  it('switching the portfolio shows its quantity', async () => {
    const first = await portfolioStore().createPortfolio({ name: 'А', exchangeIDRaw: 'moex', now: at(1) })
    const second = await portfolioStore().createPortfolio({ name: 'Б', exchangeIDRaw: 'moex', now: at(2) })
    await portfolioStore().upsertPosition({ portfolioID: second.id, exchangeIDRaw: 'moex', symbol: 'BOND1', displayName: 'Тест-бонд', quantity: 7 })
    const model = await makeModel()
    expect(model.selectedPortfolioID).toBe(first.id)
    expect(model.portfolioQuantityText).toBe('')
    await model.selectPortfolio(second.id)
    expect(model.portfolioQuantityText).toBe('7')
  })

  it('accrued falls back to the coupon elapsed computation', async () => {
    const model = await makeModel({ couponValue: d('36.4'), couponPeriodDays: 182, nextCouponDate: days(91) })
    await model.loadFlows(NOW)
    model.priceMode = 'PERCENT'
    model.priceText = '100'
    const output = notNull(model.output(NOW))
    expectDec(output.accrued, '18.2') // 91 of 182 days
    expectDec(output.dirtyPrice, '1018.2')
  })

  it('a fresh cached schedule loads without the network', async () => {
    const fetching = await makeModel()
    await fetching.loadFlows(NOW)
    expect(fetching.flows.length).toBeGreaterThan(0)

    const offline = await makeModel({ withProvider: false })
    await offline.loadFlows(NOW.add({ hours: 1 }))
    expect(flowValues(offline.flows)).toEqual(flowValues(simpleFlows))
    expect(offline.errorMessage).toBeNull()
  })

  it('no provider and no cache reports an error', async () => {
    const model = await makeModel({ withProvider: false })
    await model.loadFlows(NOW)
    expect(model.flows).toEqual([])
    expect(model.errorMessage).not.toBeNull()
  })

  it('reinvestment appears once a quantity is typed', async () => {
    const model = await makeModel({ flows: [coupon(days(182), '100'), coupon(days(365), '100'), principal(days(365), '1000')] })
    await model.loadFlows(NOW)
    model.priceMode = 'PERCENT'
    model.priceText = '100'
    expect(model.output(NOW)?.reinvestment).toBeNull()

    model.reinvestQuantityText = '10'
    const result = notNull(model.output(NOW)?.reinvestment)
    expect(result.finalQuantity).toBe(11)
    expectDec(result.finalCapital, '12100')
  })

  it('drafts round-trip through the store and a blank start does not overwrite', async () => {
    const model = await makeModel()
    await model.load(NOW)
    model.priceMode = 'PERCENT'
    model.priceText = '95'
    model.commissionText = '0,3'
    model.taxRateText = '15'
    model.depositRateText = '16'
    model.reinvestQuantityText = '10'
    await model.onInputsChanged()

    const blank = await makeModel()
    await blank.onInputsChanged() // the first render's effect can run before load()
    const restored = await makeModel()
    await restored.load(NOW)
    expect(restored.priceMode).toBe('PERCENT')
    expect(restored.priceText).toBe('95')
    expect(restored.commissionText).toBe('0,3')
    expect(restored.taxRateText).toBe('15')
    expect(restored.depositRateText).toBe('16')
    expect(restored.reinvestQuantityText).toBe('10')
  })

  it('a pristine card yields an empty draft, a changed tax alone does not', async () => {
    const model = await makeModel()
    expect(BondCalcDraft.isEmpty(model.draft)).toBe(true)
    model.taxRateText = '15'
    expect(BondCalcDraft.isEmpty(model.draft)).toBe(false)
  })

  it('a fresh published accrued is trusted, a stale one is recomputed', async () => {
    const bracketed = [coupon(days(-91), '36.4'), coupon(days(91), '36.4'), principal(days(365), '1000')]
    const model = await makeModel({ accruedInterest: d('6.61'), flows: bracketed })
    await model.loadFlows(NOW)
    expectDec(model.accruedInterest(NOW), '6.61')
    expectDec(model.accruedInterest(days(2)), '18.6') // 93 of 182 days
  })

  it('the floater flag survives the network path and the cache', async () => {
    const fetching = await makeModel({ undetermined: true })
    await fetching.loadFlows(NOW)
    expect(fetching.hasUndeterminedCoupons).toBe(true)

    const offline = await makeModel({ withProvider: false })
    await offline.loadFlows(NOW.add({ hours: 1 }))
    expect(flowValues(offline.flows)).toEqual(flowValues(simpleFlows))
    expect(offline.hasUndeterminedCoupons).toBe(true)
  })

  it('refresh refetches the snapshot and schedule and persists both', async () => {
    const model = await makeModel({ accruedInterest: d('6.61'), listSummaries: [bondSummary('BOND1', 'Тест-бонд')] })
    await model.loadFlows(NOW)
    const later = days(3)
    await model.refresh(later)
    expectDec(model.detail.accruedInterest, '17.7')
    expect(model.detail.accruedAsOf?.equals(later)).toBe(true)
    expect(model.errorMessage).toBeNull()

    const entity = notNull(await store().bond('BOND1', 'moex'))
    expectDec(entity.accruedInterest, '17.7')
    expect(entity.snapshotUpdatedAt.equals(later)).toBe(true)
    expect(entity.flowsUpdatedAt?.equals(later)).toBe(true)
  })
})
