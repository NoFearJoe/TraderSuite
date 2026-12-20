import { describe, expect, test } from 'vitest'
import { CMEAdapter } from './CME'
import { EurexAdapter } from './EurexSGX'
import { moexTrustingFetch } from '../../proxy/moexTls'
import { FetchTransport } from './Http'
import { ISSClient } from './ISS'
import { MoexAdapter } from './MoexAdapter'

/**
 * Hits the REAL public APIs through the real transport (Node: the real hosts, no proxy). Off by
 * default; run it after touching a client, a query or a mapping, and when a feed is suspected to
 * have changed:
 *
 *     LIVE_EXCHANGE_TESTS=1 npx vitest run src/exchange/LiveSmoke.test.ts
 */
const live = process.env.LIVE_EXCHANGE_TESTS === '1'
/** MOEX's certificate is of the Russian Trusted Root CA, which Node doesn't trust (`proxy/moexTls.ts`). */
const moexAdapter = () => new MoexAdapter(new ISSClient(new FetchTransport(60_000, moexTrustingFetch)))
const log = (message: string) => console.log(`[live] ${message}`)

describe.skipIf(!live)('LiveSmokeTest', () => {
  test('moexFutures', { timeout: 120_000 }, async () => {
    const moex = moexAdapter()
    const instruments = await moex.fetchInstruments()
    log(`MOEX futures: ${instruments.length}, first=${JSON.stringify(instruments[0])}`)
    expect(instruments.length).toBeGreaterThan(0)
    const spec = await moex.resolveFrontContract('Si')
    log(`MOEX Si front: ${JSON.stringify(spec)}`)
    expect(spec.stepPrice.gt(0) && spec.initialMargin.gt(0)).toBe(true)
  })

  test('moexBonds', { timeout: 120_000 }, async () => {
    const moex = moexAdapter()
    const bonds = await moex.fetchBonds()
    log(`MOEX bonds: ${bonds.length}, priced=${bonds.filter((it) => it.lastPricePercent != null).length}`)
    expect(bonds.length).toBeGreaterThan(0)
    const ofz = bonds.find((it) => it.category === 'GOVERNMENT' && it.couponValue != null)!
    log(`MOEX OFZ: ${JSON.stringify(ofz)}`)
    const schedule = await moex.fetchBondSchedule(ofz.symbol)
    log(`MOEX schedule ${ofz.symbol}: ${schedule.flows.length} flows`)
    expect(schedule.flows.length).toBeGreaterThan(0)
    expect(await moex.fetchBond(ofz.symbol)).not.toBeNull()
    log(`MOEX prices: ${JSON.stringify([...(await moex.fetchBondPrices([ofz.symbol])).entries()])}`)
  })

  test('moexOptions', { timeout: 180_000 }, async () => {
    const moex = moexAdapter()
    const underlyings = await moex.fetchOptionUnderlyings()
    log(`MOEX option underlyings: ${underlyings.length}, top=${JSON.stringify(underlyings.slice(0, 3))}`)
    expect(underlyings.length).toBeGreaterThan(0)
    const chain = await moex.fetchOptionChain(underlyings[0].family)
    log(`MOEX chain ${underlyings[0].family}: ${chain.length}, first=${JSON.stringify(chain[0])}`)
    expect(chain.length).toBeGreaterThan(0)
    const price = await moex.fetchUnderlyingPrice(chain[0].underlyingSymbol)
    log(`MOEX underlying ${chain[0].underlyingSymbol}: ${price}`)
    expect(price).not.toBeNull()
  })

  test('treasuries', { timeout: 120_000 }, async () => {
    const cme = new CMEAdapter()
    const bonds = await cme.fetchBonds()
    log(`Treasuries: ${bonds.length}, first=${JSON.stringify(bonds[0])}`)
    expect(bonds.length).toBeGreaterThan(0)
    log(`Treasury schedule: ${(await cme.fetchBondSchedule(bonds[0].symbol)).flows.length} flows`)
    expect(await cme.fetchBond(bonds[0].symbol)).not.toBeNull()
  })

  test('usOptions', { timeout: 120_000 }, async () => {
    const cme = new CMEAdapter()
    const chain = await cme.fetchOptionChain('SPY')
    log(`Cboe SPY: ${chain.length}, quoted=${chain.filter((it) => it.referencePremium != null).length}, first=${JSON.stringify(chain[0])}`)
    expect(chain.length).toBeGreaterThan(0)
    const price = await cme.fetchUnderlyingPrice('_SPX')
    log(`Cboe _SPX: ${price}`)
    expect(price).not.toBeNull()
  })

  test('germanBonds', { timeout: 120_000 }, async () => {
    const eurex = new EurexAdapter()
    const bonds = await eurex.fetchBonds()
    log(`German bonds: ${bonds.length}, names=${bonds.map((it) => it.displayName).join(', ')}`)
    expect(bonds.length).toBeGreaterThan(0)
    // A real long-dated Bund: the list also holds paper the Bundesbank doesn't track.
    const bund = 'DE0001102341'
    const prices = await eurex.fetchBondPrices([bund])
    log(`Bundesbank ${bund}: ${JSON.stringify([...prices.entries()])}`)
    expect(prices.get(bund)!.percent.gt(0)).toBe(true)
    log(`Bund: ${JSON.stringify(await eurex.fetchBond(bund))}`)
    expect((await eurex.fetchBondSchedule(bund)).flows.length).toBeGreaterThan(0)
  })
})
