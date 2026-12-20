import type { Temporal } from 'temporal-polyfill'
import { describe, expect, it } from 'vitest'
import type { BondCashFlow } from '../core/bonds/BondCashFlow'
import { BondStore, cashFlows } from './BondStore'
import { BondEntity } from './Entities'
import { PortfolioStore } from './PortfolioStore'
import { at, d, expectDec, expectInstant, useStoreTest } from './StoreTestSupport'
import { BondStrategyStore, LadderStore } from './Stores'

describe('BondStore', () => {
  const t = useStoreTest()
  const store = () => new BondStore(t.database)

  const addSample = (s: BondStore, symbol = 'SU26238RMFS4', name = 'ОФЗ 26238', now: Temporal.Instant = at(1)) =>
    s.add({
      exchangeIDRaw: 'moex', symbol, isin: 'RU000A1038V6', displayName: name,
      currencyCode: 'RUB', faceValue: d('1000'), couponValue: d('35.4'), couponPercent: d('7.1'),
      couponPeriodDays: 182, nextCouponDate: at(1_790_000_000), maturityDate: at(2_250_000_000),
      offerDate: null, buybackPrice: null, accruedInterest: d('17.7'), listingLevel: 1, now,
    })

  it('add stores the snapshot fields', async () => {
    const s = store()
    await addSample(s)
    const bonds = await s.bonds('moex')
    expect(bonds.length).toBe(1)
    const bond = bonds[0]
    expect(bond.symbol).toBe('SU26238RMFS4')
    expectDec(bond.couponValue, '35.4')
    expect(bond.couponPeriodDays).toBe(182)
    expectDec(bond.accruedInterest, '17.7')
    expect(bond.listingLevel).toBe(1)
  })

  it('re-adding updates in place and keeps the roles', async () => {
    const s = store()
    const first = await addSample(s, undefined, undefined, at(1))
    const flagged = await s.saveCashFlows({
      bond: await s.setFavorite(first, false),
      flows: [{ date: at(100), amount: d('1'), kind: 'COUPON' }],
    })

    await addSample(s, undefined, 'ОФЗ 26238 (обновл.)', at(50))

    const all = await s.all()
    expect(all.length).toBe(1)
    const bond = all[0]
    expect(bond.id).toBe(flagged.id)
    expect(bond.displayName).toBe('ОФЗ 26238 (обновл.)')
    expectInstant(bond.snapshotUpdatedAt, at(50))
    expectInstant(bond.createdAt, at(1))
    expect(bond.isFavorite).toBe(false)
    expect(cashFlows(bond).length).toBe(1)
  })

  it('the cash flow schedule round-trips exactly', async () => {
    const s = store()
    const bond = await addSample(s)
    const flows: BondCashFlow[] = [
      { date: at(1_790_000_000), amount: d('35.4'), kind: 'COUPON', isEstimated: false },
      { date: at(1_806_000_000), amount: d('35.40'), kind: 'COUPON', isEstimated: true },
      { date: at(2_250_000_000), amount: d('1000'), kind: 'PRINCIPAL', isEstimated: false },
    ]
    await s.saveCashFlows({ bond, flows, hasUndeterminedCoupons: true, updatedAt: at(1_780_000_000) })

    const reloaded = await s.bond('SU26238RMFS4', 'moex')
    expect(reloaded).not.toBeNull()
    expectInstant(reloaded!.flowsUpdatedAt, at(1_780_000_000))
    expect(reloaded!.hasUndeterminedCoupons).toBe(true)
    const decoded = cashFlows(reloaded!)
    expect(decoded.map((f) => [f.date.epochMilliseconds, f.amount.toString(), f.kind, f.isEstimated])).toEqual(
      flows.map((f) => [f.date.epochMilliseconds, f.amount.toString(), f.kind, f.isEstimated]),
    )
  })

  it('missing or corrupt schedules decode safely', () => {
    expect(cashFlows(BondEntity())).toEqual([])
    expect(cashFlows(BondEntity({ cashFlowsJSON: 'not json' }))).toEqual([])
    const tolerant = cashFlows(
      BondEntity({
        cashFlowsJSON: '[{"date":1000,"amount":"35.4","kind":"coupon"},{"date":1000,"amount":"bad","kind":"coupon"}]',
      }),
    )
    expect(tolerant.length).toBe(1)
    expect(tolerant[0].isEstimated).toBe(false)
  })

  it('reorder persists the explicit order', async () => {
    const s = store()
    const first = await addSample(s, 'A', 'A', at(1))
    const second = await addSample(s, 'B', 'B', at(2))
    await s.reorder([first, second])
    expect((await s.all()).map((b) => b.symbol)).toEqual(['A', 'B'])
    await s.reorder([second, first])
    expect((await s.all()).map((b) => b.symbol)).toEqual(['B', 'A'])
  })

  it('un-starring keeps a row referenced by a position and deletes one without', async () => {
    const s = store()
    await s.removeFromFavorites(await addSample(s, 'HELD'), true)
    expect((await s.bond('HELD', 'moex'))?.isFavorite).toBe(false)

    await s.removeFromFavorites(await addSample(s, 'WATCH'), false)
    expect(await s.bond('WATCH', 'moex')).toBeNull()
  })

  it('favorites exclude non-favorite rows', async () => {
    const s = store()
    await addSample(s, 'FAV')
    await s.setFavorite(await addSample(s, 'CACHE'), false)
    expect((await s.favorites('moex')).map((b) => b.symbol)).toEqual(['FAV'])
  })

  it('purgeOrphans keeps favorites and position-referenced rows', async () => {
    const s = store()
    await addSample(s, 'FAV')
    await s.setFavorite(await addSample(s, 'POS'), false)
    await s.setFavorite(await addSample(s, 'ORPH'), false)

    await s.purgeOrphans('moex', new Set(['POS']))

    expect(await s.bond('FAV', 'moex')).not.toBeNull()
    expect(await s.bond('POS', 'moex')).not.toBeNull()
    expect(await s.bond('ORPH', 'moex')).toBeNull()
  })

  it('delete removes the bond', async () => {
    const s = store()
    await s.delete(await addSample(s))
    expect(await s.all()).toEqual([])
  })
})

describe('PortfolioStore', () => {
  const t = useStoreTest()
  const stores = () => ({
    store: new PortfolioStore(t.database),
    ladders: new LadderStore(t.database),
    strategies: new BondStrategyStore(t.database),
  })

  it('portfolios are per exchange, oldest first', async () => {
    const { store } = stores()
    const first = await store.createPortfolio({ name: 'Мой портфель', exchangeIDRaw: 'moex', now: at(1000) })
    await store.createPortfolio({ name: 'Пенсионный', exchangeIDRaw: 'moex', now: at(2000) })
    expect((await store.portfolios('moex')).map((p) => p.name)).toEqual(['Мой портфель', 'Пенсионный'])

    await store.rename(first, 'Основной')
    expect((await store.portfolios('moex'))[0].name).toBe('Основной')
  })

  it('positions upsert per portfolio and symbol, and a null price keeps the stored one', async () => {
    const { store } = stores()
    const portfolio = await store.createPortfolio({ name: 'П', exchangeIDRaw: 'moex' })
    await store.upsertPosition({ portfolioID: portfolio.id, exchangeIDRaw: 'moex', symbol: 'SU26238RMFS4', displayName: 'ОФЗ 26238', quantity: 10, price: d('547.5') })
    await store.upsertPosition({ portfolioID: portfolio.id, exchangeIDRaw: 'moex', symbol: 'SU26238RMFS4', displayName: 'ОФЗ 26238', quantity: 12, price: null })
    const positions = await store.positions(portfolio.id)
    expect(positions.length).toBe(1)
    expect(positions[0].quantity).toBe(12)
    expectDec(positions[0].purchasePricePerBond, '547.5')
  })

  it('negative quantity and price clamp to zero', async () => {
    const { store } = stores()
    const portfolio = await store.createPortfolio({ name: 'П', exchangeIDRaw: 'moex' })
    const position = await store.upsertPosition({ portfolioID: portfolio.id, exchangeIDRaw: 'moex', symbol: 'A', displayName: 'А', quantity: -5, price: d('-1') })
    expect(position.quantity).toBe(0)
    expectDec(position.purchasePricePerBond, '0')
    expect((await store.setQuantity(position, -1)).quantity).toBe(0)
    expectDec((await store.setPrice(position, d('-2'))).purchasePricePerBond, '0')
  })

  it('the same bond holds independent positions in different portfolios', async () => {
    const { store } = stores()
    const main = await store.createPortfolio({ name: 'Основной', exchangeIDRaw: 'moex' })
    const pension = await store.createPortfolio({ name: 'Пенсионный', exchangeIDRaw: 'moex' })
    await store.upsertPosition({ portfolioID: main.id, exchangeIDRaw: 'moex', symbol: 'A', displayName: 'А', quantity: 10 })
    await store.upsertPosition({ portfolioID: pension.id, exchangeIDRaw: 'moex', symbol: 'A', displayName: 'А', quantity: 3 })
    expect((await store.position('A', main.id))?.quantity).toBe(10)
    expect((await store.position('A', pension.id))?.quantity).toBe(3)
    expect((await store.allPositions('moex')).length).toBe(2)
    expect(await store.positionSymbols('moex')).toEqual(new Set(['A']))
  })

  it('duplicating a manual portfolio copies the positions, not the ladder', async () => {
    const { store, ladders } = stores()
    const original = await store.createPortfolio({ name: 'Основной', exchangeIDRaw: 'moex' })
    await store.upsertPosition({ portfolioID: original.id, exchangeIDRaw: 'moex', symbol: 'A', displayName: 'А', quantity: 10, price: d('990.5') })
    await ladders.create({ exchangeIDRaw: 'moex', portfolioID: original.id, name: 'Лестница', startDate: at(1), stepMonths: 6, rungCount: 4 })

    const copy = await store.duplicatePortfolio(original, 'Основной (копия)')

    const copiedPositions = await store.positions(copy.id)
    expect(copiedPositions.length).toBe(1)
    const copied = copiedPositions[0]
    expect(copied.symbol).toBe('A')
    expect(copied.quantity).toBe(10)
    expectDec(copied.purchasePricePerBond, '990.5')
    expect(await ladders.ladder(copy.id)).toBeNull()
    expect((await store.positions(original.id)).length).toBe(1)
  })

  it('duplicating a strategy-managed portfolio copies the flag and the drafts', async () => {
    const { store, ladders, strategies } = stores()
    const original = await store.createPortfolio({ name: 'По стратегии', exchangeIDRaw: 'moex', isStrategyManaged: true })
    await store.upsertPosition({ portfolioID: original.id, exchangeIDRaw: 'moex', symbol: 'A', displayName: 'А', quantity: 10 })
    await ladders.create({ exchangeIDRaw: 'moex', portfolioID: original.id, name: 'Лестница', startDate: at(1), stepMonths: 6, rungCount: 4, budget: d('100000'), rungsJSON: '[[]]' })
    await strategies.create({ exchangeIDRaw: 'moex', portfolioID: original.id, kindRaw: 'bullet', name: 'Пуля', budget: d('50000'), payloadJSON: '{}' })

    const copy = await store.duplicatePortfolio(original, 'Копия')

    expect(copy.isStrategyManaged).toBe(true)
    expect((await store.positions(copy.id)).map((p) => p.symbol)).toEqual(['A'])
    const ladder = await ladders.ladder(copy.id)
    expect(ladder).not.toBeNull()
    expectDec(ladder!.budget, '100000')
    expect(ladder!.rungsJSON).toBe('[[]]')
    const copiedStrategies = await strategies.strategies(copy.id)
    expect(copiedStrategies.length).toBe(1)
    expect(copiedStrategies[0].kindRaw).toBe('bullet')
    expect(copiedStrategies[0].payloadJSON).toBe('{}')
    // The original keeps its own drafts.
    expect(await ladders.ladder(original.id)).not.toBeNull()
    expect((await strategies.strategies(original.id)).length).toBe(1)
  })

  it('setStrategyManaged flips the portfolio type', async () => {
    const { store } = stores()
    const portfolio = await store.createPortfolio({ name: 'П', exchangeIDRaw: 'moex', isStrategyManaged: true })
    await store.setStrategyManaged(portfolio, false)
    expect((await store.portfolio(portfolio.id))?.isStrategyManaged).toBe(false)
  })

  it('deleting a portfolio cascades to its positions and ladder', async () => {
    const { store, ladders } = stores()
    const portfolio = await store.createPortfolio({ name: 'П', exchangeIDRaw: 'moex' })
    const other = await store.createPortfolio({ name: 'Другой', exchangeIDRaw: 'moex' })
    await store.upsertPosition({ portfolioID: portfolio.id, exchangeIDRaw: 'moex', symbol: 'A', displayName: 'А', quantity: 5 })
    await store.upsertPosition({ portfolioID: other.id, exchangeIDRaw: 'moex', symbol: 'B', displayName: 'Б', quantity: 1 })
    await ladders.create({ exchangeIDRaw: 'moex', portfolioID: portfolio.id, name: 'Лестница', startDate: at(1), stepMonths: 6, rungCount: 4 })

    await store.deletePortfolio(portfolio)

    expect((await store.portfolios('moex')).map((p) => p.name)).toEqual(['Другой'])
    expect((await store.allPositions('moex')).map((p) => p.symbol)).toEqual(['B'])
    expect(await ladders.ladder(portfolio.id)).toBeNull()
  })

  it('hasPosition sees only live positions', async () => {
    const { store } = stores()
    const portfolio = await store.createPortfolio({ name: 'П', exchangeIDRaw: 'moex' })
    const position = await store.upsertPosition({ portfolioID: portfolio.id, exchangeIDRaw: 'moex', symbol: 'A', displayName: 'А', quantity: 5 })
    expect(await store.hasPosition('A', 'moex')).toBe(true)
    await store.setQuantity(position, 0)
    expect(await store.hasPosition('A', 'moex')).toBe(false)
  })
})
