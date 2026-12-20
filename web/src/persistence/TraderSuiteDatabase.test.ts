import { describe, expect, it } from 'vitest'
import { TradeEntity } from './Entities'
import { at, d, useStoreTest } from './StoreTestSupport'
import { TradeJournalStore, WatchlistStore } from './Stores'
import { Codecs, observe } from './TraderSuiteDatabase'

/* Web-only checks of the Dexie layer (Room's converters and Flow-free reads have no Kotlin test). */

describe('Codecs', () => {
  it('store decimals as canonical strings and instants as epoch milliseconds', () => {
    const row = Codecs.trades.encode(TradeEntity({ entryPrice: d('85000.00'), exitPrice: null, openedAt: at(2) }))
    expect(row.entryPrice).toBe('85000')
    expect(row.exitPrice).toBeNull()
    expect(row.openedAt).toBe(2000)
    const back = Codecs.trades.decode(row)
    expect(back.entryPrice.eq(d('85000'))).toBe(true)
    expect(back.openedAt.epochMilliseconds).toBe(2000)
  })

  it('never write exponent notation', () => {
    const row = Codecs.trades.encode(TradeEntity({ entryPrice: d('0.0000000005') }))
    expect(row.entryPrice).toBe('0.0000000005')
    expect(Codecs.trades.encode(TradeEntity({ entryPrice: d('1e30') })).entryPrice).toBe('1' + '0'.repeat(30))
  })

  it('canonical planKey drops trailing zeros', () => {
    const key = TradeEntity.planKey({ symbol: 'SiU6', directionRaw: 'long', entryPrice: d('85000.0'), stopPrice: d('84500.50') })
    expect(key).toBe('SiU6|long|85000|84500.5')
  })
})

describe('TraderSuiteDatabase', () => {
  const t = useStoreTest()

  it('update does not resurrect a deleted row (Room @Update)', async () => {
    const store = new TradeJournalStore(t.database)
    const trade = await store.add({
      exchangeIDRaw: 'moex', family: 'Si', symbol: 'SiU6', depositID: null, currencyCode: 'RUB', directionRaw: 'long',
      entryPrice: d('85000'), stopPrice: d('84500'), lots: 1, riskPercent: d('0.01'), plannedRisk: d('500'),
      minStep: d('1'), stepPrice: d('1'), commissionRoundTripPerLot: d('2'),
    })
    await store.delete(trade)
    await store.update({ ...trade, lots: 2 })
    expect(await store.all()).toEqual([])
  })

  it('observe re-emits a store read after a write', async () => {
    const store = new WatchlistStore(t.database)
    const seen: number[] = []
    let resolve: () => void = () => {}
    const done = new Promise<void>((r) => (resolve = r))
    const subscription = observe(() => store.watchlist('moex')).subscribe((entries) => {
      seen.push(entries.length)
      if (entries.length === 1) resolve()
    })
    try {
      await new Promise((r) => setTimeout(r, 20))
      await store.add({ exchangeIDRaw: 'moex', family: 'Si', activeSymbol: 'SiZ6' })
      await done
      expect(seen[0]).toBe(0)
      expect(seen[seen.length - 1]).toBe(1)
    } finally {
      subscription.unsubscribe()
    }
  })
})
