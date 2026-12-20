import { Temporal } from 'temporal-polyfill'
import { d } from '../core/decimal'
import { ExchangeError, type ExchangeAdapter } from '../exchange/ExchangeTypes'
import { InMemoryKeyValueStore } from '../persistence/KeyValueStore'
import { TraderSuiteDatabase } from '../persistence/TraderSuiteDatabase'
import { AppEnvironment, SpecProviderError } from './AppEnvironment'

let counter = 0
const freshDatabase = () => new TraderSuiteDatabase(`env-test-${++counter}`)

const spec = { symbol: 'SiZ6', minStep: d(1), stepPrice: d(1), initialMargin: d(12000), exchangeFeePerSide: d('3.81') }

function stubAdapter(fail = false): ExchangeAdapter & { calls: number } {
  return {
    exchangeID: 'MOEX',
    calls: 0,
    async fetchInstruments() { return [] },
    async fetchSpec() {
      this.calls++
      if (fail) throw ExchangeError.network('offline')
      return spec
    },
    async resolveFrontContract() { return spec },
  }
}

describe('AppEnvironment', () => {
  it('opens on the browser language exchange and remembers a switch', () => {
    const preferences = new InMemoryKeyValueStore()
    const registry = AppEnvironment.makeDefaultRegistry()
    const env = new AppEnvironment({ database: freshDatabase(), registry, preferences, languageTag: 'ru-RU' })
    expect(env.selectedExchange).toBe('MOEX')
    expect(env.availableExchanges).toEqual(['CME', 'EUREX', 'MOEX', 'SGX'])
    env.selectedExchange = 'EUREX'
    const again = new AppEnvironment({ database: freshDatabase(), registry, preferences, languageTag: 'ru-RU' })
    expect(again.selectedExchange).toBe('EUREX')
  })

  it('serves a fresh cached spec without the network and falls back to the cache offline', async () => {
    const database = freshDatabase()
    const online = stubAdapter()
    const env = new AppEnvironment({
      database, registry: AppEnvironment.makeDefaultRegistry([online]), preferences: new InMemoryKeyValueStore(),
    })
    const now = Temporal.Now.instant()
    await env.specProvider.spec('SiZ6', 'MOEX', undefined, now)
    await env.specProvider.spec('SiZ6', 'MOEX', undefined, now)
    expect(online.calls).toBe(1)

    const offline = stubAdapter(true)
    const offlineEnv = new AppEnvironment({
      database, registry: AppEnvironment.makeDefaultRegistry([offline]), preferences: new InMemoryKeyValueStore(),
    })
    const cached = await offlineEnv.specProvider.refreshSpec('SiZ6', 'MOEX', now)
    expect(cached.initialMargin.eq(12000)).toBe(true)
    await expect(offlineEnv.specProvider.spec('RIZ6', 'MOEX')).rejects.toBeInstanceOf(SpecProviderError)
  })
})
