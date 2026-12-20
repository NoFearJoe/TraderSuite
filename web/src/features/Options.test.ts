import { Temporal } from 'temporal-polyfill'
import { describe, expect, it } from 'vitest'
import type { ContractSpec } from '../core/ContractSpec'
import { type Decimal, d, over } from '../core/decimal'
import { Black76 } from '../core/options/Black76'
import type { OptionType } from '../core/options/OptionInstrument'
import type { OptionChainProviding, OptionSummary, OptionUnderlying } from '../exchange/Capabilities'
import { ExchangeRegistry } from '../exchange/ExchangeRegistry'
import {
  ExchangeError, ExchangeID, type ExchangeAdapter, type InstrumentSummary,
} from '../exchange/ExchangeTypes'
import { useStoreTest } from '../persistence/StoreTestSupport'
import { CalcDraftStore, OptionStrategyStore } from '../persistence/Stores'
import { expectDec } from '../test/support'
import { CalcKind, RiskChoice } from './Calculators'
import { formatStrike } from './Formatting'
import {
  OptionCalcDraft, OptionCardViewModel, OptionChainViewModel, OptionOutcome, OptionStrategyEditorViewModel,
  OptionStrategyListViewModel, OptionsViewModel, decodedPayload, displayCode, initialOptionsExchange, initialOptionsFamily,
  lastFamilyKey,
} from './Options'

class FakeOptionAdapter implements ExchangeAdapter, OptionChainProviding {
  readonly exchangeID: ExchangeID
  readonly board: OptionSummary[]
  readonly prices: Map<string, Decimal>
  readonly shouldThrow: boolean
  /** Holds the underlyings fetch back (race tests). */
  readonly gate: Promise<void> | null

  constructor(args: {
    exchangeID?: ExchangeID
    board?: OptionSummary[]
    prices?: Record<string, Decimal>
    shouldThrow?: boolean
    gate?: Promise<void>
  } = {}) {
    this.exchangeID = args.exchangeID ?? ExchangeID.MOEX
    this.board = args.board ?? []
    this.prices = new Map(Object.entries(args.prices ?? {}))
    this.shouldThrow = args.shouldThrow ?? false
    this.gate = args.gate ?? null
  }

  async fetchInstruments(): Promise<InstrumentSummary[]> { return [] }
  async fetchSpec(symbol: string): Promise<ContractSpec> { throw ExchangeError.instrumentNotFound(symbol) }
  async resolveFrontContract(family: string): Promise<ContractSpec> { throw ExchangeError.instrumentNotFound(family) }

  async fetchOptionUnderlyings(): Promise<OptionUnderlying[]> {
    await this.gate
    if (this.shouldThrow) throw ExchangeError.decoding('boom')
    const groups = new Map<string, number>()
    for (const option of this.board) groups.set(option.underlyingFamily, (groups.get(option.underlyingFamily) ?? 0) + 1)
    return [...groups].map(([family, count]) => ({ family, displayName: family, optionCount: count }))
  }

  async fetchOptionChain(underlyingAsset: string): Promise<OptionSummary[]> {
    if (this.shouldThrow) throw ExchangeError.decoding('boom')
    return this.board.filter((it) => it.underlyingFamily === underlyingAsset)
  }

  async fetchUnderlyingPrice(symbol: string): Promise<Decimal | null> {
    if (this.shouldThrow) throw ExchangeError.decoding('boom')
    return this.prices.get(symbol) ?? null
  }
}

/** A promise plus its resolver (Kotlin's `CompletableDeferred<Unit>`). */
function deferred(): { promise: Promise<void>; complete: () => void } {
  let complete = () => {}
  const promise = new Promise<void>((resolve) => { complete = resolve })
  return { promise, complete }
}

const at = (seconds: number) => Temporal.Instant.fromEpochMilliseconds(seconds * 1000)
const NOW = at(1_780_000_000)
const NEAR = NOW.add({ hours: 24 * 30 })
const FAR = NOW.add({ hours: 24 * 120 })
const PAST = NOW.subtract({ hours: 24 })

function sampleOption(args: {
  symbol?: string
  type?: OptionType
  strike?: string
  underlying?: string
  family?: string
  expiration?: Temporal.Instant | null
  minStep?: string
  stepPrice?: string
  marginBuy?: string | null
  marginSell?: string | null
  fee?: string
} = {}): OptionSummary {
  const symbol = args.symbol ?? 'SI90000'
  const marginBuy = args.marginBuy === undefined ? '5000' : args.marginBuy
  const marginSell = args.marginSell === undefined ? '12000' : args.marginSell
  return {
    symbol,
    displayName: symbol,
    type: args.type ?? 'CALL',
    strike: d(args.strike ?? '90000'),
    underlyingSymbol: args.underlying ?? 'SiU6',
    underlyingFamily: args.family ?? 'Si',
    expiration: args.expiration === undefined ? NEAR : args.expiration,
    minStep: d(args.minStep ?? '1'),
    stepPrice: d(args.stepPrice ?? '1'),
    marginBuy: marginBuy == null ? null : d(marginBuy),
    marginSell: marginSell == null ? null : d(marginSell),
    exchangeFeePerSide: d(args.fee ?? '2.5'),
    exerciseFee: d('2.5'),
  }
}

const cardModel = (option: OptionSummary = sampleOption(), drafts: CalcDraftStore | null = null) =>
  new OptionCardViewModel({ option, exchange: ExchangeID.MOEX, drafts, now: () => NOW })

function value<T>(outcome: OptionOutcome<T>): T {
  expect(outcome.kind).toBe('value')
  return (outcome as { kind: 'value'; value: T }).value
}

const expectInvalid = (outcome: OptionOutcome<unknown>) => expect(outcome.kind).toBe('invalid')

const ms = (instant: Temporal.Instant | null | undefined) => instant?.epochMilliseconds

describe('OptionsPure', () => {
  it('the first exchange is the saved one, else the default, else the first with options', () => {
    const both = [ExchangeID.MOEX, ExchangeID.CME]
    expect(initialOptionsExchange({ saved: 'cme', defaultExchange: ExchangeID.MOEX, exchanges: both })).toBe(ExchangeID.CME)
    expect(initialOptionsExchange({ saved: null, defaultExchange: ExchangeID.MOEX, exchanges: both })).toBe(ExchangeID.MOEX)
    expect(initialOptionsExchange({ saved: 'sgx', defaultExchange: ExchangeID.CME, exchanges: both })).toBe(ExchangeID.CME)
    // EUREX has no options: the first that has.
    expect(initialOptionsExchange({ saved: null, defaultExchange: ExchangeID.EUREX, exchanges: both })).toBe(ExchangeID.MOEX)
    expect(initialOptionsExchange({ saved: null, defaultExchange: ExchangeID.EUREX, exchanges: [] })).toBeNull()
  })

  it('the chain opens on the last family of the exchange, else the first of the board (web)', () => {
    expect(initialOptionsFamily('RTS', ['Si', 'RTS'])).toBe('RTS')
    expect(initialOptionsFamily('RTS', null)).toBe('RTS') // the board hasn't loaded: trust it
    expect(initialOptionsFamily('GONE', ['Si', 'RTS'])).toBe('Si')
    expect(initialOptionsFamily(null, ['Si', 'RTS'])).toBe('Si')
    expect(initialOptionsFamily(null, null)).toBeNull()
    expect(initialOptionsFamily('Si', [])).toBeNull()
    expect(lastFamilyKey(ExchangeID.MOEX)).toBe('options.family.moex')
    expect(lastFamilyKey(ExchangeID.CME)).toBe('options.family.cme')
  })

  it('displayCode strips the index prefix', () => {
    expect(displayCode('_SPX')).toBe('SPX')
    expect(displayCode('Si')).toBe('Si')
  })

  it('strikes keep their decimals', () => {
    expect(formatStrike(d('1.125'), 'ru')).toBe('1,125')
    expect(formatStrike(d('90000'), 'ru')).toBe('90 000')
    expect(formatStrike(d('9E+4'), 'ru')).toBe('90 000')
    expect(formatStrike(d('182.50'), 'ru')).toBe('182,5')
  })

  it('a Cboe expiration reads on its own day in winter', () => {
    // 16:00 in New York after DST ended is already midnight of the NEXT day in Moscow.
    const expiration = Temporal.ZonedDateTime.from('2026-11-06T16:00[America/New_York]').toInstant()
    const now = Temporal.ZonedDateTime.from('2026-11-04T12:00[America/New_York]').toInstant()
    expect(expiration.toZonedDateTimeISO('Europe/Moscow').toPlainDate().toString()).toBe('2026-11-07')
    expect(expiration.toZonedDateTimeISO(ExchangeID.info(ExchangeID.CME).zone).toPlainDate().toString()).toBe('2026-11-06')
    const model = new OptionCardViewModel({ option: sampleOption({ expiration }), exchange: ExchangeID.CME, now: () => now })
    expect(model.daysToExpiry).toBe(2)
  })

  it('the board searches code and friendly name', async () => {
    const model = new OptionsViewModel(new ExchangeRegistry([
      new FakeOptionAdapter({ board: [sampleOption(), sampleOption({ symbol: 'RI1', family: 'RTS' })] }),
    ]))
    await model.load(ExchangeID.MOEX)
    expect(model.families('si').map((it) => it.family)).toEqual(['Si'])
    expect(model.families('rts').map((it) => it.family)).toEqual(['RTS'])
    expect(model.families('  ')).toHaveLength(2)
    expect(model.families('xyz')).toHaveLength(0)
    expect(model.families('доллар', (it) => (it === 'Si' ? 'Доллар' : it)).map((it) => it.family)).toEqual(['Si'])
  })

  it('chains are lazy and cached', async () => {
    const model = new OptionsViewModel(new ExchangeRegistry([
      new FakeOptionAdapter({ board: [sampleOption({ symbol: 'SI1' }), sampleOption({ symbol: 'RI1', family: 'RTS' })] }),
    ]))
    await model.load(ExchangeID.MOEX)
    expect(model.cachedChain('Si')).toBeNull()
    expect((await model.loadChain('Si', ExchangeID.MOEX)).map((it) => it.symbol)).toEqual(['SI1'])
    expect(model.cachedChain('Si')?.map((it) => it.symbol)).toEqual(['SI1'])
  })

  it('a failed load reports and a forced reload recovers', async () => {
    const registry = new ExchangeRegistry([new FakeOptionAdapter({ shouldThrow: true })])
    const model = new OptionsViewModel(registry)
    await model.load(ExchangeID.MOEX)
    expect(model.errorMessage).not.toBeNull()
    expect(model.underlyings).toHaveLength(0)
    expect(model.isLoading).toBe(false)

    registry.register(new FakeOptionAdapter({ board: [sampleOption()] }))
    await model.load(ExchangeID.MOEX, true)
    expect(model.errorMessage).toBeNull()
    expect(model.underlyings).toHaveLength(1)
  })

  it('a slow load for the previous exchange is discarded', async () => {
    const gate = deferred()
    const registry = new ExchangeRegistry([
      new FakeOptionAdapter({ board: [sampleOption()], gate: gate.promise }),
      new FakeOptionAdapter({ exchangeID: ExchangeID.CME, board: [sampleOption({ symbol: 'SPX1', family: '_SPX' })] }),
    ])
    const model = new OptionsViewModel(registry)
    const moex = model.load(ExchangeID.MOEX)
    expect(model.isLoading).toBe(true)
    await model.load(ExchangeID.CME)
    expect(model.underlyings.map((it) => it.family)).toEqual(['_SPX'])

    gate.complete()
    await moex
    expect(model.underlyings.map((it) => it.family)).toEqual(['_SPX'])
    expect(model.isLoading).toBe(false)
  })

  it('switching clears the board while the new one loads', async () => {
    const gate = deferred()
    const registry = new ExchangeRegistry([
      new FakeOptionAdapter({ board: [sampleOption()] }),
      new FakeOptionAdapter({ exchangeID: ExchangeID.CME, board: [sampleOption({ symbol: 'SPX1', family: '_SPX' })], gate: gate.promise }),
    ])
    const model = new OptionsViewModel(registry)
    await model.load(ExchangeID.MOEX)
    const cme = model.load(ExchangeID.CME)
    expect(model.underlyings).toHaveLength(0)
    expect(model.isLoading).toBe(true)
    gate.complete()
    await cme
    expect(model.underlyings.map((it) => it.family)).toEqual(['_SPX'])
    expect(model.isLoading).toBe(false)
  })

  it('an exchange without options is unsupported', async () => {
    const model = new OptionsViewModel(new ExchangeRegistry())
    await model.load(ExchangeID.MOEX)
    expect(model.errorMessage).not.toBeNull()
    expect(model.isLoading).toBe(false)
  })

  const chain = (...options: OptionSummary[]) =>
    new OptionChainViewModel({ family: 'Si', exchange: ExchangeID.MOEX, chain: options, now: NOW })

  it('the chain selects the nearest live series', () => {
    const model = chain(
      sampleOption({ symbol: 'A', expiration: FAR }), sampleOption({ symbol: 'B', expiration: PAST }),
      sampleOption({ symbol: 'C', expiration: NEAR }), sampleOption({ symbol: 'D', type: 'PUT', expiration: NEAR }),
    )
    expect(model.expirations.map(ms)).toEqual([PAST, NEAR, FAR].map(ms))
    expect(ms(model.selectedExpiration)).toBe(ms(NEAR))
  })

  it('rows pair call and put ascending', () => {
    const model = chain(
      sampleOption({ symbol: 'C91', strike: '91000' }),
      sampleOption({ symbol: 'C90', strike: '90000' }),
      // The feed's scale differs: still one strike.
      sampleOption({ symbol: 'P90', type: 'PUT', strike: '90000.0' }),
      sampleOption({ symbol: 'OTHER', strike: '95000', expiration: FAR }),
    )
    const rows = model.rows
    expect(rows).toHaveLength(2)
    expect(rows[0].call?.symbol).toBe('C90')
    expect(rows[0].put?.symbol).toBe('P90')
    expect(rows[1].call?.symbol).toBe('C91')
    expect(rows[1].put).toBeNull()
    expect(model.underlyingSymbol).toBe('SiU6')
  })

  it('the chain autofills an empty field only', async () => {
    const provider = new FakeOptionAdapter({ prices: { SiU6: d('78104') } })
    const empty = chain(sampleOption())
    await empty.autoFillFuturesPrice(provider)
    expect(empty.futuresPriceText).toBe('78104')

    const typed = chain(sampleOption())
    typed.futuresPriceText = '90000'
    await typed.autoFillFuturesPrice(provider)
    expect(typed.futuresPriceText).toBe('90000')

    const noQuote = chain(sampleOption())
    await noQuote.autoFillFuturesPrice(new FakeOptionAdapter())
    expect(noQuote.futuresPriceText).toBe('')
  })

  it('ATM is the strike nearest to the typed price', () => {
    const model = chain(
      sampleOption({ symbol: 'C90', strike: '90000' }), sampleOption({ symbol: 'C91', strike: '91000' }),
      sampleOption({ symbol: 'C92', strike: '92000' }),
    )
    expect(model.atmStrike).toBeNull()
    model.futuresPriceText = '90 400'
    expectDec(model.atmStrike, '90000')
    model.futuresPriceText = '91 700'
    expectDec(model.atmStrike, '92000')
  })

  it('card basics', () => {
    const model = cardModel(sampleOption({ minStep: '0.5' }))
    expect(model.daysToExpiry).toBe(30)
    expect(model.isExpired).toBe(false)
    expectDec(model.pointValue, '2')
  })

  it('implied vol round trip', () => {
    const years = over(d(30), d(365))
    const premium = Black76.price({ type: 'CALL', futures: d('90000'), strike: d('90000'), timeToExpiryYears: years, volatility: d('0.25') })
    const model = cardModel()
    model.futuresPriceText = '90000'
    model.premiumText = premium.toFixed()
    const output = value(model.analysis)
    expect(output.impliedVol.minus(d('0.25')).abs().lt(d('0.001'))).toBe(true)
    expect(output.greeks.delta.gt(d('0.5')) && output.greeks.delta.lt(d('0.6'))).toBe(true)
    expectDec(output.breakeven, d('90000').plus(premium))
  })

  it('a premium out of bounds is reported', () => {
    const model = cardModel()
    model.futuresPriceText = '90000'
    model.premiumText = '91000'
    expectInvalid(model.analysis)
  })

  it('an expired option blocks the model', () => {
    const model = cardModel(sampleOption({ expiration: PAST }))
    expect(model.isExpired).toBe(true)
    model.futuresPriceText = '90000'
    model.premiumText = '500'
    expectInvalid(model.analysis)
  })

  it('what-if at expiry is the payoff', () => {
    const model = cardModel()
    model.futuresPriceText = '90000'
    model.premiumText = '800'
    model.whatIfFuturesText = '92000'
    model.whatIfDaysText = '30'
    const long = value(model.whatIf)
    expect(long.remainingDays).toBe(0)
    expectDec(long.profitPoints, '1200')
    expectDec(long.profitMoney, '1200')

    model.direction = 'SHORT'
    expectDec(value(model.whatIf).profitPoints, '-1200')
  })

  it('what-if before expiry reprices with Black-76', () => {
    const price = (days: number) => Black76.price({
      type: 'CALL', futures: d('90000'), strike: d('90000'), timeToExpiryYears: over(d(days), d(365)), volatility: d('0.25'),
    })
    const paid = price(30)
    const later = price(20)
    const model = cardModel()
    model.futuresPriceText = '90000'
    model.premiumText = paid.toFixed()
    model.whatIfFuturesText = '90000'
    model.whatIfDaysText = '10'
    model.whatIfVolText = '25'
    const output = value(model.whatIf)
    expect(output.remainingDays).toBe(20)
    expect(output.profitPoints.minus(later.minus(paid)).abs().lt(1)).toBe(true)
    expect(output.profitPoints.lt(0)).toBe(true)
  })

  it('what-if rejects bad input', () => {
    const model = cardModel()
    model.futuresPriceText = '90000'
    model.premiumText = '800'
    model.whatIfFuturesText = '92000'
    model.whatIfVolText = 'abc'
    expectInvalid(model.whatIf)
    model.whatIfVolText = ''
    model.whatIfDaysText = '-1'
    expectInvalid(model.whatIf)
  })

  it('long sizing risks the whole premium', () => {
    const model = cardModel()
    model.futuresPriceText = '90000'
    model.premiumText = '800'
    const output = value(model.sizing(d('100000')))
    // 1000 / (800 + 5) = 1; the margin cap is 20.
    expect(output.result.recommendedLots).toBe(1)
    expect(output.result.limitedByMargin).toBe(false)
    expectDec(output.totalMargin, '5000')
  })

  it('a premium-style option sizes on the premium', () => {
    // Cboe: no margins at all, 100x point value.
    const model = cardModel(sampleOption({ strike: '500', minStep: '0.01', stepPrice: '1', marginBuy: null, marginSell: null, fee: '0' }))
    model.futuresPriceText = '500'
    model.premiumText = '5'
    const output = value(model.sizing(d('100000')))
    expect(output.result.recommendedLots).toBe(2)
    expectDec(output.totalMargin, '1000')
  })

  it('short sizing needs a stop on the right side', () => {
    const model = cardModel()
    model.futuresPriceText = '90000'
    model.premiumText = '800'
    model.direction = 'SHORT'
    expectInvalid(model.sizing(d('100000')))

    model.stopPremiumText = '1200'
    const output = value(model.sizing(d('100000')))
    expect(output.result.recommendedLots).toBe(2)
    expectDec(output.totalMargin, '24000')

    model.stopPremiumText = '700'
    expectInvalid(model.sizing(d('100000')))
  })

  it('short sizing needs a seller margin', () => {
    const model = cardModel(sampleOption({ marginSell: null }))
    model.futuresPriceText = '90000'
    model.premiumText = '800'
    model.direction = 'SHORT'
    model.stopPremiumText = '1200'
    expectInvalid(model.sizing(d('100000')))
  })

  it('sizing asks for a deposit and a risk', () => {
    const model = cardModel()
    model.futuresPriceText = '90000'
    model.premiumText = '800'
    expectInvalid(model.sizing(null))
    model.riskChoice = RiskChoice.Custom
    expectInvalid(model.sizing(d('100000')))
    model.customRiskText = '2'
    value(model.sizing(d('100000')))
  })

  it('the card autofills an empty field only and stays silent on errors', async () => {
    const provider = new FakeOptionAdapter({ prices: { SiU6: d('78104') } })
    const empty = cardModel()
    await empty.autoFillFuturesPrice(provider)
    expect(empty.futuresPriceText).toBe('78104')

    const typed = cardModel()
    typed.futuresPriceText = '90000'
    await typed.autoFillFuturesPrice(provider)
    expect(typed.futuresPriceText).toBe('90000')

    const failing = cardModel()
    await failing.autoFillFuturesPrice(new FakeOptionAdapter({ shouldThrow: true }))
    expect(failing.futuresPriceText).toBe('')
  })

  it('a fetched quote is not drafted but a typed price is', async () => {
    const model = cardModel()
    await model.autoFillFuturesPrice(new FakeOptionAdapter({ prices: { SiU6: d('78104') } }))
    expect(model.futuresPriceText).toBe('78104')
    expect(model.draft.futuresPriceText).toBe('')
    expect(OptionCalcDraft.isEmpty(model.draft)).toBe(true)
    model.futuresPriceText = '78200'
    expect(model.draft.futuresPriceText).toBe('78200')
  })

  it('only a typed price travels to the card', async () => {
    const model = chain(sampleOption())
    await model.autoFillFuturesPrice(new FakeOptionAdapter({ prices: { SiU6: d('78104') } }))
    expect(model.typedFuturesPriceText).toBe('')
    model.futuresPriceText = '78200'
    expect(model.typedFuturesPriceText).toBe('78200')
  })

  it('drafts round trip', () => {
    const model = cardModel()
    model.direction = 'SHORT'
    model.futuresPriceText = '90000'
    model.premiumText = '800'
    model.stopPremiumText = '1200'
    model.whatIfFuturesText = '92000'
    expect(OptionCalcDraft.isEmpty(model.draft)).toBe(false)

    const restored = cardModel()
    restored.apply(model.draft)
    expect(restored.direction).toBe('SHORT')
    expect(restored.futuresPriceText).toBe('90000')
    expect(restored.stopPremiumText).toBe('1200')
    expect(restored.whatIfFuturesText).toBe('92000')

    const prefilled = cardModel()
    prefilled.futuresPriceText = '91500'
    prefilled.apply(model.draft, true)
    expect(prefilled.futuresPriceText).toBe('91500')
    expect(prefilled.premiumText).toBe('800')

    expect(OptionCalcDraft.isEmpty(cardModel().draft)).toBe(true)
  })

  it('a draft survives JSON, and a corrupt one is no draft', () => {
    const model = cardModel()
    model.riskChoice = RiskChoice.Custom
    model.premiumText = '800'
    const back = OptionCalcDraft.decode(JSON.stringify(model.draft))
    expect(back).toEqual(model.draft)
    expect(back?.riskPreset).toBeNull()
    expect(OptionCalcDraft.decode('{"premiumText":"5"}')?.riskPreset).toBe('1')
    expect(OptionCalcDraft.decode('not json')).toBeNull()
  })
})

describe('OptionsStore', () => {
  const holder = useStoreTest()
  const store = () => new OptionStrategyStore(holder.database)

  const strategyChain: OptionSummary[] = [
    ...['88000', '89000', '90000', '91000', '92000'].flatMap((strike) =>
      (['CALL', 'PUT'] as const).map((type) => sampleOption({ symbol: `SI${strike}${type[0]}`, type, strike })),
    ),
    sampleOption({ symbol: 'FARC', expiration: FAR }),
    sampleOption({ symbol: 'OLDC', expiration: PAST }),
  ]

  const call = (strike: string, type: OptionType = 'CALL') =>
    strategyChain.find((it) => it.strike.eq(d(strike)) && it.type === type && it.expiration?.equals(NEAR))!

  const editor = async (chain: OptionSummary[] = strategyChain) =>
    new OptionStrategyEditorViewModel({
      entity: await store().create({ exchangeIDRaw: 'moex', underlyingFamily: 'Si', name: 'Тест' }),
      store: store(),
      chain,
      now: () => NOW,
    })

  const price = (model: OptionStrategyEditorViewModel, index: number, premium: string) =>
    model.updateLeg({ ...model.legs[index], premiumText: premium })

  it('adding a leg locks the series', async () => {
    const model = await editor()
    expect(model.candidateSeries.map(ms)).toEqual([NEAR, FAR].map(ms))
    await model.addLeg(call('90000'), true)
    expect(ms(model.expiration)).toBe(ms(NEAR))
    expect(model.candidateSeries.map(ms)).toEqual([ms(NEAR)])
    expectDec(model.pointValue, '1')
    expect(model.daysToExpiry).toBe(30)

    await model.removeLeg(model.legs[0])
    expect(model.expiration).toBeNull()
    expect(model.candidateSeries.map(ms)).toEqual([NEAR, FAR].map(ms))
  })

  it('a bull spread has an exact payoff', async () => {
    const model = await editor()
    await model.addLeg(call('90000'), true)
    await model.addLeg(call('91000'), false)
    expect(model.unpricedLegCount).toBe(2)
    expect(model.analysis).toBeNull()

    await price(model, 0, '800')
    await price(model, 1, '400')
    expect(model.unpricedLegCount).toBe(0)
    const analysis = model.analysis!
    expect(analysis.breakevens).toHaveLength(1)
    expectDec(analysis.breakevens[0], '90400')
    expect(analysis.maxProfit.kind).toBe('amount')
    expectDec(analysis.maxProfit.kind === 'amount' ? analysis.maxProfit.value : null, '600')
    expectDec(analysis.maxLoss.kind === 'amount' ? analysis.maxLoss.value : null, '-400')
    expect(analysis.profile.length).toBeGreaterThan(0)
  })

  it('a naked short call has unlimited loss', async () => {
    const model = await editor()
    await model.addLeg(call('90000'), false)
    await price(model, 0, '500')
    const analysis = model.analysis!
    expect(analysis.maxLoss.kind).toBe('unlimited')
    expectDec(analysis.maxProfit.kind === 'amount' ? analysis.maxProfit.value : null, '500')
  })

  it('the chart reaches the true extreme at a strike', async () => {
    const model = await editor()
    await model.setFuturesPrice('90123')
    await model.addLeg(call('90000'), true)
    await model.addLeg(call('90000', 'PUT'), true)
    await price(model, 0, '900')
    await price(model, 1, '800')
    const analysis = model.analysis!
    expectDec(analysis.maxLoss.kind === 'amount' ? analysis.maxLoss.value : null, '-1700')
    const lowest = analysis.profile.reduce((min, it) => (it.profit.lt(min) ? it.profit : min), analysis.profile[0].profit)
    expectDec(lowest, '-1700')
    const prices = analysis.profile.map((it) => it.underlying)
    expect(prices.map(String)).toEqual([...prices].sort((a, b) => a.comparedTo(b)).map(String))
  })

  it('the straddle template needs a price', async () => {
    const model = await editor()
    expect(await model.applyTemplate('STRADDLE')).toBe(false)
    await model.setFuturesPrice('90 200')
    expect(await model.applyTemplate('STRADDLE')).toBe(true)
    expect(model.legs).toHaveLength(2)
    expect(model.legs.every((it) => it.strikeText === '90000' && it.isLong)).toBe(true)
    expect(new Set(model.legs.map((it) => it.kind))).toEqual(new Set(['call', 'put']))
    expect(ms(model.expiration)).toBe(ms(NEAR))
  })

  it('the iron condor clamps to the grid', async () => {
    const model = await editor()
    await model.setFuturesPrice('88 100')
    expect(await model.applyTemplate('IRON_CONDOR')).toBe(true)
    expect(model.legs).toHaveLength(4)
    expect(model.legs[0].strikeText).toBe('88000')
    expect(model.legs[1].strikeText).toBe('88000')
  })

  it('the covered call enters at the typed price', async () => {
    const model = await editor()
    await model.setFuturesPrice('90000')
    expect(await model.applyTemplate('COVERED_CALL')).toBe(true)
    expect(model.legs[0].kind).toBe('underlying')
    expect(model.legs[0].premiumText).toBe('90000')
    expect(model.legs[1].strikeText).toBe('91000')
    expect(model.legs[1].isLong).toBe(false)
  })

  it('strategy what-if needs a vol before expiry', async () => {
    const model = await editor()
    await model.addLeg(call('90000'), true)
    await model.addLeg(call('91000'), false)
    await price(model, 0, '800')
    await price(model, 1, '400')
    await model.setWhatIfFutures('92000')
    await model.setWhatIfDays('30')
    const output = value(model.whatIf)
    expect(output.remainingDays).toBe(0)
    expectDec(output.profitPoints, '600')
    expectDec(output.profitMoney, '600')

    await model.setWhatIfDays('10')
    expectInvalid(model.whatIf)
    await model.setWhatIfVol('25')
    value(model.whatIf)
  })

  it('an underlying-only strategy has no time axis', async () => {
    const model = await editor()
    await model.setFuturesPrice('90000')
    await model.addUnderlyingLeg(true)
    await model.setWhatIfFutures('91000')
    expectDec(value(model.whatIf).profitPoints, '1000')
  })

  it('a fetched quote is not saved with the strategy', async () => {
    const model = await editor()
    await model.addLeg(call('90000'), true)
    await model.autoFillFuturesPrice(new FakeOptionAdapter({ prices: { SiU6: d('78104') } }))
    expect(model.futuresPriceText).toBe('78104')
    await price(model, 0, '800') // Any save.
    expect(decodedPayload((await store().all('moex'))[0]).futuresPriceText).toBe('')

    await model.setFuturesPrice('78200')
    expect(decodedPayload((await store().all('moex'))[0]).futuresPriceText).toBe('78200')
  })

  it('edits persist and restore', async () => {
    const model = await editor()
    await model.setFuturesPrice('90100')
    await model.addLeg(call('90000'), true)
    await model.updateLeg({ ...model.legs[0], premiumText: '800', quantity: 3 })
    await model.rename('Спред')

    const stored = await store().all('moex')
    expect(stored).toHaveLength(1)
    expect(stored[0].name).toBe('Спред')
    const restored = new OptionStrategyEditorViewModel({ entity: stored[0], store: store(), chain: strategyChain, now: () => NOW })
    expect(restored.name).toBe('Спред')
    expect(restored.legs).toEqual(model.legs)
    expect(ms(restored.expiration)).toBe(ms(NEAR))
    expect(restored.futuresPriceText).toBe('90100')
    expect(restored.legs[0].quantity).toBe(3)
  })

  it('a blank rename is ignored', async () => {
    const model = await editor()
    await model.rename('   ')
    expect(model.name).toBe('Тест')
  })

  it('the list creates with a fallback name and deletes', async () => {
    const model = new OptionStrategyListViewModel(store(), ExchangeID.MOEX)
    await model.reload()
    expect(model.strategies).toHaveLength(0)
    expect((await model.create('  ', 'Si', 'Доллар')).name).toBe('Доллар')
    const named = await model.create('Кондор', 'Si', 'Доллар')
    expect(named.name).toBe('Кондор')
    expect(model.strategies).toHaveLength(2)
    expect(model.legCount(named)).toBe(0)
    await model.delete(named)
    expect(model.strategies.map((it) => it.name)).toEqual(['Доллар'])
  })

  it('deleting keeps the list on its exchange', async () => {
    await store().create({ exchangeIDRaw: 'moex', underlyingFamily: 'Si', name: 'Московская' })
    const model = new OptionStrategyListViewModel(store(), ExchangeID.CME)
    await model.reload()
    const first = await model.create('A', '_SPX', 'SPX')
    await model.create('B', '_SPX', 'SPX')
    await model.delete(first)
    expect(model.strategies.map((it) => it.name)).toEqual(['B'])
  })

  it('card drafts are saved after load only and a chain price wins', async () => {
    const drafts = new CalcDraftStore(holder.database)
    const first = cardModel(sampleOption(), drafts)
    first.premiumText = '800'
    await first.persistDraft()
    expect(await drafts.draft('moex', 'SI90000', CalcKind.OPTION)).toBeNull() // Before load: nothing.

    await first.load()
    first.premiumText = '800'
    first.futuresPriceText = '90000'
    await first.persistDraft()

    const second = cardModel(sampleOption(), drafts)
    await second.load('91500')
    expect(second.premiumText).toBe('800')
    expect(second.futuresPriceText).toBe('91500')

    second.apply(OptionCalcDraft.make())
    await second.persistDraft()
    expect(await drafts.draft('moex', 'SI90000', CalcKind.OPTION)).toBeNull() // Empty deletes.
  })
})
