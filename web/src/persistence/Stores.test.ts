import { Temporal } from 'temporal-polyfill'
import { describe, expect, it } from 'vitest'
import type { ContractSpec } from '../core/ContractSpec'
import { randomUUID } from './Entities'
import { PortfolioStore } from './PortfolioStore'
import { at, d, expectDec, expectInstant, useStoreTest } from './StoreTestSupport'
import {
  BondStrategyStore,
  CalcDraftStore,
  LadderStore,
  OptionStrategyStore,
  SpecCache,
  WatchlistStore,
} from './Stores'

describe('WatchlistStore', () => {
  const t = useStoreTest()
  const store = () => new WatchlistStore(t.database)

  it('different contracts of a family coexist and the same contract deduplicates', async () => {
    const s = store()
    await s.add({ exchangeIDRaw: 'moex', family: 'Si', activeSymbol: 'Si-6.26' })
    await s.add({ exchangeIDRaw: 'moex', family: 'Si', activeSymbol: 'Si-9.26' })
    expect((await s.watchlist('moex')).length).toBe(2)

    // Re-adding an existing contract is idempotent, and refreshes its expiration.
    const refreshed = await s.add({ exchangeIDRaw: 'moex', family: 'Si', activeSymbol: 'Si-9.26', activeExpiration: at(100) })
    expect((await s.watchlist('moex')).length).toBe(2)
    expectInstant(refreshed.activeExpiration, at(100))
    expectInstant((await s.bySymbol('Si-9.26', 'moex'))?.activeExpiration, at(100))
  })

  it('different families coexist and lookup is exchange scoped', async () => {
    const s = store()
    await s.add({ exchangeIDRaw: 'moex', family: 'Si', activeSymbol: 'Si-6.26' })
    await s.add({ exchangeIDRaw: 'moex', family: 'RTS', activeSymbol: 'RTS-6.26' })
    expect((await s.watchlist('moex')).length).toBe(2)
    expect(await s.byFamily('Si', 'moex')).not.toBeNull()
    expect(await s.byFamily('Si', 'other')).toBeNull()
  })

  it('rolling forward keeps the entry and swaps the active symbol', async () => {
    const s = store()
    const entry = await s.add({ exchangeIDRaw: 'moex', family: 'Si', activeSymbol: 'Si-6.26' })
    await s.roll({ entry, activeSymbol: 'Si-9.26' })
    expect((await s.byFamily('Si', 'moex'))?.activeSymbol).toBe('Si-9.26')
    expect((await s.watchlist('moex')).length).toBe(1)
  })

  it('rolling onto an already tracked contract is allowed', async () => {
    const s = store()
    const june = await s.add({ exchangeIDRaw: 'moex', family: 'Si', activeSymbol: 'Si-6.26' })
    await s.add({ exchangeIDRaw: 'moex', family: 'Si', activeSymbol: 'Si-9.26' })
    await s.roll({ entry: june, activeSymbol: 'Si-9.26' })
    expect((await s.watchlist('moex')).length).toBe(2)
  })

  it('reorder persists an explicit order', async () => {
    const s = store()
    await s.add({ exchangeIDRaw: 'moex', family: 'Si', activeSymbol: 'Si-6.26', now: at(1) })
    await s.add({ exchangeIDRaw: 'moex', family: 'RTS', activeSymbol: 'RTS-6.26', now: at(2) })
    await s.add({ exchangeIDRaw: 'moex', family: 'BR', activeSymbol: 'BR-6.26', now: at(3) })

    // Default order is newest-first.
    const initial = await s.watchlist('moex')
    expect(initial.map((e) => e.family)).toEqual(['BR', 'RTS', 'Si'])

    await s.reorder([initial[2], initial[0], initial[1]])
    expect((await s.watchlist('moex')).map((e) => e.family)).toEqual(['Si', 'BR', 'RTS'])
  })

  it('reorder is scoped to the passed entries', async () => {
    const s = store()
    await s.add({ exchangeIDRaw: 'moex', family: 'Si', activeSymbol: 'Si-6.26', now: at(1) })
    await s.add({ exchangeIDRaw: 'cme', family: 'ES', activeSymbol: 'ESM6', now: at(2) })
    await s.add({ exchangeIDRaw: 'cme', family: 'NQ', activeSymbol: 'NQM6', now: at(3) })

    const cme = await s.watchlist('cme') // NQ, ES (newest first)
    await s.reorder([cme[1], cme[0]])

    expect((await s.watchlist('cme')).map((e) => e.family)).toEqual(['ES', 'NQ'])
    expect((await s.watchlist('moex')).map((e) => e.family)).toEqual(['Si'])
  })

  it('notification lead days clamp', async () => {
    const s = store()
    const entry = await s.add({ exchangeIDRaw: 'moex', family: 'Si', activeSymbol: 'Si-6.26' })
    expect((await s.saveNotification(entry, true, 30)).notificationLeadDays).toBe(7)
    expect((await s.saveNotification(entry, true, -1)).notificationLeadDays).toBe(0)
    expect((await s.bySymbol('Si-6.26', 'moex'))?.notificationEnabled).toBe(true)
  })
})

describe('CalcDraftStore', () => {
  const t = useStoreTest()
  const store = () => new CalcDraftStore(t.database)

  it('save then read back', async () => {
    const s = store()
    await s.save({ exchangeIDRaw: 'moex', symbol: 'SiM6', kindRaw: 'lot', payload: 'hello' })
    expect((await s.draft('moex', 'SiM6', 'lot'))?.payload).toBe('hello')
  })

  it('saving the same key updates in place', async () => {
    const s = store()
    await s.save({ exchangeIDRaw: 'moex', symbol: 'SiM6', kindRaw: 'lot', payload: 'a' })
    await s.save({ exchangeIDRaw: 'moex', symbol: 'SiM6', kindRaw: 'lot', payload: 'b' })
    expect(await t.database.calc_drafts.count()).toBe(1)
    expect((await s.draft('moex', 'SiM6', 'lot'))?.payload).toBe('b')
  })

  it('drafts are scoped by symbol and calculator kind', async () => {
    const s = store()
    await s.save({ exchangeIDRaw: 'moex', symbol: 'SiM6', kindRaw: 'lot', payload: '1' })
    await s.save({ exchangeIDRaw: 'moex', symbol: 'SiM6', kindRaw: 'averaging', payload: '2' })
    await s.save({ exchangeIDRaw: 'moex', symbol: 'BRX6', kindRaw: 'lot', payload: '3' })
    expect(await t.database.calc_drafts.count()).toBe(3)
    expect((await s.draft('moex', 'SiM6', 'averaging'))?.payload).toBe('2')
    expect(await s.draft('moex', 'BRX6', 'averaging')).toBeNull()
  })

  it('delete removes the draft', async () => {
    const s = store()
    await s.save({ exchangeIDRaw: 'moex', symbol: 'SiM6', kindRaw: 'lot', payload: 'x' })
    await s.delete('moex', 'SiM6', 'lot')
    expect(await s.draft('moex', 'SiM6', 'lot')).toBeNull()
  })
})

describe('SpecCache', () => {
  const t = useStoreTest()
  const cache = () => new SpecCache(t.database)
  const sample = (symbol = 'Si-6.26', margin = '15000'): ContractSpec => ({
    symbol,
    minStep: d('1'),
    stepPrice: d('1'),
    initialMargin: d(margin),
    exchangeFeePerSide: d('2'),
  })
  const plus = (instant: Temporal.Instant, duration: Temporal.Duration, seconds = 0) =>
    instant.add(duration).add({ seconds })

  it('upsert then read back a fresh spec', async () => {
    const c = cache()
    await c.upsert({ spec: sample(), exchangeIDRaw: 'moex', now: at(1000) })
    const spec = await c.freshSpec({ symbol: 'Si-6.26', exchangeIDRaw: 'moex', now: at(1000) })
    expectDec(spec?.initialMargin, '15000')
    expectDec(spec?.exchangeFeePerSide, '2')
  })

  it('a stale entry is not fresh but is kept for offline use', async () => {
    const c = cache()
    const t0 = at(1000)
    await c.upsert({ spec: sample(), exchangeIDRaw: 'moex', now: t0 })
    const later = plus(t0, SpecCache.DEFAULT_MAX_AGE, 1)
    expect(await c.freshSpec({ symbol: 'Si-6.26', exchangeIDRaw: 'moex', now: later })).toBeNull()
    expect(await c.entity('Si-6.26', 'moex')).not.toBeNull()
  })

  it('upsert refreshes in place', async () => {
    const c = cache()
    await c.upsert({ spec: sample(), exchangeIDRaw: 'moex', now: at(1000) })
    await c.upsert({ spec: sample(undefined, '18000'), exchangeIDRaw: 'moex', now: at(1060) })
    expect(await t.database.cached_specs.count()).toBe(1)
    const entity = await c.entity('Si-6.26', 'moex')
    expectDec(entity?.initialMargin, '18000')
    expectInstant(entity?.updatedAt, at(1060))
  })

  it('the same symbol is separate per exchange', async () => {
    const c = cache()
    await c.upsert({ spec: sample(undefined, '1'), exchangeIDRaw: 'moex', now: at(1000) })
    await c.upsert({ spec: sample(undefined, '2'), exchangeIDRaw: 'cme', now: at(1000) })
    expectDec((await c.entity('Si-6.26', 'moex'))?.initialMargin, '1')
    expectDec((await c.entity('Si-6.26', 'cme'))?.initialMargin, '2')
  })

  it('purgeStale removes only old entries', async () => {
    const c = cache()
    const t0 = at(1000)
    await c.upsert({ spec: sample('Si-6.26'), exchangeIDRaw: 'moex', now: t0 })
    await c.upsert({ spec: sample('RTS-6.26'), exchangeIDRaw: 'moex', now: plus(t0, SpecCache.DEFAULT_MAX_AGE) })

    const now = plus(t0, SpecCache.DEFAULT_MAX_AGE, 10)
    expect(await c.purgeStale(undefined, now)).toBe(1)
    expect(await c.entity('Si-6.26', 'moex')).toBeNull()
    expect(await c.entity('RTS-6.26', 'moex')).not.toBeNull()
  })
})

describe('BondStrategyStore', () => {
  const t = useStoreTest()

  it('create, look up per kind and exchange, delete', async () => {
    const store = new BondStrategyStore(t.database)
    const portfolio = await new PortfolioStore(t.database).createPortfolio({ name: 'P', exchangeIDRaw: 'moex' })
    const bullet = await store.create({ exchangeIDRaw: 'moex', portfolioID: portfolio.id, kindRaw: 'bullet', name: 'Пуля', now: at(1) })
    await store.create({ exchangeIDRaw: 'moex', portfolioID: portfolio.id, kindRaw: 'income', name: 'Доход', now: at(2) })
    await store.create({ exchangeIDRaw: 'cme', portfolioID: null, kindRaw: 'bullet', name: 'US' })

    expect((await store.strategies(portfolio.id)).map((s) => s.kindRaw)).toEqual(['bullet', 'income'])
    expect((await store.strategy(portfolio.id, 'bullet'))?.id).toBe(bullet.id)
    expect(await store.strategy(portfolio.id, 'barbell')).toBeNull()
    expect((await store.all('moex')).length).toBe(2)

    await store.delete(bullet)
    expect((await store.strategies(portfolio.id)).length).toBe(1)
  })

  it('deleting a portfolio cascades its bucket strategies', async () => {
    const store = new BondStrategyStore(t.database)
    const portfolios = new PortfolioStore(t.database)
    const portfolio = await portfolios.createPortfolio({ name: 'P', exchangeIDRaw: 'moex' })
    await store.create({ exchangeIDRaw: 'moex', portfolioID: portfolio.id, kindRaw: 'income', name: 'Доход' })
    await portfolios.deletePortfolio(portfolio)
    expect(await store.all('moex')).toEqual([])
  })
})

describe('OptionStrategyStore', () => {
  const t = useStoreTest()

  it('create, list recent first, edit and delete', async () => {
    const store = new OptionStrategyStore(t.database)
    const older = await store.create({ exchangeIDRaw: 'moex', underlyingFamily: 'Si', name: 'First', now: at(1000) })
    const newer = await store.create({ exchangeIDRaw: 'moex', underlyingFamily: 'RTS', name: 'Second', now: at(2000) })
    await store.create({ exchangeIDRaw: 'other', underlyingFamily: 'ES', name: 'Elsewhere' })
    expect((await store.all('moex')).map((s) => s.name)).toEqual(['Second', 'First'])

    const edited = { ...older, legsJSON: 'payload', updatedAt: at(3000) }
    await store.update(edited)
    expect((await store.all('moex'))[0].name).toBe('First')
    expect((await store.all('moex'))[0].legsJSON).toBe('payload')

    await store.delete(newer)
    await store.delete(edited)
    expect(await store.all('moex')).toEqual([])
  })
})

describe('LadderStore', () => {
  const t = useStoreTest()

  it('create, find by portfolio, edit and delete', async () => {
    const store = new LadderStore(t.database)
    const portfolioID = randomUUID()
    const ladder = await store.create({
      exchangeIDRaw: 'moex', portfolioID, name: 'Лестница', startDate: at(1), stepMonths: 6, rungCount: 10,
      budget: d('100000'), rungsJSON: '[[]]',
    })
    expect((await store.ladder(portfolioID))?.id).toBe(ladder.id)
    expect(await store.ladder(randomUUID())).toBeNull()

    await store.update({ ...ladder, budget: d('200000') })
    const all = await store.all('moex')
    expect(all.length).toBe(1)
    expectDec(all[0].budget, '200000')

    await store.delete(ladder)
    expect(await store.ladder(portfolioID)).toBeNull()
  })
})
