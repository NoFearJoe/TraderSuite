import { Temporal } from 'temporal-polyfill'
import type { ContractSpec } from '../core/ContractSpec'
import { ExchangeRegistry } from '../exchange/ExchangeRegistry'
import {
  ExchangeError, ExchangeID, type ExchangeAdapter, type InstrumentSummary, defaultResolveFrontContract,
} from '../exchange/ExchangeTypes'
import type { WatchlistEntity } from '../persistence/Entities'
import { InMemoryKeyValueStore, type KeyValueStore } from '../persistence/KeyValueStore'
import { useStoreTest } from '../persistence/StoreTestSupport'
import { SpecCache, WatchlistStore } from '../persistence/Stores'
import { expectDec } from '../test/support'
import { AppEnvironment, SpecProvider, SpecProviderError } from './AppEnvironment'
import { Deposits } from './Deposits'
import { RiskChoice } from './Calculators'
import { d } from '../core/decimal'
import { ListAdapter, at, mskDay, spec, summary } from './futuresTestSupport'
import {
  AveragingViewModel, FuturesMemory, type InstrumentDetail, LotCalcViewModel, WatchlistViewModel,
} from './ViewModels'

/*
 * Android `ViewModelsTest.kt`. Dropped: the reminder cases (`addingDoesNotScheduleRemindersUntilEnabled`,
 * `enablingANotificationSchedulesAtTheChosenLeadTime`) — the web has no reminders — and
 * `theDefaultRegistryKeepsMoexToRussia`: the web offers MOEX to everyone (product owner, 2026-11-07).
 * The other AppEnvironment cases run against the web's language-based default.
 */

const SI_6 = summary('SiM6', 'Si', 'Si-6.26', mskDay(2026, 6, 18))
const SI_9 = summary('SiU6', 'Si', 'Si-9.26', mskDay(2026, 9, 18))

describe('WatchlistViewModel', () => {
  const db = useStoreTest()
  let adapter: ListAdapter
  let model: WatchlistViewModel
  beforeEach(() => {
    adapter = new ListAdapter([SI_6, SI_9])
    model = new WatchlistViewModel(new WatchlistStore(db.database), new ExchangeRegistry([adapter]))
  })

  it('resolves and stores the front contract when adding a family', async () => {
    expect(await model.addFamily({ family: 'Si', exchange: 'MOEX', now: mskDay(2026, 6, 14) })).toBe(true)
    expect(model.watchlist).toHaveLength(1)
    expect(model.watchlist[0].activeSymbol).toBe('SiM6')
    expect(model.watchlist[0].activeExpiration?.equals(mskDay(2026, 6, 18))).toBe(true)
  })

  it('keeps both contracts of a tracked family', async () => {
    await model.addContract(SI_6, 'MOEX')
    await model.addContract(SI_9, 'MOEX')
    expect(new Set(model.watchlist.map((it) => it.activeSymbol))).toEqual(new Set(['SiM6', 'SiU6']))
    await model.addContract(SI_9, 'MOEX') // re-adding does not duplicate
    expect(model.watchlist).toHaveLength(2)
  })

  it('reports an unknown family and adds nothing', async () => {
    expect(await model.addFamily({ family: 'ZZ', exchange: 'MOEX', now: mskDay(2026, 6, 14) })).toBe(false)
    expect(model.watchlist).toHaveLength(0)
    expect(model.errorMessage).toEqual({ key: 'error_contract_not_found', args: ['ZZ'] })
  })

  it('reflects the active contract in the expiration status', async () => {
    await model.addFamily({ family: 'Si', exchange: 'MOEX', now: mskDay(2026, 6, 1) })
    const entry = model.watchlist[0]
    expect(model.status(entry, mskDay(2026, 6, 1))).toEqual({ kind: 'active', daysLeft: 17 })
    expect(model.status(entry, mskDay(2026, 6, 15))).toEqual({ kind: 'expiringSoon', daysLeft: 3 })
    expect(model.status(entry, mskDay(2026, 6, 19))).toEqual({ kind: 'expired' })
  })

  it('does not roll an SGX contract on its last trading day', async () => {
    const zone = ExchangeID.info('SGX').zone
    const expiration = Temporal.PlainDate.from('2026-03-12').toZonedDateTime({ timeZone: zone }).toInstant()
    const sgx = new WatchlistViewModel(new WatchlistStore(db.database), new ExchangeRegistry([new ListAdapter([], 'SGX')]))
    await sgx.addContract(summary('NKH26', 'NK', 'Nikkei', expiration), 'SGX')
    const lastDayNoon = Temporal.PlainDateTime.from('2026-03-12T12:00').toZonedDateTime(zone).toInstant()
    expect(sgx.status(sgx.watchlist[0], lastDayNoon)).toEqual({ kind: 'expiringSoon', daysLeft: 0 })
    expect(await sgx.rolloverExpired(lastDayNoon)).toBe(0)
  })

  it('auto-rolls an expired entry to the next contract', async () => {
    await model.addFamily({ family: 'Si', exchange: 'MOEX', now: mskDay(2026, 6, 14) })
    expect(await model.rolloverExpired(mskDay(2026, 6, 19))).toBe(1)
    expect(model.watchlist[0].activeSymbol).toBe('SiU6')
    expect(model.watchlist[0].activeExpiration?.equals(mskDay(2026, 9, 18))).toBe(true)
  })

  it('drops an expired contract instead of duplicating a tracked front', async () => {
    await model.addContract(SI_6, 'MOEX')
    await model.addContract(SI_9, 'MOEX')
    expect(await model.rolloverExpired(mskDay(2026, 6, 19))).toBe(1)
    expect(model.watchlist.map((it) => it.activeSymbol)).toEqual(['SiU6'])
  })

  it('stays silent when an auto-rollover fails', async () => {
    await model.addContract(summary('ZZM6', 'ZZ', 'ZZ-6.26', mskDay(2026, 6, 18)), 'MOEX')
    expect(await model.rolloverExpired(mskDay(2026, 6, 19))).toBe(0)
    expect(model.errorMessage).toBeNull()
    expect(model.watchlist.map((it) => it.activeSymbol)).toEqual(['ZZM6'])
  })

  it('does not roll while the contract is active', async () => {
    await model.addFamily({ family: 'Si', exchange: 'MOEX', now: mskDay(2026, 6, 14) })
    expect(await model.rolloverExpired(mskDay(2026, 6, 14))).toBe(0)
    expect(model.watchlist[0].activeSymbol).toBe('SiM6')
  })

  it('rolls only once on start', async () => {
    await model.addContract(SI_6, 'MOEX')
    await model.start(mskDay(2026, 6, 19))
    expect(model.watchlist[0].activeSymbol).toBe('SiU6')
    const fetches = adapter.fetches
    await model.start(mskDay(2026, 12, 19)) // back on the screen: just a reload
    expect(adapter.fetches).toBe(fetches)
  })

  it('counts per exchange', async () => {
    await model.addContract(SI_6, 'MOEX')
    await model.addContract(SI_9, 'MOEX')
    await model.addContract(summary('ESM6', 'ES', 'E-mini', mskDay(2026, 6, 19)), 'CME')
    expect(model.watchlist).toHaveLength(3)
    expect(model.count('MOEX')).toBe(2)
    expect(model.count('CME')).toBe(1)
  })

  it('deletes the entry on remove', async () => {
    await model.addFamily({ family: 'Si', exchange: 'MOEX', now: mskDay(2026, 6, 14) })
    await model.remove(model.watchlist[0])
    expect(model.watchlist).toHaveLength(0)
  })

  it('removes by symbol within one exchange', async () => {
    await model.addContract(SI_6, 'MOEX')
    await model.removeWatchlist('SiM6', 'CME')
    expect(model.isWatchlist('SiM6', 'MOEX')).toBe(true)
    await model.removeWatchlist('SiM6', 'MOEX')
    expect(model.isWatchlist('SiM6', 'MOEX')).toBe(false)
  })

  it('persists a new order', async () => {
    const store = new WatchlistStore(db.database)
    await store.add({ exchangeIDRaw: 'moex', family: 'Si', activeSymbol: 'SiM6', now: at(1) })
    await store.add({ exchangeIDRaw: 'moex', family: 'Si', activeSymbol: 'SiU6', now: at(2) })
    await model.reload()
    expect(model.watchlist.map((it) => it.activeSymbol)).toEqual(['SiU6', 'SiM6']) // newest first
    await model.reorder([...model.watchlist].reverse())
    expect(model.watchlist.map((it) => it.activeSymbol)).toEqual(['SiM6', 'SiU6'])
  })

  it('searches symbol, family or name, nearest expiration first, and caches the list', async () => {
    await model.search('si', 'MOEX')
    expect(model.searchResults.map((it) => it.symbol)).toEqual(['SiM6', 'SiU6'])
    await model.search('9.26', 'MOEX')
    expect(model.searchResults.map((it) => it.symbol)).toEqual(['SiU6'])
    await model.search('  ', 'MOEX')
    expect(model.searchResults).toHaveLength(0)
    expect(adapter.fetches).toBe(1)
  })
})

class FakeSpecAdapter implements ExchangeAdapter {
  readonly exchangeID = ExchangeID.MOEX
  fetches = 0
  private readonly result: () => ContractSpec
  constructor(result: () => ContractSpec) {
    this.result = result
  }
  async fetchInstruments(): Promise<InstrumentSummary[]> { return [] }
  async fetchSpec(): Promise<ContractSpec> {
    this.fetches += 1
    return this.result()
  }
  resolveFrontContract(family: string): Promise<ContractSpec> { return defaultResolveFrontContract(this, family) }
}

describe('SpecProvider', () => {
  const db = useStoreTest()
  const t0 = at(1000)
  const later = t0.add(SpecCache.DEFAULT_MAX_AGE).add({ seconds: 1 })
  const cache = () => new SpecCache(db.database)
  const provider = (adapter: ExchangeAdapter | null) => new SpecProvider(cache(), new ExchangeRegistry(adapter ? [adapter] : []))
  const offline = () => new FakeSpecAdapter(() => { throw ExchangeError.network('offline') })

  it('fetches once on a miss and serves a fresh hit without the network', async () => {
    const adapter = new FakeSpecAdapter(() => spec('Si-6.26', '15000'))
    const p = provider(adapter)
    expectDec((await p.spec('Si-6.26', 'MOEX', undefined, t0)).initialMargin, '15000')
    await p.spec('Si-6.26', 'MOEX', undefined, t0.add({ seconds: 60 }))
    expect(adapter.fetches).toBe(1)
  })

  it('refetches a stale entry', async () => {
    const adapter = new FakeSpecAdapter(() => spec('Si-6.26'))
    const p = provider(adapter)
    await p.spec('Si-6.26', 'MOEX', undefined, t0)
    await p.spec('Si-6.26', 'MOEX', undefined, later)
    expect(adapter.fetches).toBe(2)
  })

  it('falls back to the cached value on a network failure', async () => {
    await cache().upsert({ spec: spec('Si-6.26', '12000'), exchangeIDRaw: 'moex', now: t0 })
    const adapter = offline()
    expectDec((await provider(adapter).spec('Si-6.26', 'MOEX', undefined, later)).initialMargin, '12000')
    expect(adapter.fetches).toBe(1)
  })

  it('throws on a network failure with an empty cache', async () => {
    await expect(provider(offline()).spec('Si-6.26', 'MOEX')).rejects.toMatchObject({ kind: 'unavailable' })
  })

  it('throws with no registered adapter and no cache', async () => {
    const error = await provider(null).spec('Si-6.26', 'MOEX').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(SpecProviderError)
    expect((error as SpecProviderError).kind).toBe('noAdapter')
  })

  it('bypasses a fresh cache on refresh', async () => {
    const adapter = new FakeSpecAdapter(() => spec('Si-6.26'))
    const p = provider(adapter)
    await p.spec('Si-6.26', 'MOEX', undefined, t0)
    await p.refreshSpec('Si-6.26', 'MOEX', t0)
    expect(adapter.fetches).toBe(2)
  })
})

describe('calculator view models', () => {
  const db = useStoreTest()
  const detail: InstrumentDetail = { exchange: 'MOEX', family: 'Si', symbol: 'SiU6', expiration: mskDay(2030, 9, 18), iconUrl: null }
  let preferences: KeyValueStore
  let env: AppEnvironment
  beforeEach(() => {
    preferences = new InMemoryKeyValueStore()
    env = new AppEnvironment({
      database: db.database, registry: new ExchangeRegistry([new ListAdapter([SI_9])]), preferences, languageTag: 'ru-RU',
    })
  })

  const fill = async (model: LotCalcViewModel) => {
    await model.load()
    await model.edit((inputs) => {
      inputs.entryText = '100'
      inputs.stopText = '90'
    })
  }
  const addDeposit = (balance: string) => env.setDepositText('MOEX', 'futures', balance)

  it('computes the lot screen from the loaded spec and the typed deposit', async () => {
    addDeposit('100000')
    const model = new LotCalcViewModel(detail, env)
    await fill(model)
    // Risk 1 000 / 10 per lot = 100, but the fake spec's margin of 5 000 caps it at 20.
    expect(model.result?.lots).toBe(20)
    expect(model.result?.limitedByMargin).toBe(true)
  })

  it('journals what the risk and stop modes found', async () => {
    addDeposit('100000')
    const model = new LotCalcViewModel(detail, env)
    await fill(model)
    await model.setMode('risk')
    await model.edit((inputs) => { inputs.lotsText = '5' })
    expect(model.plan?.lots).toBe(5)
    expectDec(model.plan!.plannedRisk, 50)
    expectDec(model.plan!.riskPercent, '0.0005') // 50 of 100 000

    await model.setMode('stop')
    await model.edit((inputs) => { inputs.lotsText = '50' }) // 1 % = 1 000 over 50 lots = 20 ticks
    expectDec(model.plan!.stop, 80)
    expectDec(model.plan!.riskPercent, '0.01') // the chosen budget, as the lots mode
    // Switching back keeps the typed stop: the found one is not written over it.
    await model.setMode('lots')
    expect(model.inputs.stopText).toBe('90')
  })

  it('keeps drafts after leaving the screen and deletes them on clear', async () => {
    await fill(new LotCalcViewModel(detail, env))
    const second = new LotCalcViewModel(detail, env)
    await second.load()
    expect(second.inputs.entryText).toBe('100')
    expect(second.inputs.stopText).toBe('90')

    await second.edit((inputs) => inputs.clear())
    expect(await env.calcDrafts.draft('moex', 'SiU6', 'lot')).toBeNull()
  })

  it('does not overwrite a saved draft with the blank initial state', async () => {
    await fill(new LotCalcViewModel(detail, env))
    const returning = new LotCalcViewModel(detail, env)
    await returning.onInputsChanged() // an effect can run before load()
    expect(await env.calcDrafts.draft('moex', 'SiU6', 'lot')).not.toBeNull()
  })

  it('ignores a corrupt draft', async () => {
    await env.calcDrafts.save({ exchangeIDRaw: 'moex', symbol: 'SiU6', kindRaw: 'lot', payload: 'not json' })
    const model = new LotCalcViewModel(detail, env)
    await model.load()
    expect(model.inputs.entryText).toBe('')
  })

  it('remembers the typed deposit per exchange, shared by both calculators, apart from options', async () => {
    const model = new LotCalcViewModel(detail, env)
    await model.load()
    model.session.setDepositText('250 000')
    expectDec(model.session.depositBalance!, '250000')
    expect(env.depositText('MOEX', 'futures')).toBe('250 000')
    expect(env.depositText('CME', 'futures')).toBe('')
    expect(env.depositText('MOEX', 'options')).toBe('')

    const averaging = new AveragingViewModel(detail, env)
    expect(averaging.session.depositText).toBe('250 000')

    model.session.setDepositText('  ')
    expect(env.depositText('MOEX', 'futures')).toBe('')
  })

  it('turns the typed amount into the first deposit and its trades into that deposit\'s', async () => {
    preferences.putString('app.deposit.futures.moex', '300 000')
    const old = await env.trades.add({
      exchangeIDRaw: 'moex', family: 'Si', symbol: 'SiU6', depositID: null, currencyCode: 'RUB', directionRaw: 'long',
      entryPrice: d(100), stopPrice: d(90), lots: 1, riskPercent: d('0.01'), plannedRisk: d(10),
      minStep: d(1), stepPrice: d(1), commissionRoundTripPerLot: d(0),
    })
    const [first] = env.deposits('MOEX')
    expect(first.balanceText).toBe('300 000')
    expect(first.name).toBe('')
    expect(preferences.getString('app.deposit.futures.moex')).toBeNull()
    expect(env.depositOwns('MOEX', first.id, old)).toBe(true)
    await vi.waitFor(async () => expect((await env.trades.trade(old.id))?.depositID).toBe(first.id))
    // Once there, it stays one deposit.
    expect(env.deposits('MOEX').map((it) => it.id)).toEqual([first.id])
  })

  it('sizes from the selected deposit, takes its default risk and journals the trade under it', async () => {
    addDeposit('100000')
    const second = Deposits.make({ name: 'ИИС', balanceText: '1000000', riskText: '0,5' })
    env.saveDeposit('MOEX', second)
    const model = new LotCalcViewModel(detail, env)
    await fill(model)
    expect(model.plan?.depositID).toBe(env.deposits('MOEX')[0].id)

    await model.selectDeposit(second.id)
    expect(env.selectedDeposit('MOEX').id).toBe(second.id)
    expectDec(model.session.depositBalance!, 1000000)
    expect(model.inputs.riskChoice).toEqual(RiskChoice.Custom)
    expectDec(model.inputs.riskWholePercent!, '0.5')
    expect(model.plan?.depositID).toBe(second.id)
    // A preset-sized default picks the preset.
    env.saveDeposit('MOEX', { ...second, riskText: '2' })
    await model.selectDeposit(second.id)
    expect(model.inputs.riskChoice).toEqual(RiskChoice.Preset(d(2)))

    // A fresh calculator with no draft starts from the selected deposit's risk.
    await env.calcDrafts.delete('moex', 'SiU6', 'lot')
    const fresh = new LotCalcViewModel(detail, env)
    await fresh.load()
    expectDec(fresh.inputs.riskWholePercent!, 2)
  })

  it('deletes a deposit with its trades, never the last one', async () => {
    const first = env.deposits('MOEX')[0]
    const second = Deposits.make({ name: 'Second' })
    env.saveDeposit('MOEX', second)
    const base = {
      exchangeIDRaw: 'moex', family: 'Si', symbol: 'SiU6', currencyCode: 'RUB', directionRaw: 'long',
      entryPrice: d(100), stopPrice: d(90), lots: 1, riskPercent: d('0.01'), plannedRisk: d(10),
      minStep: d(1), stepPrice: d(1), commissionRoundTripPerLot: d(0),
    }
    const kept = await env.trades.add({ ...base, depositID: first.id })
    const gone = await env.trades.add({ ...base, depositID: second.id })
    env.selectDeposit('MOEX', second.id)
    await env.deleteDeposit('MOEX', second.id)
    expect(env.deposits('MOEX').map((it) => it.id)).toEqual([first.id])
    expect(env.selectedDeposit('MOEX').id).toBe(first.id)
    expect(await env.trades.trade(gone.id)).toBeNull()
    expect(await env.trades.trade(kept.id)).not.toBeNull()
    await env.deleteDeposit('MOEX', first.id)
    expect(env.deposits('MOEX')).toHaveLength(1)
  })

  it('asks for the deposit while it is empty', async () => {
    const model = new LotCalcViewModel(detail, env)
    await fill(model)
    expect(model.outcome).toEqual({ kind: 'invalid', message: 'web_error_enter_deposit' })
  })

  it('turns a spec failure into a message, not a crash', async () => {
    const failing = new AppEnvironment({
      database: db.database,
      registry: new ExchangeRegistry([new FakeSpecAdapter(() => { throw ExchangeError.network('offline') })]),
      preferences,
      languageTag: 'ru-RU',
    })
    const model = new LotCalcViewModel(detail, failing)
    await model.load()
    expect(model.session.specError).toEqual({ key: 'error_load_contract_spec', args: [] })
    expect(model.session.isLoadingSpec).toBe(false)
  })

  it('restores the averaging draft, legs included', async () => {
    addDeposit('100000')
    const model = new AveragingViewModel(detail, env)
    await model.load()
    await model.edit((inputs) => {
      inputs.commitLeg(null, '100', '3')
      inputs.newEntryText = '90'
      inputs.stopText = '80'
    })
    expect(model.result).not.toBeNull()

    const returning = new AveragingViewModel(detail, env)
    await returning.load()
    expect(returning.inputs.legs.map((it) => it.entryText)).toEqual(['100'])
    expect(returning.inputs.newEntryText).toBe('90')
    expect(returning.inputs.stopText).toBe('80')
    expectDec(returning.result!.averagePrice, model.result!.averagePrice)
  })
})

describe('FuturesMemory', () => {
  const row = (exchangeIDRaw: string, family: string, activeSymbol: string): WatchlistEntity => ({
    id: `${exchangeIDRaw}-${activeSymbol}`, exchangeIDRaw, family, activeSymbol, displayName: family,
    activeExpiration: null, iconUrl: null, createdAt: at(0), notificationEnabled: false, notificationLeadDays: 0, sortOrder: 0,
  })
  const rows = [row('cme', 'ES', 'ESZ6'), row('moex', 'Si', 'SiZ6'), row('moex', 'BR', 'BRF7')]
  let preferences: KeyValueStore
  beforeEach(() => { preferences = new InMemoryKeyValueStore() })

  it('opens the first row of the exchange with lot sizing on a first visit', () => {
    const start = FuturesMemory.resolve(preferences, 'MOEX', rows)
    expect(start?.detail.symbol).toBe('SiZ6')
    expect(start?.calc).toBe('lot')
  })

  it('returns to the remembered contract and calculator per exchange', () => {
    FuturesMemory.remember(preferences, { exchange: 'MOEX', family: 'BR', symbol: 'BRF7' }, 'averaging')
    expect(FuturesMemory.resolve(preferences, 'MOEX', rows)).toMatchObject({ detail: { symbol: 'BRF7' }, calc: 'averaging' })
    // Another exchange has no memory: its first row, with the calculator used last.
    expect(FuturesMemory.resolve(preferences, 'CME', rows)).toMatchObject({ detail: { symbol: 'ESZ6' }, calc: 'averaging' })
  })

  it('follows a rolled-over family and falls back to the first row', () => {
    FuturesMemory.remember(preferences, { exchange: 'MOEX', family: 'BR', symbol: 'BRX6' }, 'lot')
    expect(FuturesMemory.resolve(preferences, 'MOEX', rows)?.detail.symbol).toBe('BRF7')
    FuturesMemory.remember(preferences, { exchange: 'MOEX', family: 'GOLD', symbol: 'GDZ6' }, 'lot')
    expect(FuturesMemory.resolve(preferences, 'MOEX', rows)?.detail.symbol).toBe('SiZ6')
  })

  it('has nothing to open with an empty watchlist and ignores a corrupt memory', () => {
    expect(FuturesMemory.resolve(preferences, 'EUREX', rows)).toBeNull()
    preferences.putString('futures.last.moex', '{oops')
    expect(FuturesMemory.of(preferences, 'MOEX')).toBeNull()
  })
})

describe('AppEnvironment (web policy)', () => {
  const db = useStoreTest()
  const env = (preferences: KeyValueStore, adapters: ExchangeID[], languageTag = 'en-US') => new AppEnvironment({
    database: db.database,
    registry: new ExchangeRegistry(adapters.map((it) => new ListAdapter([], it))),
    preferences,
    languageTag,
  })
  const all = [...ExchangeID.entries]
  const noMoex = all.filter((it) => it !== 'MOEX')

  it('follows the browser language on the first visit', () => {
    expect(env(new InMemoryKeyValueStore(), all, 'ru-RU').selectedExchange).toBe('MOEX')
    expect(env(new InMemoryKeyValueStore(), all, 'en-US').selectedExchange).not.toBe('MOEX')
  })

  it('persists a saved exchange', () => {
    const preferences = new InMemoryKeyValueStore()
    env(preferences, all).selectedExchange = 'SGX'
    expect(env(preferences, all).selectedExchange).toBe('SGX')
  })

  it('falls back from a selection the registry no longer has', () => {
    const preferences = new InMemoryKeyValueStore()
    env(preferences, all).selectedExchange = 'MOEX'
    expect(env(preferences, noMoex, 'en-US').selectedExchange).toBe('CME')
  })

  it('lists what the registry has in the switchers', () => {
    expect(env(new InMemoryKeyValueStore(), [...noMoex].reverse()).availableExchanges).toEqual(noMoex)
  })
})
