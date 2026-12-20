import { Temporal } from 'temporal-polyfill'
import type { BondCashFlow } from '../core/bonds/BondCashFlow'
import { type Decimal, d } from '../core/decimal'
import type { BondIssuer, YieldCurve } from '../exchange/Capabilities'
import { ExchangeRegistry } from '../exchange/ExchangeRegistry'
import { notNull } from '../exchange/testSupport'
import { BondStore, withCashFlows } from '../persistence/BondStore'
import type { BondPortfolioEntity } from '../persistence/Entities'
import { InMemoryKeyValueStore } from '../persistence/KeyValueStore'
import { PortfolioStore } from '../persistence/PortfolioStore'
import { useStoreTest } from '../persistence/StoreTestSupport'
import { BondStrategyStore, LadderStore } from '../persistence/Stores'
import { expectDec } from '../test/support'
import {
  AnalyticsSettings, BondAnalyticsViewModel, PurchasePreviewModel, accruedInScheduleMoney, analyticsPosition,
} from './BondAnalytics'
import { shortIssuerName } from './AnalyticsPositions'
import { FakeBondAdapter, bondSummary, coupon, mskDay, principal } from './BondFixtures'
import { BondEntity, BondPositionEntity } from '../persistence/Entities'

const NOW = mskDay(2026, 12, 6)

/** The fake MOEX with issuers and a curve, as the web adapter has them. */
class AnalyticsAdapter extends FakeBondAdapter {
  issuers = new Map<string, BondIssuer>()
  curve: YieldCurve | null = null
  issuerFetches = 0
  async fetchBondIssuers(symbols: readonly string[]): Promise<Map<string, BondIssuer>> {
    this.issuerFetches += 1
    return new Map([...this.issuers].filter(([s]) => symbols.includes(s)))
  }
  async fetchYieldCurve(): Promise<YieldCurve | null> {
    return this.curve
  }
}

describe('accruedInScheduleMoney', () => {
  const bond = BondEntity({ faceValue: d(1000), accruedInterest: d(10), snapshotUpdatedAt: NOW })

  it('reads the current coupon period of the schedule', () => {
    const flows = [coupon(mskDay(2026, 9, 6), '50'), coupon(mskDay(2027, 3, 6), '60'), principal(mskDay(2027, 3, 6), '1000')]
    // 91 of 181 days of a 60 coupon.
    expectDec(accruedInScheduleMoney(bond, flows, NOW), d(60).times(91).div(181))
  })

  it('converts a fresh published НКД at the schedule’s rate when the period is unknown', () => {
    const flows = [coupon(mskDay(2027, 3, 6), '6000'), principal(mskDay(2027, 3, 6), '90000')]
    expectDec(accruedInScheduleMoney(bond, flows, NOW), '900') // 10 USD × 90 000 / 1000
    const stale = { ...bond, snapshotUpdatedAt: mskDay(2026, 11, 1) }
    expectDec(accruedInScheduleMoney(stale, flows, NOW), '0')
  })
})

describe('analyticsPosition', () => {
  it('maps a held bond, and skips one without a schedule', () => {
    const position = BondPositionEntity({ symbol: 'A', displayName: 'А', quantity: 3, purchasePricePerBond: d(990), createdAt: mskDay(2025, 1, 1) })
    const bond = BondEntity({
      symbol: 'A', faceValue: d(1000), categoryRaw: 'government', couponTypeRaw: 'floating', issuerID: '1', issuerName: 'Минфин',
      cashFlowsJSON: '', snapshotUpdatedAt: NOW,
    })
    expect(analyticsPosition({ position, bond, price: undefined, now: NOW })).toBeNull()
    const withFlows = withCashFlows(bond, [principal(mskDay(2027, 1, 1), '1000')])
    const mapped = notNull(analyticsPosition({ position, bond: withFlows, price: { percent: d(99), changePercent: null }, now: NOW }))
    expectDec(mapped.marketPricePercent, '99')
    expect(mapped.isGovernment).toBe(true)
    expect(mapped.isFloating).toBe(true)
    expect(mapped.purchaseDate.equals(mskDay(2025, 1, 1))).toBe(true)
  })
})

describe('BondAnalyticsViewModel', () => {
  const t = useStoreTest()
  const store = () => new PortfolioStore(t.database)
  const bondStore = () => new BondStore(t.database)
  let portfolio: BondPortfolioEntity
  const preferences = new InMemoryKeyValueStore()

  const flowsA: BondCashFlow[] = [coupon(mskDay(2027, 6, 6), '50'), principal(mskDay(2027, 12, 6), '1000'), coupon(mskDay(2027, 12, 6), '50')]
  const flowsB: BondCashFlow[] = [coupon(mskDay(2027, 12, 6), '100'), principal(mskDay(2028, 12, 6), '1000'), coupon(mskDay(2028, 12, 6), '100')]

  function adapter(): AnalyticsAdapter {
    const a = new AnalyticsAdapter({
      list: [
        bondSummary('A', 'Корп А', 'A', { lastPricePercent: d(95) }),
        bondSummary('B', 'ОФЗ Б', 'B', { lastPricePercent: d(100) }),
      ],
      flowsBySymbol: { A: flowsA, B: flowsB },
    })
    a.issuers.set('A', { id: '10', name: 'ООО А' })
    a.issuers.set('B', { id: '1228', name: 'Минфин России' })
    a.curve = { points: [{ years: 1, yieldPercent: 10 }, { years: 2, yieldPercent: 12 }], date: null }
    return a
  }

  async function addHolding(symbol: string, category: string, quantity: number, price: Decimal | null = null) {
    await bondStore().add({
      exchangeIDRaw: 'moex', symbol, isin: symbol, displayName: symbol, currencyCode: 'RUB', faceValue: d(1000),
      couponValue: null, couponPercent: null, couponPeriodDays: 0, nextCouponDate: null, maturityDate: null, offerDate: null,
      buybackPrice: null, accruedInterest: d(0), categoryRaw: category, isFavorite: false, now: NOW,
    })
    await store().upsertPosition({ portfolioID: portfolio.id, exchangeIDRaw: 'moex', symbol, displayName: symbol, quantity, price, now: NOW })
  }

  async function makeModel(fake = adapter()) {
    portfolio = await store().createPortfolio({ name: 'П', exchangeIDRaw: 'moex' })
    await addHolding('A', 'corporate', 10, d(900))
    await addHolding('B', 'government', 5)
    const model = new BondAnalyticsViewModel({
      portfolioID: portfolio.id, portfolios: store(), bonds: bondStore(), ladders: new LadderStore(t.database),
      strategies: new BondStrategyStore(t.database), registry: new ExchangeRegistry([fake]), preferences,
    })
    await model.load(NOW)
    return { model, fake }
  }

  it('loads schedules, prices, issuers and the curve, then reports', async () => {
    const { model, fake } = await makeModel()
    const report = model.report(NOW)
    expect(report.missing).toEqual([])
    expect(report.metrics.map((m) => m.priceSource)).toEqual(['MARKET', 'MARKET'])
    expect(report.concentration.issuers.map((s) => s.label)).toEqual(['А', 'Минфин России']) // the legal form dropped)
    expect(report.riskPoints.every((p) => p.spreadBp != null)).toBe(true)
    expect(report.categories.map((s) => s.key)).toEqual(['corporate', 'government'])
    // Issuers are cached on the bonds: the next load asks for none.
    expect(fake.issuerFetches).toBe(1)
    expect((await bondStore().bond('A', 'moex'))?.issuerName).toBe('ООО А')
    await model.load(NOW)
    expect(fake.issuerFetches).toBe(1)
  })

  it('flags the corporate issuer over 15 % and picks it for the default scenario', async () => {
    const { model } = await makeModel()
    const report = model.report(NOW)
    expect(report.concentration.overweight).toEqual(['10'])
    expect(model.scenarioIssuer(report)).toBe('10')
    const scenario = notNull(model.defaultScenario(report))
    expect(scenario.symbols).toEqual(['A'])
    model.setDefaultIssuer('1228')
    expect(model.defaultScenario(model.report(NOW))?.symbols).toEqual(['B'])
  })

  it('keeps tax and goal settings per portfolio', async () => {
    const { model } = await makeModel()
    model.updateSettings({ account: 'IIS_3', goalText: '1 000' })
    expect(AnalyticsSettings.load(preferences, portfolio.id)).toEqual({ account: 'IIS_3', rate: '0.13', goalText: '1 000' })
    const report = model.report(NOW)
    expectDec(model.tax(report, NOW).totalTax, '0')
    expectDec(model.couponTaxRate, '0')
    const goal = notNull(model.incomeGoal(report, NOW))
    expectDec(goal.target, '1000')
    model.updateSettings({ account: 'BROKERAGE', rate: '0.15' })
    expectDec(model.couponTaxRate, '0.15')
    expect(model.tax(model.report(NOW), NOW).totalTax.gt(0)).toBe(true)
  })

  it('bad stored settings fall back to the defaults', () => {
    preferences.putString(AnalyticsSettings.key('x'), '{"account":"OFFSHORE","rate":"0.5"}')
    expect(AnalyticsSettings.load(preferences, 'x')).toEqual(AnalyticsSettings.DEFAULT)
    preferences.putString(AnalyticsSettings.key('y'), 'not json')
    expect(AnalyticsSettings.load(preferences, 'y')).toEqual(AnalyticsSettings.DEFAULT)
  })

  it('stores a purchase date for ЛДВ', async () => {
    const { model } = await makeModel()
    await model.setPurchaseDate('A', Temporal.PlainDate.from('2020-01-15'))
    const saved = (await store().positions(portfolio.id)).find((p) => p.symbol === 'A')
    expect(saved?.purchaseDate?.toZonedDateTimeISO('Europe/Moscow').toPlainDate().toString()).toBe('2020-01-15')
    expect(model.tax(model.report(NOW), NOW).positions.find((p) => p.symbol === 'A')?.ldvApplies).toBe(true)
  })

  it('previews a purchase: before and after', async () => {
    const { model, fake } = await makeModel()
    fake.list.push({ ...bondSummary('C', 'Корп В', 'C', { lastPricePercent: d(100), accrued: null }), category: 'CORPORATE' })
    fake.flowsBySymbol.set('C', [coupon(mskDay(2027, 12, 6), '150'), principal(mskDay(2027, 12, 6), '1000')])
    fake.issuers.set('C', { id: '20', name: 'ООО В' })
    const preview = new PurchasePreviewModel(new ExchangeRegistry([fake]), 'MOEX', () => model.positions(NOW).positions)
    await preview.select(notNull(fake.list.find((b) => b.symbol === 'C')))
    expect(preview.impact('', '', NOW)).toBeNull()
    const impact = notNull(preview.impact('20', '', NOW))
    expect(impact.before).not.toBeNull()
    expect(impact.after.positionCount).toBe(3)
    expect(impact.after.value.gt(notNull(impact.before).value)).toBe(true)
    expect(impact.candidateYield).toBeCloseTo(0.15, 6)
    expect(impact.issuerOverweight).toBe(true) // 20 000 of ~34 500, not a state issuer
    // Adding more of a bond already held grows that position instead.
    await preview.select(notNull(fake.list.find((b) => b.symbol === 'A')))
    expect(notNull(preview.impact('5', '', NOW)).after.positionCount).toBe(2)
  })
})

describe('shortIssuerName', () => {
  it('drops the legal form and the quotes ISS spells out', () => {
    expect(shortIssuerName('открытое акционерное общество "Российские железные дороги"')).toBe('Российские железные дороги')
    expect(shortIssuerName('ПАО «Сбербанк»')).toBe('Сбербанк')
    expect(shortIssuerName('Министерство финансов Российской Федерации')).toBe('Министерство финансов Российской Федерации')
    expect(shortIssuerName('U.S. Department of the Treasury')).toBe('U.S. Department of the Treasury')
    expect(shortIssuerName('Аорта')).toBe('Аорта')
  })
})
