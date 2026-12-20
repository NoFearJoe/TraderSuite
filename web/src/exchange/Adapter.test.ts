import { Temporal } from 'temporal-polyfill'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { ContractSpec } from '../core/ContractSpec'
import { d, expectDec } from '../test/support'
import type { OptionSummary } from './Capabilities'
import { CMEAdapter, CMEParsing } from './CME'
import { EurexAdapter, EurexParsing, SGXAdapter, SGXParsing } from './EurexSGX'
import { ExchangeRegistry } from './ExchangeRegistry'
import { defaultResolveFrontContract, ExchangeError, ExchangeID, frontInstrument, InstrumentSelection } from './ExchangeTypes'
import type { ExchangeAdapter, InstrumentSummary } from './ExchangeTypes'
import { BundesbankClient, FIRDSClient } from './GermanBonds'
import type { HttpResponse, HttpTransport } from './Http'
import { ISSClient } from './ISS'
import { MoexAdapter, OptionBoardCache } from './MoexAdapter'
import { MoexParsing } from './MoexParsing'
import { day, expectExchangeErrorAsync, notNull } from './testSupport'

/** Answers by URL; records every request. */
class FakeTransport implements HttpTransport {
  readonly requests: string[] = []
  readonly headers: Readonly<Record<string, string>>[] = []
  private readonly respond: (url: string, attempt: number) => HttpResponse

  constructor(respond: (url: string, attempt: number) => HttpResponse) {
    this.respond = respond
  }

  async get(url: string, headers: Readonly<Record<string, string>> = {}): Promise<HttpResponse> {
    this.requests.push(url)
    this.headers.push(headers)
    return this.respond(url, this.requests.length)
  }
}

const ok = (body: string): HttpResponse => ({ status: 200, body })
const fail = (message: string): never => {
  throw new Error(message)
}

/** Runs [block] with fake timers so retry backoffs don't sleep for real (Kotlin's runTest). */
async function withFakeTimers<T>(block: () => Promise<T>): Promise<T> {
  vi.useFakeTimers()
  const settled = block().then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  )
  await vi.runAllTimersAsync()
  const result = await settled
  if ('error' in result) throw result.error
  return result.value
}

afterEach(() => {
  vi.useRealTimers()
})

/** Adapter over a fixed list, relying on the interface's default front-contract resolution. */
class ListAdapter implements ExchangeAdapter {
  readonly exchangeID = ExchangeID.MOEX
  private readonly instruments: InstrumentSummary[]
  constructor(instruments: InstrumentSummary[]) {
    this.instruments = instruments
  }
  async fetchInstruments() { return this.instruments }
  async fetchSpec(symbol: string): Promise<ContractSpec> {
    return { symbol, minStep: d('1'), stepPrice: d('1'), initialMargin: d('1') }
  }
  resolveFrontContract(family: string) { return defaultResolveFrontContract(this, family) }
}

describe('FrontInstrumentTest', () => {
  const moscow = 'Europe/Moscow'
  const summary = (symbol: string, family: string, displayName: string, expiration: Temporal.Instant): InstrumentSummary =>
    ({ symbol, family, displayName, isPerpetual: false, expiration })
  const adapter = new ListAdapter([
    summary('SiM6', 'Si', 'Si-6.26', day(moscow, 2026, 6, 18)),
    summary('SiU6', 'Si', 'Si-9.26', day(moscow, 2026, 9, 18)),
    summary('RIU6', 'RTS', 'RTS-9.26', day(moscow, 2026, 9, 18)),
  ])

  test('picksTheNearestNonExpiredContract', async () => {
    expect((await frontInstrument(adapter, 'Si', day(moscow, 2026, 6, 14))).symbol).toBe('SiM6')
  })

  test('skipsAnExpiredFrontAndRollsToTheNext', async () => {
    expect((await frontInstrument(adapter, 'Si', day(moscow, 2026, 6, 19))).symbol).toBe('SiU6')
  })

  test('unknownFamilyThrows', async () => {
    const error = await expectExchangeErrorAsync(() => frontInstrument(adapter, 'ZZ', day(moscow, 2026, 6, 14)), 'instrumentNotFound')
    expect(error.symbol).toBe('ZZ')
  })

  test('perpetualsNeverRoll', () => {
    const perpetual: InstrumentSummary = { symbol: 'BTCUSDT', family: 'BTC', displayName: 'BTC perp', isPerpetual: true, expiration: null }
    expect(InstrumentSelection.frontContract([perpetual], 'BTC', Temporal.Instant.fromEpochMilliseconds(0))).toBeNull()
  })
})

describe('ExchangeRegistryTest', () => {
  test('registerAndResolve', () => {
    const registry = new ExchangeRegistry()
    registry.register(new MoexAdapter())
    expect(registry.adapter(ExchangeID.MOEX)?.exchangeID).toBe(ExchangeID.MOEX)
    expect(registry.registeredExchanges).toEqual([ExchangeID.MOEX])
    expect(registry.adapter(ExchangeID.SGX)).toBeNull()
  })

  test('capabilitiesFollowTheAdapters', () => {
    const registry = new ExchangeRegistry([new MoexAdapter(), new CMEAdapter(), new EurexAdapter(), new SGXAdapter()])
    expect(registry.bondProvider(ExchangeID.MOEX)).not.toBeNull()
    expect(registry.optionChainProvider(ExchangeID.MOEX)).not.toBeNull()
    expect(registry.bondProvider(ExchangeID.CME)).not.toBeNull()
    expect(registry.optionChainProvider(ExchangeID.CME)).not.toBeNull()
    expect(registry.bondProvider(ExchangeID.EUREX)).not.toBeNull()
    expect(registry.optionChainProvider(ExchangeID.EUREX)).toBeNull()
    expect(registry.bondProvider(ExchangeID.SGX)).toBeNull()
    expect(registry.optionChainProvider(ExchangeID.SGX)).toBeNull()
  })

  test('yieldConventionPerMarket', () => {
    const registry = new ExchangeRegistry([new MoexAdapter(), new CMEAdapter(), new EurexAdapter()])
    expect(registry.bondProvider(ExchangeID.MOEX)?.yieldCompounding).toBe('ANNUAL')
    expect(registry.bondProvider(ExchangeID.CME)?.yieldCompounding).toBe('SEMIANNUAL')
    expect(registry.bondProvider(ExchangeID.EUREX)?.yieldCompounding).toBe('ANNUAL')
  })

  test('generatedExpirationsAreMidnightsOfTheExchangesOwnZone', () => {
    const now = Temporal.Instant.fromEpochMilliseconds(1_780_000_000_000)
    const lists: [ExchangeID, (Temporal.Instant | null)[]][] = [
      [ExchangeID.CME, CMEParsing.generateActiveContracts(now).map((it) => it.expiration)],
      [ExchangeID.EUREX, EurexParsing.generateActiveContracts(now).map((it) => it.expiration)],
      [ExchangeID.SGX, SGXParsing.generateActiveContracts(now).map((it) => it.expiration)],
      [ExchangeID.MOEX, [MoexParsing.parseDate('2026-06-18')]],
    ]
    for (const [exchange, expirations] of lists) {
      expect(expirations.length).toBeGreaterThan(0)
      for (const expiration of expirations) {
        const time = notNull(expiration).toZonedDateTimeISO(ExchangeID.info(exchange).zone).toPlainTime()
        expect(time.toString(), exchange).toBe('00:00:00')
      }
    }
  })

  test('exchangeIdentity', () => {
    expect(ExchangeID.info(ExchangeID.MOEX).currencyCode).toBe('RUB')
    expect(ExchangeID.fromRawValue('eurex')).toBe(ExchangeID.EUREX)
    expect(ExchangeID.fromRawValue('nyse')).toBeNull()
  })
})

describe('MoexAdapterTest', () => {
  const adapter = (transport: HttpTransport) => new MoexAdapter(new ISSClient(transport))
  const bondization = 'securities/X/bondization.json'

  const couponPage = (count: number, value: string) => {
    const rows = Array.from({ length: count }, (_, i) => `["2030-01-${String(i + 1).padStart(2, '0')}",${value},${value}]`).join(',')
    return `{"coupons":{"columns":["coupondate","value","value_rub"],"data":[${rows}]}}`
  }

  test('schedulePagesUntilAShortPageAndCarriesTheEstimationSeed', async () => {
    const transport = new FakeTransport((_, attempt) => {
      if (attempt === 1) {
        // A full page of 100 rows: 28 dated days repeated is enough for the parser.
        const rows = Array.from({ length: 100 }, (_, i) => `["2030-01-${String(((i + 1) % 28) + 1).padStart(2, '0')}",14,14]`).join(',')
        return ok(`{"coupons":{"columns":["coupondate","value","value_rub"],"data":[${rows}]}}`)
      }
      return ok(couponPage(1, 'null'))
    })
    const schedule = await adapter(transport).fetchBondSchedule('X')

    expect(transport.requests.length).toBe(2)
    expect(transport.requests.every((it) => it.includes(bondization))).toBe(true)
    expect(new URL(transport.requests[0]).searchParams.get('start')).toBe('0')
    expect(new URL(transport.requests[1]).searchParams.get('start')).toBe('100')
    expect(schedule.flows.length).toBe(101)
    expect(schedule.hasUndeterminedCoupons).toBe(true)
    const estimated = schedule.flows.filter((it) => it.isEstimated)
    expect(estimated.length).toBe(1)
    expectDec(estimated[0].amount, '14')
    const dates = schedule.flows.map((it) => it.date)
    expect(dates.map(String)).toEqual([...dates].sort(Temporal.Instant.compare).map(String))
  })

  test('theOptionBoardIsFetchedOnceForUnderlyingsAndChains', async () => {
    const transport = new FakeTransport(() =>
      ok(`{"securities":{"columns":["SECID","OPTIONTYPE","STRIKE","UNDERLYINGASSET","ASSETCODE"],
          "data":[["A","C",1,"SiU6","Si"],["B","P",1,"RIU6","RTS"]]}}`),
    )
    const moex = adapter(transport)
    expect((await moex.fetchOptionUnderlyings()).length).toBe(2)
    expect((await moex.fetchOptionChain('Si')).map((it) => it.symbol)).toEqual(['A'])
    expect((await moex.fetchOptionChain('RTS')).map((it) => it.symbol)).toEqual(['B'])
    expect(transport.requests.length).toBe(1)
  })

  test('underlyingPriceProbesMarketsAndSurvivesAFailingOne', async () => {
    const transport = new FakeTransport((url) => {
      if (url.includes('forts')) return { status: 500, body: '' }
      if (url.includes('TQBR')) return ok('{"marketdata":{"columns":["SECID","LAST"],"data":[["SBER",null]]}}')
      if (url.includes('CETS')) return ok('{"marketdata":{"columns":["SECID","LAST"],"data":[["SBER",250.5]]}}')
      return fail(`must stop at the first market with a price: ${url}`)
    })
    expectDec(await adapter(transport).fetchUnderlyingPrice('SBER'), '250.5')
    expect(transport.requests.length).toBe(3)
  })

  test('underlyingPriceDoesNotSwallowCancellation', async () => {
    const transport: HttpTransport = {
      get: async () => {
        throw new DOMException('cancelled', 'AbortError')
      },
    }
    await expect(adapter(transport).fetchUnderlyingPrice('SBER')).rejects.toMatchObject({ name: 'AbortError' })
  })

  test('noSymbolsMeansNoRequest', async () => {
    const transport = new FakeTransport(() => fail('no request expected'))
    expect((await adapter(transport).fetchBondPrices([])).size).toBe(0)
  })

  test('httpFailureAndBadJsonAreTypedErrors', async () => {
    const failing = adapter({ get: async () => ({ status: 503, body: '' }) })
    const error = await expectExchangeErrorAsync(() => failing.fetchInstruments(), 'network')
    expect(error.message).toBe('HTTP 503')
    await expectExchangeErrorAsync(() => adapter({ get: async () => ok('<html>') }).fetchInstruments(), 'decoding')
  })
})

describe('OptionBoardCacheTest', () => {
  const option: OptionSummary = {
    symbol: 'A', displayName: 'A', type: 'CALL', strike: d('1'), underlyingSymbol: 'S', underlyingFamily: 'S',
    expiration: null, minStep: d('1'), stepPrice: d('1'), marginBuy: null, marginSell: null,
    exchangeFeePerSide: d('0'), exerciseFee: d('0'),
  }

  test('servesFreshRefetchesStaleAndDoesNotCacheFailures', async () => {
    let now = Temporal.Instant.fromEpochMilliseconds(0)
    const cache = new OptionBoardCache(5 * 60_000, () => now)
    let fetches = 0
    const fetch = async () => {
      fetches += 1
      return [option]
    }

    await cache.board(fetch)
    now = now.add({ minutes: 4 })
    await cache.board(fetch)
    expect(fetches).toBe(1)

    now = now.add({ minutes: 2 })
    await expectExchangeErrorAsync(() => cache.board(async () => { throw ExchangeError.network('down') }), 'network')
    expect(await cache.board(fetch)).toEqual([option]) // the failure left nothing behind
    expect(fetches).toBe(2)
  })

  test('concurrentCallersShareOneFetch', async () => {
    const cache = new OptionBoardCache()
    let fetches = 0
    const fetch = async () => {
      fetches += 1
      await Promise.resolve()
      return [option]
    }
    await Promise.all([cache.board(fetch), cache.board(fetch), cache.board(fetch)])
    expect(fetches).toBe(1)
  })
})

describe('RetryPolicyTest', () => {
  test('firdsRetries5xxAndTransportFailuresThenSucceeds', async () => {
    const transport = new FakeTransport((_, attempt) => {
      if (attempt === 1) return { status: 504, body: '' }
      if (attempt === 2) throw ExchangeError.network('timeout')
      return ok('{"response":{"docs":[{"isin":"DE1"}]}}')
    })
    const docs = await withFakeTimers(() => new FIRDSClient(transport).fetchBond('DE1'))
    expect(docs.map((it) => it.isin)).toEqual(['DE1'])
    expect(transport.requests.length).toBe(3)
  })

  test('firdsGivesUpAfterThreeAttempts', async () => {
    const transport = new FakeTransport(() => ({ status: 502, body: '' }))
    const error = await expectExchangeErrorAsync(() => withFakeTimers(() => new FIRDSClient(transport).fetchBond('DE1')), 'network')
    expect(error.message).toBe('HTTP 502')
    expect(transport.requests.length).toBe(3)
  })

  test('clientErrorsAreFinal', async () => {
    const transport = new FakeTransport(() => ({ status: 400, body: '' }))
    await expectExchangeErrorAsync(() => new FIRDSClient(transport).fetchBond('DE1'), 'network')
    expect(transport.requests.length).toBe(1)
  })

  test('bundesbank404IsNoPricesAnd5xxRetriesOnce', async () => {
    const notTracked = new FakeTransport(() => ({ status: 404, body: '' }))
    expect(await new BundesbankClient(notTracked).fetchCleanPrices(['DE1'], '2026-07-01')).toBe('')
    expect(notTracked.requests.length).toBe(1)

    const flaky = new FakeTransport(() => ({ status: 500, body: '' }))
    await expectExchangeErrorAsync(
      () => withFakeTimers(() => new BundesbankClient(flaky).fetchCleanPrices(['DE1'], '2026-07-01')),
      'network',
    )
    expect(flaky.requests.length).toBe(2)
  })
})

describe('RequestShapeTest', () => {
  /** `+` ORs ISINs in the SDMX key, so it must reach the server unescaped. */
  test('bundesbankKeyAndAcceptHeader', async () => {
    const transport = new FakeTransport(() => ok(''))
    await new BundesbankClient(transport).fetchCleanPrices(['DE1', 'DE2'], '2026-07-01')
    expect(transport.requests.length).toBe(1)
    expect(transport.requests[0]).toContain('/BBSSY/D.KCP.EUR..DE1+DE2.?startPeriod=2026-07-01')
    expect(transport.headers[0].Accept).toBe('application/vnd.sdmx.data+csv;version=1.0.0')
  })

  test('firdsListQueryUsesAnExplicitInstantAndGrouping', async () => {
    const transport = new FakeTransport(() => ok('{"grouped":{"isin":{"groups":[{"doclist":{"docs":[{"isin":"DE1"}]}}]}}}'))
    const docs = await new FIRDSClient(transport).fetchIssuerBonds('LEI', Temporal.Instant.from('2026-07-07T10:00:00.123Z'))
    expect(docs.map((it) => it.isin)).toEqual(['DE1'])
    expect(transport.requests.length).toBe(1)
    const url = new URL(transport.requests[0])
    expect(url.searchParams.get('q')).toBe('lei:LEI AND type_s:parent AND bnd_maturity_date:[2026-07-07T10:00:00Z TO *]')
    expect(url.searchParams.get('group.field')).toBe('isin')
  })

  test('cboeKeepsTheIndexPrefixAnd404IsNotFound', async () => {
    const transport = new FakeTransport((url) =>
      url.includes('NOPE') ? { status: 404, body: '' } : ok('{"data":{"current_price":7503.85}}'),
    )
    const cme = new CMEAdapter(transport)
    expectDec(await cme.fetchUnderlyingPrice('_SPX'), '7503.85')
    expect(transport.requests).toEqual(['https://cdn.cboe.com/api/global/delayed_quotes/quotes/_SPX.json'])
    await expectExchangeErrorAsync(() => cme.fetchUnderlyingPrice('NOPE'), 'instrumentNotFound')
  })

  test('treasuryHasNoPricesAndTheOfflineExchangesMakeNoRequests', async () => {
    const transport = new FakeTransport(() => fail('no request expected'))
    expect((await new CMEAdapter(transport).fetchBondPrices(['X'])).size).toBe(0)
    expect((await new CMEAdapter(transport).fetchInstruments()).length).toBeGreaterThan(0)
    expect((await new EurexAdapter(transport).fetchInstruments()).length).toBeGreaterThan(0)
    expectDec((await new CMEAdapter(transport).fetchSpec('ESH26')).initialMargin, '15600')
    await expectExchangeErrorAsync(() => new CMEAdapter(transport).fetchSpec('X'), 'instrumentNotFound')
    expectDec((await new EurexAdapter(transport).fetchSpec('FESXH26')).initialMargin, '3500')
    expect((await new SGXAdapter().fetchInstruments()).length).toBeGreaterThan(0)
    expect(transport.requests).toEqual([])
  })

  test('treasuryScheduleUsesTheLatestIssueOfTheCusip', async () => {
    const body = `
      [{"cusip":"C","securityType":"Note","interestRate":"4.0","maturityDate":"2090-05-15T00:00:00",
        "datedDate":"2086-05-15T00:00:00","issueDate":"2086-05-15T00:00:00","tips":"No","unknownField":"x"},
       {"cusip":"C","securityType":"Note","interestRate":"9.0","maturityDate":"2090-05-15T00:00:00",
        "datedDate":"2086-05-15T00:00:00","issueDate":"2085-05-15T00:00:00","tips":"No"}]`
    const schedule = await new CMEAdapter(new FakeTransport(() => ok(body))).fetchBondSchedule('C')
    expectDec(schedule.flows[0].amount, '2') // the 4% record: 4/2 per 100 face
    expect(schedule.flows.length).toBe(8 + 1)
  })

  test('treasuryScheduleOfAnUnknownCusipIsNotFound', async () => {
    const cme = new CMEAdapter(new FakeTransport(() => ok('[]')))
    await expectExchangeErrorAsync(() => cme.fetchBondSchedule('C'), 'instrumentNotFound')
  })

  test('aBrowserUsesTheSameOriginProxyPaths', async () => {
    const transport = new FakeTransport((url) => (url.includes('quotes') ? ok('{"data":{"current_price":1}}') : ok('[]')))
    const cme = new CMEAdapter(transport, { cboe: '/api/cboe/', treasury: '/api/treasury/securities/search' })
    await cme.fetchUnderlyingPrice('_SPX')
    await cme.fetchBond('C')
    expect(transport.requests).toEqual(['/api/cboe/quotes/_SPX.json', '/api/treasury/securities/search?cusip=C&format=json'])
  })
})
