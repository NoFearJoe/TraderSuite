import { X509Certificate } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decodeCboeChain } from '../src/exchange/Cboe'
import { decodeTDSecurityRecords } from '../src/exchange/Treasury'
import { RUSSIAN_TRUSTED_ROOT_CA, RUSSIAN_TRUSTED_ROOT_CA_SHA256, isMoexHost, moexAgent, moexTrustingFetch } from './moexTls'
import { handle, resolve, trimCboeChain, trimTreasurySearch } from './worker'
import { clearCache, handler, type GatewayEvent } from './yandex'

const chainRow = {
  option: 'SPY261218C00730000', bid: 10.5, bid_size: 3, ask: 10.9, ask_size: 4, iv: 0.15, delta: 0.5,
  open_interest: 100, last_trade_price: 10.7, theo: 10.6, last_trade_time: '2026-11-06T15:20:53',
}
const chain = { timestamp: 't', symbol: 'SPY', data: { symbol: 'SPY', current_price: 735.29, options: [chainRow, 'junk'] } }
const treasuryRow = {
  cusip: '91282CAB7', securityType: 'Note', interestRate: '4.125', maturityDate: '2030-11-15T00:00:00',
  datedDate: '2025-11-15T00:00:00', issueDate: '2025-11-17T00:00:00', tips: 'No', auctionDate: 'x', cmbAuction: 'No',
}

describe('trimming', () => {
  it('keeps what CboeParsing reads and nothing of the rest of a row', () => {
    const trimmed = trimCboeChain(chain) as typeof chain
    expect(trimmed.data.options[0]).toEqual({ option: chainRow.option, bid: 10.5, ask: 10.9, last_trade_price: 10.7 })
    expect(trimmed.data.options[1]).toBe('junk')
    expect(trimmed.data.current_price).toBe(735.29)
    expect(trimmed.symbol).toBe('SPY')
    // The app decodes the cut chain to the same rows as the full one.
    expect(decodeCboeChain(JSON.stringify(trimmed))).toEqual(decodeCboeChain(JSON.stringify(chain)))
  })

  it('keeps what TreasuryParsing reads', () => {
    const trimmed = trimTreasurySearch([treasuryRow])
    expect(decodeTDSecurityRecords(JSON.stringify(trimmed))).toEqual(decodeTDSecurityRecords(JSON.stringify([treasuryRow])))
    expect(trimmed).toEqual([{
      cusip: '91282CAB7', securityType: 'Note', interestRate: '4.125', maturityDate: '2030-11-15T00:00:00',
      datedDate: '2025-11-15T00:00:00', issueDate: '2025-11-17T00:00:00', tips: 'No',
    }])
  })

  it('leaves documents of an unexpected shape alone', () => {
    expect(trimCboeChain({ data: {} })).toEqual({ data: {} })
    expect(trimTreasurySearch({ error: 'x' })).toEqual({ error: 'x' })
  })
})

describe('routing', () => {
  it('maps the allowed paths and rejects the rest', () => {
    const ok = resolve(new URL('https://x/api/treasury/securities/search?format=json&type=Note'))
    expect(ok).not.toBeInstanceOf(Response)
    expect((ok as { upstream: string }).upstream)
      .toBe('https://www.treasurydirect.gov/TA_WS/securities/search?format=json&type=Note')
    expect((resolve(new URL('https://x/api/cboe/options/../x.json')) as Response).status).toBe(404)
    expect((resolve(new URL('https://x/api/treasury/securities/search?days=3')) as Response).status).toBe(400)
  })
})

describe('MOEX', () => {
  const target = (path: string) => resolve(new URL(`https://x/api/moex/${path}`))
  const ok = (path: string) => target(path) as { upstream: string; ttlSeconds: number }
  const status = (path: string) => (target(path) as Response).status

  it('passes the ISS documents the app reads, each with its lifetime', () => {
    expect(ok('engines/futures/markets/forts/securities.json?iss.meta=off&iss.only=securities&securities.columns=SECID,SHORTNAME'))
      .toEqual(expect.objectContaining({
        upstream: 'https://iss.moex.com/iss/engines/futures/markets/forts/securities.json?iss.meta=off&iss.only=securities&securities.columns=SECID,SHORTNAME',
        ttlSeconds: 3600,
      }))
    expect(ok('engines/futures/markets/options/securities.json').ttlSeconds).toBe(3600)
    expect(ok('engines/stock/markets/bonds/securities.json?securities=SU26238RMFS4,RU000A105KU0&marketdata.columns=SECID,LAST').ttlSeconds).toBe(300)
    expect(ok('securities/SU26238RMFS4/bondization.json?limit=100&start=0').ttlSeconds).toBe(6 * 3600)
    expect(ok('engines/stock/markets/bonds/securities.json?marketdata_yields.columns=SECID,EFFECTIVEYIELD').ttlSeconds).toBe(300)
    expect(ok('securities.json?iss.only=securities&q=SU26238RMFS4&securities.columns=secid,emitent_id,emitent_title').ttlSeconds).toBe(6 * 3600)
    expect(ok('engines/stock/zcyc.json?iss.meta=off&iss.only=yearyields').ttlSeconds).toBe(3600)
    for (const path of [
      'engines/futures/markets/forts/securities/SiZ6.json',
      'engines/stock/markets/bonds/securities/SU26238RMFS4.json',
      'engines/stock/markets/shares/boards/TQBR/securities/SBER.json',
      'engines/currency/markets/selt/boards/CETS/securities/USD000UTSTOM.json',
      'engines/stock/markets/index/securities/IMOEX.json',
    ]) expect(ok(path).ttlSeconds).toBe(60)
  })

  it('rejects any other path or parameter', () => {
    expect(status('engines/futures/markets/forts/securities/../../../index.json')).toBe(404)
    expect(status('engines/futures/markets/forts/securities/Si%2F..%2Fx.json')).toBe(404)
    expect(status('engines/stock/markets/shares/securities.json')).toBe(404)
    expect(status('index.json')).toBe(404)
    expect(status('engines/futures/markets/forts/securities.json?callback=x')).toBe(400)
  })

  it('fetches through the fetch it is given, which trusts the Russian root for MOEX', async () => {
    const upstream = vi.fn<typeof fetch>(async () => new Response('{"securities":{"columns":[],"data":[]}}', {
      headers: { 'Content-Type': 'application/json', 'Set-Cookie': 'a=b' },
    }))
    const answer = await handle(new Request('https://x/api/moex/engines/futures/markets/forts/securities.json?iss.meta=off'), upstream)
    expect(answer.status).toBe(200)
    expect(answer.headers.get('Cache-Control')).toBe('public, max-age=3600')
    expect(answer.headers.get('Set-Cookie')).toBeNull()
    expect(upstream.mock.calls[0][0]).toBe('https://iss.moex.com/iss/engines/futures/markets/forts/securities.json?iss.meta=off')
  })

  it('trusts the Russian Trusted Root CA published by Gosuslugi, for MOEX hosts only', () => {
    const root = new X509Certificate(RUSSIAN_TRUSTED_ROOT_CA)
    expect(root.fingerprint256).toBe(RUSSIAN_TRUSTED_ROOT_CA_SHA256)
    expect(root.subject).toContain('CN=Russian Trusted Root CA')
    expect(new Date(root.validTo).getUTCFullYear()).toBe(2032)
    // The public roots stay: a return to a public certificate keeps working.
    expect((moexAgent().options.ca as string[]).length).toBeGreaterThan(100)
    expect(['iss.moex.com', 'moex.com', 'www.moex.com'].map(isMoexHost)).toEqual([true, true, true])
    expect(['moex.com.evil.io', 'notmoex.com', 'cdn.cboe.com'].map(isMoexHost)).toEqual([false, false, false])
  })

  it('leaves every other host to the global fetch', async () => {
    const global = vi.fn<typeof fetch>(async () => new Response('ok'))
    vi.stubGlobal('fetch', global)
    try {
      await moexTrustingFetch('https://cdn.cboe.com/api/x.json')
      await moexTrustingFetch('http://iss.moex.com/iss/index.json')
      expect(global).toHaveBeenCalledTimes(2)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('the Yandex Cloud Function', () => {
  const fetchMock = vi.fn<typeof fetch>()
  beforeEach(() => {
    clearCache()
    fetchMock.mockReset()
    fetchMock.mockImplementation(async () => new Response(JSON.stringify(chain), {
      headers: { 'Content-Type': 'application/json', ETag: '"e"', 'Set-Cookie': 'a=b' },
    }))
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  const get = (path: string, headers: Record<string, string> = {}, query: Record<string, string[]> = {}): GatewayEvent =>
    ({ httpMethod: 'GET', path, headers, multiValueQueryStringParameters: query })

  it('answers the cut chain, gzipped when the browser accepts it', async () => {
    const big = { ...chain, data: { ...chain.data, options: Array.from({ length: 50 }, () => chainRow) } }
    fetchMock.mockImplementation(async () => new Response(JSON.stringify(big), {
      headers: { 'Content-Type': 'application/json', ETag: '"e"', 'Set-Cookie': 'a=b' },
    }))
    const answer = await handler(get('/api/cboe/options/SPY.json', { 'accept-encoding': 'gzip, deflate, br' }))
    expect(answer.statusCode).toBe(200)
    expect(answer.isBase64Encoded).toBe(true)
    expect(answer.headers['Content-Encoding']).toBe('gzip')
    expect(answer.headers['set-cookie']).toBeUndefined()
    expect(answer.headers['etag']).toBeUndefined()
    expect(answer.headers['cache-control']).toBe('public, max-age=60')
    const body = JSON.parse(gunzipSync(Buffer.from(answer.body, 'base64')).toString())
    expect(body).toEqual(trimCboeChain(big))
    expect(fetchMock.mock.calls[0][0]).toBe('https://cdn.cboe.com/api/global/delayed_quotes/options/SPY.json')
  })

  it('sends small or non-gzip answers plain', async () => {
    const answer = await handler(get('/api/cboe/quotes/SPY.json'))
    expect(answer.headers['Content-Encoding']).toBeUndefined()
    expect(JSON.parse(Buffer.from(answer.body, 'base64').toString())).toEqual(chain)
  })

  it('passes the query through and serves repeats from the instance cache until the TTL ends', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const event = get('/api/treasury/securities/search', {}, { format: ['json'], type: ['Note'] })
    fetchMock.mockImplementation(async () => new Response(JSON.stringify([treasuryRow])))
    await handler(event)
    await handler(event)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe('https://www.treasurydirect.gov/TA_WS/securities/search?format=json&type=Note')
    vi.setSystemTime(Date.now() + 6 * 3600 * 1000 + 1)
    await handler(event)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not cache failures', async () => {
    fetchMock.mockImplementation(async () => new Response('busy', { status: 504 }))
    const event = get('/api/firds/esma_registers_firds/select', {}, { q: ['x'] })
    expect((await handler(event)).statusCode).toBe(504)
    await handler(event)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('rejects other methods and unknown paths without calling upstream', async () => {
    expect((await handler({ ...get('/api/cboe/quotes/SPY.json'), httpMethod: 'POST' })).statusCode).toBe(405)
    expect((await handler({ ...get('/api/cboe/quotes/SPY.json'), httpMethod: 'OPTIONS' })).statusCode).toBe(204)
    expect((await handler(get('/api/other'))).statusCode).toBe(404)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reports an unreachable upstream as 502', async () => {
    fetchMock.mockRejectedValue(new TypeError('network'))
    expect((await handle(new Request('https://x/api/cboe/quotes/SPY.json'))).status).toBe(502)
  })
})
