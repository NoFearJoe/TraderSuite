import type { Temporal } from 'temporal-polyfill'
import { describe, expect, it } from 'vitest'
import { type Decimal, over } from '../core/decimal'
import { TradeEntity, randomUUID } from './Entities'
import { at, d, expectDec, expectInstant, useStoreTest } from './StoreTestSupport'
import { TradeJournalStore } from './Stores'
import { TraderSuiteDatabase } from './TraderSuiteDatabase'

function addTrade(
  store: TradeJournalStore,
  { symbol = 'SiU6', exchange = 'moex', entry = d('85000'), now = at(1) }:
    { symbol?: string; exchange?: string; entry?: Decimal; now?: Temporal.Instant } = {},
): Promise<TradeEntity> {
  return store.add({
    exchangeIDRaw: exchange, family: 'Si', symbol,
    depositID: randomUUID(), currencyCode: 'RUB', directionRaw: 'long',
    entryPrice: entry, stopPrice: d('84500'), lots: 3,
    riskPercent: d('0.02'), plannedRisk: d('1530'),
    minStep: d('1'), stepPrice: d('1'), commissionRoundTripPerLot: d('10'),
    now,
  })
}

describe('TradeJournalStore', () => {
  const t = useStoreTest()
  const store = () => new TradeJournalStore(t.database)

  const open = (s: TradeJournalStore, { symbol = 'SiU6', direction = 'long', entry = '85000', stop = '84500' } = {}) =>
    s.openTrade({ exchangeIDRaw: 'moex', symbol, directionRaw: direction, entryPrice: d(entry), stopPrice: d(stop) })

  it('add, list newest first and scope by exchange', async () => {
    const s = store()
    await addTrade(s, { symbol: 'SiU6', now: at(1) })
    await addTrade(s, { symbol: 'BRQ6', now: at(2) })
    await addTrade(s, { symbol: 'ESU6', exchange: 'cme', now: at(3) })

    const all = await s.all()
    expect(all.length).toBe(3)
    expect(all[0].symbol).toBe('ESU6')
    expect((await s.trades('moex')).map((x) => x.symbol)).toEqual(['BRQ6', 'SiU6'])
  })

  it('new trades are open with the plan persisted', async () => {
    const s = store()
    await addTrade(s)
    const all = await s.all()
    expect(all.length).toBe(1)
    const trade = all[0]
    expect(TradeEntity.isOpen(trade)).toBe(true)
    expectDec(trade.entryPrice, '85000')
    expectDec(trade.stopPrice, '84500')
    expect(trade.lots).toBe(3)
    expectDec(trade.plannedRisk, '1530')
    expect(trade.exitPrice).toBeNull()
    expect(trade.profit).toBeNull()
    expect(trade.closedAt).toBeNull()
  })

  it('close stamps exit, result and timestamp', async () => {
    const s = store()
    await s.close({ trade: await addTrade(s), exitPrice: d('86000'), profit: d('2970'), closedAt: at(100) })
    const [closed] = await s.all()
    expect(TradeEntity.status(closed)).toBe('closed')
    expectDec(closed.exitPrice, '86000')
    expectDec(closed.profit, '2970')
    expectInstant(closed.closedAt, at(100))
  })

  it('openTrade finds a duplicate plan among open trades only', async () => {
    const s = store()
    const trade = await addTrade(s)
    expect((await open(s))?.id).toBe(trade.id)

    // Any differing dimension: no match.
    expect(await open(s, { symbol: 'SiZ6' })).toBeNull()
    expect(await open(s, { direction: 'short' })).toBeNull()
    expect(await open(s, { entry: '85100' })).toBeNull()
    expect(await open(s, { stop: '84600' })).toBeNull()

    // A closed trade no longer blocks re-journaling the same setup.
    await s.close({ trade, exitPrice: d('86000'), profit: d('2970') })
    expect(await open(s)).toBeNull()
  })

  /** 85000 and 85000.00 are the same plan. */
  it('a price typed with a different scale is the same plan', async () => {
    const s = store()
    const trade = await addTrade(s)
    expect((await open(s, { entry: '85000.00', stop: '84500.0' }))?.id).toBe(trade.id)
  })

  it('marks the stop at breakeven and back, and reads it from disk', async () => {
    const s = store()
    const trade = await addTrade(s)
    expect(trade.stopAtBreakeven).toBe(false)
    await s.setStopAtBreakeven(trade, true)
    const [stored] = await s.all()
    expect(stored.stopAtBreakeven).toBe(true)
    expect(stored.stopPrice.toString()).toBe('84500') // the planned stop stays
    await s.setStopAtBreakeven(stored, false)
    expect((await s.all())[0].stopAtBreakeven).toBe(false)
  })

  it('delete removes the trade', async () => {
    const s = store()
    await s.delete(await addTrade(s))
    expect(await s.all()).toEqual([])
  })
})

/**
 * The money columns are TEXT, so a computed price — the averaging screen's weighted average entry is
 * a repeating fraction — comes back from disk digit for digit.
 */
describe('TradeJournalReopen', () => {
  it('computed prices survive reopening the database', async () => {
    const gnarly = over(d('10'), d('3'))
    const name = `journal-reopen-${randomUUID()}`

    const first = new TraderSuiteDatabase(name)
    await addTrade(new TradeJournalStore(first), { entry: gnarly })
    first.close()

    const database = new TraderSuiteDatabase(name)
    const store = new TradeJournalStore(database)
    const [trade] = await store.all()
    expect(trade.entryPrice.toString()).toBe(gnarly.toString()) // every digit
    const stopPrice = d('84500')
    expect(await store.openTrade({ exchangeIDRaw: 'moex', symbol: 'SiU6', directionRaw: 'long', entryPrice: over(d('10'), d('3')), stopPrice })).not.toBeNull()
    expect(await store.openTrade({ exchangeIDRaw: 'moex', symbol: 'SiU6', directionRaw: 'long', entryPrice: over(d('11'), d('3')), stopPrice })).toBeNull()
    await database.delete()
  })
})
