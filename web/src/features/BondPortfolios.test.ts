import { Temporal } from 'temporal-polyfill'
import type { BondCashFlow } from '../core/bonds/BondCashFlow'
import type { Decimal } from '../core/decimal'
import { ExchangeRegistry } from '../exchange/ExchangeRegistry'
import { notNull } from '../exchange/testSupport'
import { BondStore, cashFlows } from '../persistence/BondStore'
import type { BondEntity, BondPortfolioEntity } from '../persistence/Entities'
import { PortfolioStore } from '../persistence/PortfolioStore'
import { useStoreTest } from '../persistence/StoreTestSupport'
import { BondStrategyStore, LadderStore } from '../persistence/Stores'
import { d, expectDec } from '../test/support'
import { FakeBondAdapter, at, bondSummary, coupon, flowValues, mskDay, principal } from './BondFixtures'
import { BondPortfolioViewModel, MonthGrid, PortfolioListViewModel, initialPortfolioID, lastPortfolioKey } from './BondPortfolios'
import { encodeRungs } from './BondStrategies'

const NOW = mskDay(2026, 7, 5)

describe('PortfolioListViewModel', () => {
  const t = useStoreTest()
  const store = () => new PortfolioStore(t.database)
  const ladders = () => new LadderStore(t.database)
  const strategies = () => new BondStrategyStore(t.database)
  const makeModel = () => new PortfolioListViewModel(store(), 'MOEX', ladders(), strategies())

  it('is not loaded until the first reload, even with no portfolios (web)', async () => {
    const model = makeModel()
    expect(model.isLoaded).toBe(false)
    await model.reload()
    expect(model.isLoaded).toBe(true)
    expect(model.rows).toEqual([])
  })

  it('opens the last opened portfolio while it exists, else the first (web)', () => {
    expect(initialPortfolioID('b', ['a', 'b'])).toBe('b')
    expect(initialPortfolioID('gone', ['a', 'b'])).toBe('a')
    expect(initialPortfolioID(null, ['a', 'b'])).toBe('a')
    expect(initialPortfolioID('a', [])).toBeNull()
    expect(lastPortfolioKey('MOEX')).toBe('bonds.portfolio.moex')
    expect(lastPortfolioKey('CME')).not.toBe(lastPortfolioKey('MOEX'))
  })

  it('create trims the name and falls back to the default', async () => {
    const model = makeModel()
    await model.create('  Пенсионный  ', 'Мой портфель')
    await model.create('   ', 'Мой портфель')
    expect(new Set(model.portfolios.map((p) => p.name))).toEqual(new Set(['Пенсионный', 'Мой портфель']))
  })

  it('delete removes the portfolio and its positions', async () => {
    const model = makeModel()
    const portfolio = await model.create('П', 'д')
    await store().upsertPosition({ portfolioID: portfolio.id, exchangeIDRaw: 'moex', symbol: 'A', displayName: 'А', quantity: 5, price: d('100') })
    await model.reload()
    expect(model.rows[0].positionCount).toBe(1)
    expectDec(model.rows[0].totalCost, '500')

    await model.delete(portfolio)
    expect(model.portfolios).toEqual([])
    expect(await store().allPositions('moex')).toEqual([])
  })

  it('duplicate uses the chosen name, blank falls back to the suggestion', async () => {
    const model = makeModel()
    const original = await model.create('Основной', 'д')
    expect((await model.duplicate(original, '  Эксперимент  ', 'Копия')).name).toBe('Эксперимент')
    expect((await model.duplicate(original, '   ', 'Копия')).name).toBe('Копия')
    expect(model.portfolios.length).toBe(3)
  })

  it("rows surface the managing strategy's name, manual stay bare", async () => {
    const model = makeModel()
    const manual = await model.create('Ручной', 'д')
    const withBucket = await model.create('Пуля-портфель', 'д', true, at(2))
    await strategies().create({ exchangeIDRaw: 'moex', portfolioID: withBucket.id, kindRaw: 'bullet', name: 'Пуля' })
    const withLadder = await model.create('Лестничный', 'д', true, at(3))
    await ladders().create({ exchangeIDRaw: 'moex', portfolioID: withLadder.id, name: 'Лестница: 5 лет', startDate: NOW, stepMonths: 6, rungCount: 10 })
    await model.reload()

    const nameOf = (portfolio: BondPortfolioEntity) => model.rows.find((r) => r.portfolio.id === portfolio.id)?.strategyName
    expect(nameOf(manual)).toBeNull()
    expect(nameOf(withBucket)).toBe('Пуля')
    expect(nameOf(withLadder)).toBe('Лестница: 5 лет')
  })

  it('the list is scoped to its exchange', async () => {
    await store().createPortfolio({ name: 'US', exchangeIDRaw: 'cme' })
    const model = makeModel()
    await model.reload()
    expect(model.portfolios).toEqual([])
  })
})

describe('BondPortfolioViewModel', () => {
  const t = useStoreTest()
  const store = () => new PortfolioStore(t.database)
  const bondStore = () => new BondStore(t.database)
  const ladderStore = () => new LadderStore(t.database)
  const strategyStore = () => new BondStrategyStore(t.database)
  let portfolio: BondPortfolioEntity

  const prepare = async () => {
    portfolio = await store().createPortfolio({ name: 'Тестовый', exchangeIDRaw: 'moex' })
  }

  const makeModel = async (registry = new ExchangeRegistry()) => {
    const model = new BondPortfolioViewModel(portfolio.id, store(), bondStore(), ladderStore(), strategyStore(), registry)
    await model.reload()
    return model
  }

  async function addCachedBond(symbol: string, name: string, flows: BondCashFlow[] | null = null, isFavorite = false): Promise<BondEntity> {
    const bond = await bondStore().add({
      exchangeIDRaw: 'moex', symbol, isin: symbol, displayName: name, currencyCode: 'RUB', faceValue: d('1000'),
      couponValue: d('35.4'), couponPercent: d('7.1'), couponPeriodDays: 182, nextCouponDate: null,
      maturityDate: mskDay(2028, 8, 10), offerDate: null, buybackPrice: null, accruedInterest: null, listingLevel: 1,
      categoryRaw: 'government', isFavorite, now: NOW,
    })
    return flows != null ? bondStore().saveCashFlows({ bond, flows, updatedAt: NOW }) : bond
  }

  const addPosition = (symbol: string, name: string, quantity: number, price: Decimal | null = null) =>
    store().upsertPosition({ portfolioID: portfolio.id, exchangeIDRaw: 'moex', symbol, displayName: name, quantity, price, now: NOW })

  it('positions belong to this portfolio only', async () => {
    await prepare()
    await addCachedBond('A', 'А')
    await addPosition('A', 'А', 10)
    const other = await store().createPortfolio({ name: 'Другой', exchangeIDRaw: 'moex' })
    await store().upsertPosition({ portfolioID: other.id, exchangeIDRaw: 'moex', symbol: 'B', displayName: 'Б', quantity: 5 })

    const model = await makeModel()
    expect(model.positions.map((p) => p.symbol)).toEqual(['A'])
    expect(model.isHeld('A')).toBe(true)
    expect(model.isHeld('B')).toBe(false)
  })

  it('edits persist and cleared positions leave on reload', async () => {
    await prepare()
    await addCachedBond('A', 'А')
    await addPosition('A', 'А', 15)
    const model = await makeModel()
    expect(model.quantityTexts.get('A')).toBe('15')

    await model.setQuantityText('7', 'A')
    await model.setPriceText('1017,7', 'A')
    const position = notNull(await store().position('A', portfolio.id))
    expect(position.quantity).toBe(7)
    expectDec(position.purchasePricePerBond, '1017.7')
    expectDec(model.positionCost(position), '7123.9')
    expectDec(model.totalCost(), '7123.9')

    // Clearing keeps the row visible until reload (no mid-edit deletion)...
    await model.setQuantityText('', 'A')
    expect(model.positions.length).toBe(1)
    // ...after reload the position AND the unreferenced cache row are gone.
    await model.reload()
    expect(model.positions).toEqual([])
    expect(await store().position('A', portfolio.id)).toBeNull()
    expect(await bondStore().bond('A', 'moex')).toBeNull()
  })

  it('reload keeps the cache row of a favorite whose position was cleared', async () => {
    await prepare()
    await addCachedBond('FAV', 'Избранная', null, true)
    await addPosition('FAV', 'Избранная', 3)
    const model = await makeModel()
    await model.removePositionOf('FAV')
    expect(model.positions).toEqual([])
    expect(await bondStore().bond('FAV', 'moex')).not.toBeNull()
  })

  it('reload keeps cache rows a strategy draft references', async () => {
    await prepare()
    await addCachedBond('DRAFT', 'В черновике')
    const rungs = encodeRungs([[{ symbol: 'DRAFT', displayName: 'В черновике', maturityDate: null, priceString: '1000', isPriceFallback: null }]])
    await ladderStore().create({ exchangeIDRaw: 'moex', portfolioID: portfolio.id, name: 'Л', startDate: NOW, stepMonths: 6, rungCount: 1, rungsJSON: rungs })
    await makeModel()
    expect(await bondStore().bond('DRAFT', 'moex')).not.toBeNull()
  })

  it('adding from search creates a holding-only row and the position', async () => {
    await prepare()
    const model = await makeModel()
    expect(await model.addPosition(bondSummary('NEW', 'Новая'), 12, d('1017.7'), NOW)).toBe(true)
    const position = notNull(await store().position('NEW', portfolio.id))
    expect(position.quantity).toBe(12)
    expectDec(position.purchasePricePerBond, '1017.7')
    expect((await bondStore().bond('NEW', 'moex'))?.isFavorite).toBe(false)

    // Quantity is mandatory.
    expect(await model.addPosition(bondSummary('ZERO', 'Ноль'), 0, null, NOW)).toBe(false)
    expect(await store().position('ZERO', portfolio.id)).toBeNull()
  })

  it('the calendar merges positions by date scaled by quantity', async () => {
    await prepare()
    await addCachedBond('A', 'Бонд А', [coupon(mskDay(2026, 8, 10), '30'), principal(mskDay(2026, 9, 9), '1000')])
    await addCachedBond('B', 'Бонд Б', [coupon(mskDay(2026, 8, 10), '40'), coupon(mskDay(2026, 8, 25), '40')])
    await addPosition('A', 'Бонд А', 10)
    await addPosition('B', 'Бонд Б', 5)

    const model = await makeModel()
    const months = model.monthSections(NOW)
    expect(months.length).toBe(2)
    expectDec(months[0].payments[0].amount, '500') // 10×30 + 5×40
    expect(months[0].payments[0].sources).toEqual(['Бонд А', 'Бонд Б'])
    expectDec(months[0].total, '700')
    expectDec(months[1].total, '10000')
    expectDec(model.totalIncome(NOW), '10700')
    expect(model.nextPayment(NOW)?.date.equals(mskDay(2026, 8, 10))).toBe(true)
  })

  it('weekend coupons appear on the next business day', async () => {
    await prepare()
    // 2026-07-05 (== NOW) is a Sunday: the payout really lands Monday.
    await addCachedBond('SUN', 'Воскресная', [coupon(mskDay(2026, 7, 5), '10')])
    await addPosition('SUN', 'Воскресная', 10)
    const next = notNull((await makeModel()).nextPayment(NOW))
    expect(next.date.equals(mskDay(2026, 7, 6))).toBe(true)
    expectDec(next.amount, '100')
  })

  it('annual yield is next-year coupons over the cost basis, skipping positions without data', async () => {
    await prepare()
    // 10 bonds @ 900: two coupons of 35 land within a year (the third is past the horizon, the
    // principal is a capital return, not income).
    await addCachedBond('A', 'А', [
      coupon(mskDay(2026, 10, 1), '35'), coupon(mskDay(2027, 4, 1), '35'),
      coupon(mskDay(2027, 10, 1), '35'), principal(mskDay(2028, 8, 10), '1000'),
    ])
    await addPosition('A', 'А', 10, d('900'))
    await addCachedBond('B', 'Б') // no schedule: skipped from BOTH sides
    await addPosition('B', 'Б', 100, d('500'))

    const yieldPercent = notNull((await makeModel()).approximateAnnualYieldPercent(NOW))
    expect(yieldPercent.gt(d('7.77')) && yieldPercent.lt(d('7.78')), String(yieldPercent)).toBe(true)
  })

  it('annual yield falls back to the face value', async () => {
    await prepare()
    await addCachedBond('A', 'А', [coupon(mskDay(2026, 10, 1), '40')])
    await addPosition('A', 'А', 5) // face 1000
    expectDec((await makeModel()).approximateAnnualYieldPercent(NOW), '4') // 40 × 5 / (1000 × 5)
  })

  it('delete removes the portfolio with its positions and strategy', async () => {
    await prepare()
    await addCachedBond('A', 'А')
    await addPosition('A', 'А', 3)
    await strategyStore().create({ exchangeIDRaw: 'moex', portfolioID: portfolio.id, kindRaw: 'bullet', name: 'Пуля' })
    expect(await (await makeModel()).deletePortfolio()).toBe(true)
    expect(await store().portfolios('moex')).toEqual([])
    expect(await store().allPositions('moex')).toEqual([])
    expect(await strategyStore().all('moex')).toEqual([])
  })

  it('rename trims and ignores blank input', async () => {
    await prepare()
    const model = await makeModel()
    await model.rename('  Новый портфель  ')
    expect(model.portfolio?.name).toBe('Новый портфель')
    await model.rename('   ')
    expect((await store().portfolio(portfolio.id))?.name).toBe('Новый портфель')
  })

  it('duplicate returns the copy under the final name', async () => {
    await prepare()
    const model = await makeModel()
    expect((await model.duplicate(' ', 'Копия', NOW))?.name).toBe('Копия')
    expect(model.portfolioCount).toBe(2)
  })

  it('missing schedules are fetched and cached', async () => {
    await prepare()
    await addCachedBond('A', 'Бонд А')
    await addPosition('A', 'Бонд А', 3)
    const flows = [coupon(mskDay(2026, 8, 10), '30')]
    const model = await makeModel(new ExchangeRegistry([new FakeBondAdapter({ flowsBySymbol: { A: flows } })]))
    await model.loadMissingSchedules(NOW)
    expect(flowValues(cashFlows(notNull(await bondStore().bond('A', 'moex'))))).toEqual(flowValues(flows))
    expectDec(model.totalIncome(NOW), '90')
  })

  it('a dry cache refetches', async () => {
    await prepare()
    // Cached long ago, ends before NOW: the coupon-reset truncation.
    const bond = await addCachedBond('A', 'Бонд А')
    await bondStore().saveCashFlows({ bond, flows: [coupon(mskDay(2026, 6, 1), '30')], updatedAt: mskDay(2026, 2, 1) })
    await addPosition('A', 'Бонд А', 2)
    const fresh = [coupon(mskDay(2026, 6, 1), '30'), coupon(mskDay(2026, 12, 1), '45')]
    const model = await makeModel(new ExchangeRegistry([new FakeBondAdapter({ flowsBySymbol: { A: fresh } })]))
    expectDec(model.totalIncome(NOW), '0') // the reported bug
    await model.loadMissingSchedules(NOW)
    expectDec(model.totalIncome(NOW), '90') // 45 × 2, future only
  })

  it('a dry cache fetched within the last day is left alone', async () => {
    await prepare()
    const bond = await addCachedBond('A', 'Бонд А')
    await bondStore().saveCashFlows({ bond, flows: [coupon(mskDay(2026, 6, 1), '30')], updatedAt: NOW })
    await addPosition('A', 'Бонд А', 2)
    const model = await makeModel(new ExchangeRegistry([new FakeBondAdapter({ flowsBySymbol: { A: [coupon(mskDay(2026, 12, 1), '45')] } })]))
    await model.loadMissingSchedules(NOW)
    expectDec(model.totalIncome(NOW), '0') // the fresh-but-dry cache means the bond has matured
  })

  it('search finds bonds of the market by name', async () => {
    await prepare()
    const model = await makeModel(new ExchangeRegistry([new FakeBondAdapter({
      list: [bondSummary('B', 'Бонд Б', 'B'), bondSummary('A', 'Бонд А', 'A')],
    })]))
    await model.search('бонд')
    expect(model.searchResults.map((s) => s.symbol)).toEqual(['A', 'B'])
    await model.search(' ')
    expect(model.searchResults).toEqual([])
  })
})

describe('MonthGrid', () => {
  it('cells align day one to its weekday column', () => {
    // August 2026 starts on a Saturday.
    const august = Temporal.PlainYearMonth.from({ year: 2026, month: 8 })
    const cells = MonthGrid.monthCells(august, 1)
    expect(cells.slice(0, 5).every((c) => c === null)).toBe(true)
    expect(cells[5]).toBe(1)
    expect(cells.length).toBe(5 + 31)
    expect(cells.at(-1)).toBe(31)

    const sundayFirst = MonthGrid.monthCells(august, 7)
    expect(sundayFirst.slice(0, 6).every((c) => c === null)).toBe(true)
    expect(sundayFirst[6]).toBe(1)
  })

  it('weekday symbols rotate to the first day', () => {
    const symbols = MonthGrid.weekdaySymbols(1, 'ru-RU')
    expect(symbols.length).toBe(7)
    expect(symbols[0]).toBe('П')
    expect(symbols.at(-1)).toBe('В')
  })

  it('the first day of the week follows the locale (web)', () => {
    expect(MonthGrid.firstDayOfWeek('ru-RU')).toBe(1)
    expect(MonthGrid.firstDayOfWeek('en-US')).toBe(7)
  })
})
