import type { Temporal } from 'temporal-polyfill'
import type { Decimal } from '../core/decimal'
import type { BondSummary } from '../exchange/Capabilities'
import { ExchangeRegistry } from '../exchange/ExchangeRegistry'
import { notNull } from '../exchange/testSupport'
import { BondStore } from '../persistence/BondStore'
import type { BondLadderEntity, BondPortfolioEntity, UUID } from '../persistence/Entities'
import { PortfolioStore } from '../persistence/PortfolioStore'
import { useStoreTest } from '../persistence/StoreTestSupport'
import { BondStrategyStore, LadderStore } from '../persistence/Stores'
import { d, expectDec } from '../test/support'
import { FakeBondAdapter, at, bondSummary, mskDay } from './BondFixtures'
import {
  BondBucketStrategyFactory, BondStrategyEditorViewModel, type BondStrategyKind, LadderEditorViewModel, LadderGrid,
  LadderStrategy, decodedPayload, rungSymbols,
} from './BondStrategies'

const NOW = mskDay(2026, 7, 5)

const plain = (symbol: string, name: string, maturity: Temporal.Instant | null): BondSummary =>
  bondSummary(symbol, name, symbol, {
    couponValue: null, couponPercent: null, couponPeriodDays: null, nextCoupon: null, maturity, accrued: null,
  })

const ms = (instants: Temporal.Instant[]) => instants.map((i) => i.epochMilliseconds)

describe('BondLadder (features)', () => {
  const t = useStoreTest()
  const ladderStore = () => new LadderStore(t.database)
  const bondStore = () => new BondStore(t.database)
  const portfolioStore = () => new PortfolioStore(t.database)
  let portfolio: BondPortfolioEntity

  const prepare = async () => {
    portfolio = await portfolioStore().createPortfolio({ name: 'Тестовый', exchangeIDRaw: 'moex' })
  }

  async function addPosition(symbol: string, name: string, maturity: Temporal.Instant | null, quantity: number, price: Decimal | null = null) {
    await bondStore().add({
      exchangeIDRaw: 'moex', symbol, isin: symbol, displayName: name, currencyCode: 'RUB', faceValue: d('1000'),
      couponValue: null, couponPercent: null, couponPeriodDays: 0, nextCouponDate: null, maturityDate: maturity,
      offerDate: null, buybackPrice: null, accruedInterest: null, isFavorite: false,
    })
    await portfolioStore().upsertPosition({ portfolioID: portfolio.id, exchangeIDRaw: 'moex', symbol, displayName: name, quantity, price, now: NOW })
  }

  const create = (termYears: number, now: Temporal.Instant = NOW, target: BondPortfolioEntity = portfolio): Promise<BondLadderEntity> =>
    LadderStrategy.createLadder({
      portfolio: target, termYears, stepMonths: 6, name: 'Лестница',
      ladderStore: ladderStore(), portfolioStore: portfolioStore(), bondStore: bondStore(), now,
    })

  const editor = async (id: UUID = portfolio.id) => {
    const model = new LadderEditorViewModel(id, ladderStore(), portfolioStore(), bondStore(), new ExchangeRegistry())
    await model.load()
    return model
  }

  it('rung targets step by months from the start date', () => {
    expect(ms(LadderGrid.targetDates(NOW, 6, 3))).toEqual(ms([mskDay(2027, 1, 5), mskDay(2027, 7, 5), mskDay(2028, 1, 5)]))
  })

  it("the ladder is created from this portfolio's positions", async () => {
    await prepare()
    await addPosition('NEAR', 'Близкая', mskDay(2027, 7, 20), 5, d('990.5')) // near rung 1 of 2y/6m
    await addPosition('FAR', 'Дальняя', mskDay(2041, 5, 15), 3) // far outside the grid
    const other = await portfolioStore().createPortfolio({ name: 'Другой', exchangeIDRaw: 'moex' })
    await portfolioStore().upsertPosition({ portfolioID: other.id, exchangeIDRaw: 'moex', symbol: 'ALIEN', displayName: 'Чужая', quantity: 1 })

    const ladder = await create(2)
    expect(ladder.portfolioID).toBe(portfolio.id)
    expect(ladder.rungCount).toBe(4)

    const model = await editor()
    expect(model.bonds(1).map((b) => b.symbol)).toEqual(['NEAR'])
    expect(model.bonds(1)[0].priceString).toBe('990.5')
    const seated = new Set([0, 1, 2, 3].flatMap((rung) => model.bonds(rung).map((b) => b.symbol)))
    expect(seated.has('FAR')).toBe(false)
    expect(seated.has('ALIEN')).toBe(false)
    // The left-out position is visible, not silently dropped.
    expect(model.unassignedPositions.map((p) => p.symbol)).toEqual(['FAR'])
  })

  it('edits stay a draft and reset re-seeds from the portfolio', async () => {
    await prepare()
    await addPosition('NEAR', 'Близкая', mskDay(2027, 7, 20), 5, d('990.5'))
    await create(2)
    const model = await editor()

    await model.removeBond(0, 1)
    expect(model.bonds(1)).toEqual([])
    expect((await portfolioStore().position('NEAR', portfolio.id))?.quantity).toBe(5) // untouched

    await model.resetToPortfolio()
    expect(model.bonds(1).map((b) => b.symbol)).toEqual(['NEAR'])
  })

  it('apply replaces the portfolio with the allocation', async () => {
    await prepare()
    await addPosition('NEAR', 'Близкая', mskDay(2027, 7, 20), 5, d('1000'))
    await addPosition('FAR', 'Дальняя', mskDay(2041, 5, 15), 3)
    await create(1, mskDay(2026, 7, 20)) // 2 rungs; NEAR -> rung 1
    const model = await editor()
    expect(await model.applyToPortfolio(false, NOW)).toBe(false) // no budget yet: a no-op

    await model.setBudget('100000')
    expect(await model.applyToPortfolio(false, NOW)).toBe(true)
    expect((await portfolioStore().position('NEAR', portfolio.id))?.quantity).toBe(50) // 50 000 / 1000
    expect(await portfolioStore().position('FAR', portfolio.id)).toBeNull()
  })

  it('apply can keep the bonds outside the ladder', async () => {
    await prepare()
    await addPosition('NEAR', 'Близкая', mskDay(2027, 7, 20), 5, d('1000'))
    await addPosition('FAR', 'Дальняя', mskDay(2041, 5, 15), 3)
    await create(1, mskDay(2026, 7, 20))
    const model = await editor()
    expect(model.emptyRungCount).toBe(1) // the confirmation warns about it

    await model.setBudget('100000')
    expect(await model.applyToPortfolio(true, NOW)).toBe(true)
    expect((await portfolioStore().position('NEAR', portfolio.id))?.quantity).toBe(50)
    expect((await portfolioStore().position('FAR', portfolio.id))?.quantity).toBe(3)
  })

  it('deleting the strategy removes the ladder, not the portfolio', async () => {
    await prepare()
    await addPosition('NEAR', 'Близкая', mskDay(2027, 7, 20), 5)
    await create(1)
    expect(await (await editor()).deleteStrategy()).toBe(true)
    expect(await ladderStore().ladder(portfolio.id)).toBeNull()
    expect((await portfolioStore().positions(portfolio.id)).length).toBe(1)
  })

  it('deleting the strategy converts a managed portfolio to manual', async () => {
    const managed = await portfolioStore().createPortfolio({ name: 'По стратегии', exchangeIDRaw: 'moex', isStrategyManaged: true })
    await create(1, NOW, managed)
    expect(await (await editor(managed.id)).deleteStrategy()).toBe(true)
    expect((await portfolioStore().portfolio(managed.id))?.isStrategyManaged).toBe(false)
  })

  it('a bond from the picker gets a cache row and a marked fallback price', async () => {
    await prepare()
    await create(1)
    const model = await editor()
    await model.addBond(plain('NEW', 'Новая', mskDay(2027, 1, 7)), 0)
    expect((await bondStore().bond('NEW', 'moex'))?.isFavorite).toBe(false)
    expect(rungSymbols(notNull(model.ladder)).has('NEW')).toBe(true)
    // No market price on the summary: it falls back to the face and the row is MARKED.
    expect(model.bonds(0).at(-1)?.priceString).toBe('1000')
    expect(model.bonds(0).at(-1)?.isPriceFallback).toBe(true)
    expect(model.hasFallbackPrices).toBe(true)

    // Typing a price clears the stale warning.
    await model.setPrice('980', 0, 0)
    expect(model.bonds(0).at(-1)?.isPriceFallback).toBeNull()
    expect(model.hasFallbackPrices).toBe(false)
  })

  it('a picked bond pre-fills the current market price plus accrued', async () => {
    await prepare()
    await create(1)
    const model = await editor()
    await model.addBond(bondSummary('TRD', 'Торгуемая', 'TRD', { maturity: mskDay(2027, 1, 7), accrued: d('12.5'), lastPricePercent: d('95.5') }), 0)
    // 1000 × 95.5 % + 12.5 НКД = 967.5; a real market price, no warning.
    expect(model.bonds(0)[0].priceString).toBe('967.5')
    expect(model.bonds(0)[0].isPriceFallback).toBeNull()
    expect(model.hasFallbackPrices).toBe(false)
  })

  it('the draft survives reopening', async () => {
    await prepare()
    await create(1)
    const model = await editor()
    await model.setBudget('100000')
    await model.addBond(plain('NEW', 'Новая', mskDay(2027, 1, 7)), 0)
    const reopened = await editor()
    expect(reopened.budgetText).toBe('100000')
    expect(reopened.bonds(0).map((b) => b.symbol)).toEqual(['NEW'])
  })

  it('rung candidates sit within a week of the target date', () => {
    const target = mskDay(2027, 7, 5)
    const bonds = [
      plain('IN', 'В окне', mskDay(2027, 7, 9)),
      plain('EDGE', 'На границе', mskDay(2027, 7, 12)),
      plain('OUT', 'Вне окна', mskDay(2027, 7, 20)),
      plain('NODATE', 'Без даты', null),
    ]
    expect(LadderEditorViewModel.candidates(bonds, target, '').map((b) => b.symbol)).toEqual(['IN', 'EDGE'])
    expect(LadderEditorViewModel.candidates(bonds, target, 'гран').map((b) => b.symbol)).toEqual(['EDGE'])
  })

  it("the budget splits across all rungs and a rung's slice across its bonds", async () => {
    await prepare()
    await create(1) // 2 rungs
    const model = await editor()
    await model.setBudget('100000')
    expect(model.output).toBeNull() // no bonds seated yet

    await model.addBond(plain('A', 'А', mskDay(2027, 1, 7)), 0)
    await model.addBond(plain('B', 'Б', mskDay(2027, 1, 3)), 0)
    await model.setPrice('1000', 0, 0)
    await model.setPrice('1000', 1, 0)

    const output = notNull(model.output)
    expectDec(output.perRungBudget, '50000')
    expect(output.rungAllocations.length).toBe(1) // the empty rung is a gap, not a row
    expect(output.rungAllocations[0].entries.map((e) => e.quantity)).toEqual([25, 25])
    expectDec(output.rungAllocations[0].cost, '50000')
    expectDec(output.totalCost, '50000')
    expectDec(output.remainder, '50000') // the empty rung's slice stays unspent

    // An invalid price on any seated bond kills the output.
    await model.setPrice('', 1, 0)
    expect(model.output).toBeNull()
  })
})

describe('BondStrategyEditorViewModel', () => {
  const t = useStoreTest()
  const base = at(1_750_000_000)
  const years = (n: number) => base.add({ hours: n * 365 * 24 })
  const strategyStore = () => new BondStrategyStore(t.database)
  const portfolioStore = () => new PortfolioStore(t.database)
  const bondStore = () => new BondStore(t.database)
  let portfolio: BondPortfolioEntity

  const prepare = async () => {
    portfolio = await portfolioStore().createPortfolio({ name: 'Тест', exchangeIDRaw: 'moex' })
  }

  async function addPosition(symbol: string, maturity: Temporal.Instant | null, price = '1000', nextCoupon: Temporal.Instant | null = null) {
    await bondStore().add({
      exchangeIDRaw: 'moex', symbol, isin: symbol, displayName: symbol, currencyCode: 'RUB', faceValue: d('1000'),
      couponValue: d('35'), couponPercent: d('7'), couponPeriodDays: 182, nextCouponDate: nextCoupon, maturityDate: maturity,
      offerDate: null, buybackPrice: null, accruedInterest: d('0'), isFavorite: false, now: base,
    })
    await portfolioStore().upsertPosition({ portfolioID: portfolio.id, exchangeIDRaw: 'moex', symbol, displayName: symbol, quantity: 10, price: d(price), now: base })
  }

  async function editor(
    kind: BondStrategyKind,
    registry = new ExchangeRegistry(),
    target: BondPortfolioEntity = portfolio,
    create = true,
  ): Promise<BondStrategyEditorViewModel> {
    if (create) {
      await BondBucketStrategyFactory.create({
        kind, portfolio: target, name: 'Имя', strategyStore: strategyStore(), portfolioStore: portfolioStore(), bondStore: bondStore(), now: base,
      })
    }
    const model = new BondStrategyEditorViewModel({
      portfolioID: target.id, kindRaw: kind, store: strategyStore(), portfolioStore: portfolioStore(), bondStore: bondStore(),
      registry, now: () => base,
    })
    await model.load()
    return model
  }

  it('bullet seeds only positions maturing inside the window', async () => {
    await prepare()
    await addPosition('NEAR', years(3))
    await addPosition('FAR', years(8))
    const model = await editor('bullet')
    expect(model.bucketCount).toBe(1)
    expect(model.bonds(0).map((b) => b.symbol)).toEqual(['NEAR'])
    expect(model.unassignedPositions.map((p) => p.symbol)).toEqual(['FAR'])
  })

  it('barbell classifies into short and long, skipping the middle', async () => {
    await prepare()
    await addPosition('SHORT', years(2))
    await addPosition('MID', years(6))
    await addPosition('LONG', years(12))
    const model = await editor('barbell')
    expect(model.bucketCount).toBe(2)
    expect(model.bonds(0).map((b) => b.symbol)).toEqual(['SHORT'])
    expect(model.bonds(1).map((b) => b.symbol)).toEqual(['LONG'])
    expect(model.unassignedPositions.map((p) => p.symbol)).toEqual(['MID'])
  })

  it('income takes every position and reports coverage', async () => {
    await prepare()
    await addPosition('AUG', years(5), '1000', at(1_755_000_000))
    const model = await editor('income')
    expect(model.bonds(0).map((b) => b.symbol)).toEqual(['AUG'])
    expect(model.coveredMonths.size).toBe(2) // a semiannual payer covers two months
  })

  it('barbell allocation splits the budget by the share', async () => {
    await prepare()
    await addPosition('SHORT', years(2))
    await addPosition('LONG', years(12))
    const model = await editor('barbell')
    await model.setShortShare(60)
    await model.setBudget('100000')
    const output = notNull(model.output)
    expect(output.bucketAllocations[0].entries[0].quantity).toBe(60)
    expect(output.bucketAllocations[1].entries[0].quantity).toBe(40)
    expectDec(output.totalCost, '100000')
    expectDec(output.remainder, '0')
  })

  it('parameters clamp to their ranges', async () => {
    await prepare()
    const model = await editor('barbell')
    await model.setShortShare(5)
    expect(model.payload.shortSharePercent).toBe(10)
    await model.setShortMaxYears(20)
    expect(model.payload.shortMaxYears).toBe(10)
    await model.setLongMinYears(2) // can't go below the short bucket's maximum
    expect(model.payload.longMinYears).toBe(10)
  })

  it('apply replaces the portfolio, keep spares the rest', async () => {
    await prepare()
    await addPosition('NEAR', years(3))
    await addPosition('FAR', years(8))
    const model = await editor('bullet')
    await model.setBudget('50000')

    expect(await model.applyToPortfolio(true)).toBe(true)
    expect(new Set((await portfolioStore().positions(portfolio.id)).map((p) => p.symbol))).toEqual(new Set(['NEAR', 'FAR']))
    expect((await portfolioStore().position('NEAR', portfolio.id))?.quantity).toBe(50) // 50 000 / 1000

    expect(await model.applyToPortfolio(false)).toBe(true)
    expect((await portfolioStore().positions(portfolio.id)).map((p) => p.symbol)).toEqual(['NEAR'])
  })

  it('reset re-seeds and edits persist into the entity', async () => {
    await prepare()
    await addPosition('NEAR', years(3))
    const model = await editor('bullet')
    await model.removeBond(0, 0)
    expect(model.bonds(0)).toEqual([])
    expect(decodedPayload(notNull(await strategyStore().strategy(portfolio.id, 'bullet'))).buckets[0]).toEqual([])

    await model.resetToPortfolio()
    expect(model.bonds(0).map((b) => b.symbol)).toEqual(['NEAR'])

    // A fresh editor over the same row restores the state.
    expect((await editor('bullet', undefined, undefined, false)).bonds(0).map((b) => b.symbol)).toEqual(['NEAR'])
  })

  it('deleting the strategy converts a managed portfolio to manual', async () => {
    const managed = await portfolioStore().createPortfolio({ name: 'По стратегии', exchangeIDRaw: 'moex', isStrategyManaged: true })
    const model = await editor('bullet', undefined, managed)
    expect(await model.deleteStrategy()).toBe(true)
    expect(await strategyStore().strategies(managed.id)).toEqual([])
    expect((await portfolioStore().portfolio(managed.id))?.isStrategyManaged).toBe(false)
  })

  it('income auto-fill greedily covers the open months', async () => {
    await prepare()
    const far = at(1_950_000_000)
    // Market bonds with next coupons spaced 30 days apart, each covering 2 months.
    const list = Array.from({ length: 6 }, (_, index) =>
      bondSummary(`M${index + 1}`, `M${index + 1}`, `M${index + 1}`, {
        accrued: d('0'), listingLevel: null, nextCoupon: base.add({ hours: (index * 30 + 5) * 24 }), maturity: far,
      }))
    const model = await editor('income', new ExchangeRegistry([new FakeBondAdapter({ list })]))
    expect(await model.autoFillIncome()).toBe(true)
    expect(model.coveredMonths.size).toBe(12)
    expect(model.bonds(0).length).toBe(6)
  })

  it("candidates respect the bucket's window and what's seated", async () => {
    await prepare()
    const list = [
      bondSummary('IN', 'В окне', 'IN', { maturity: years(3) }),
      bondSummary('OUT', 'Вне окна', 'OUT', { maturity: years(9) }),
    ]
    const model = await editor('bullet', new ExchangeRegistry([new FakeBondAdapter({ list })]))
    expect((await model.candidates(0, '')).map((b) => b.symbol)).toEqual(['IN'])
    await model.addBond(list[0], 0)
    expect(await model.candidates(0, '')).toEqual([])
  })

  it('the payload round-trips in the Android JSON shape (web)', async () => {
    await prepare()
    const model = await editor('barbell')
    await model.setShortShare(70)
    const json = JSON.parse(notNull(await strategyStore().strategy(portfolio.id, 'barbell')).payloadJSON)
    expect(json).toEqual({ buckets: [[], []], shortSharePercent: 70, shortMaxYears: 3, longMinYears: 10 })
  })
})
