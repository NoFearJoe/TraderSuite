import { Temporal } from 'temporal-polyfill'
import { Black76 } from '../core/options/Black76'
import type { OptionType } from '../core/options/OptionInstrument'
import { OptionPayoff, type PayoffBound } from '../core/options/OptionPayoff'
import { d, type Decimal } from '../core/decimal'
import type { OptionChainProviding, OptionSummary, OptionUnderlying } from '../exchange/Capabilities'
import { ExchangeID, type ExchangeAdapter } from '../exchange/ExchangeTypes'
import type { OptionStrategyEntity } from '../persistence/Entities'
import { InMemoryKeyValueStore } from '../persistence/KeyValueStore'
import { TraderSuiteDatabase } from '../persistence/TraderSuiteDatabase'
import { AppEnvironment } from './AppEnvironment'
import {
  OptionCardViewModel, type OptionModelOutput, type OptionSizingOutput, type OptionWhatIfOutput, StrategyLeg,
} from './Options'

/**
 * The practice market of the options tutorials. Russian readers get MOEX options on the USD/RUB future
 * (margined: the chain shows the buyer's margin), the rest Cboe options on the SPDR S&P 500 ETF
 * (premium-style: the chain shows a delayed premium). The chain is small and fixed: Black-76 premiums
 * at one volatility, two series 30 and 58 days out (counted in the exchange's zone, so the day count
 * and every model figure in the copy are the same whatever the date), and a quote for the underlying.
 * Offline and stable: nothing here touches the network or the user's data.
 */
export interface OptionTutorialScenario {
  readonly exchange: ExchangeID
  /** The chain key (MOEX ASSETCODE, Cboe symbol). */
  readonly family: string
  readonly underlyingName: string
  readonly underlyingPrice: Decimal
  readonly strikes: readonly Decimal[]
  /** The volatility the chain's premiums are priced at, as a fraction. */
  readonly volatility: string
  readonly seriesDays: readonly number[]
  readonly currency: string
  /** The practice options deposit. */
  readonly deposit: Decimal
  /** The card tutorial's option: a call above the price, its premium as typed, and the what-if. */
  readonly card: { readonly strike: Decimal; readonly premium: string; readonly whatIfPrice: string; readonly whatIfDays: string }
  /** The strategy tutorial's bull call spread: buy the lower strike, sell the higher one. */
  readonly spread: {
    readonly buyStrike: Decimal
    readonly buyPremium: string
    readonly sellStrike: Decimal
    readonly sellPremium: string
    readonly whatIfPrice: string
    readonly whatIfVol: string
  }
}

const range = (from: number, to: number, step: number) =>
  Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => d(from + i * step))

const MONTH_CODES = 'FGHJKMNQUVXZ'
const MOEX_CALL_MONTHS = 'ABCDEFGHIJKL'
const MOEX_PUT_MONTHS = 'MNOPQRSTUVWX'
const two = (n: number) => String(n).padStart(2, '0')

/** Built once per (scenario, day): a stage's screens read the same chain. */
let chainCache: { key: string; chain: OptionSummary[] } | null = null

export const OptionTutorialScenario = {
  forLanguage(language: string): OptionTutorialScenario {
    return language === 'ru'
      ? {
          exchange: ExchangeID.MOEX,
          family: 'Si',
          underlyingName: 'Si',
          underlyingPrice: d(83000),
          strikes: range(78000, 88000, 1000),
          volatility: '0.15',
          seriesDays: [30, 58],
          currency: 'RUB',
          deposit: d(500000),
          card: { strike: d(85000), premium: '650', whatIfPrice: '86000', whatIfDays: '10' },
          spread: { buyStrike: d(83000), buyPremium: '1420', sellStrike: d(85000), sellPremium: '650', whatIfPrice: '84000', whatIfVol: '15' },
        }
      : {
          exchange: ExchangeID.CME,
          family: 'SPY',
          underlyingName: 'SPDR S&P 500 ETF',
          underlyingPrice: d(730),
          strikes: range(700, 760, 5),
          volatility: '0.16',
          seriesDays: [30, 58],
          currency: 'USD',
          deposit: d(100000),
          card: { strike: d(760), premium: '3.57', whatIfPrice: '770', whatIfDays: '10' },
          spread: { buyStrike: d(730), buyPremium: '13.36', sellStrike: d(740), sellPremium: '9.04', whatIfPrice: '735', whatIfVol: '16' },
        }
  },

  /** The series' expirations: N days after today in the exchange's zone (a MOEX midnight, the New York close). */
  expirations(scenario: OptionTutorialScenario, now: Temporal.Instant = Temporal.Now.instant()): Temporal.Instant[] {
    const zone = ExchangeID.info(scenario.exchange).zone
    const today = now.toZonedDateTimeISO(zone).toPlainDate()
    return scenario.seriesDays.map((days) => {
      const date = today.add({ days })
      return scenario.exchange === ExchangeID.MOEX
        ? date.toZonedDateTime({ timeZone: zone }).toInstant()
        : date.toZonedDateTime({ timeZone: 'America/New_York', plainTime: Temporal.PlainTime.from('16:00') }).toInstant()
    })
  },

  /** The whole chain: every strike × call/put × series. */
  chain(scenario: OptionTutorialScenario, now: Temporal.Instant = Temporal.Now.instant()): OptionSummary[] {
    const expirations = OptionTutorialScenario.expirations(scenario, now)
    const key = `${scenario.exchange}/${expirations[0].epochMilliseconds}`
    if (chainCache?.key === key) return chainCache.chain
    const isMoex = scenario.exchange === ExchangeID.MOEX
    const chain = expirations.flatMap((expiration, series) => {
      const years = d(scenario.seriesDays[series]).div(365)
      const date = expiration.toZonedDateTimeISO(isMoex ? 'Europe/Moscow' : 'America/New_York').toPlainDate()
      // MOEX options sit on the quarterly future at or after their expiration.
      const quarter = Math.ceil(date.month / 3) * 3
      const futures = `${scenario.family}${MONTH_CODES[quarter - 1]}${date.year % 10}`
      return scenario.strikes.flatMap((strike) => (['CALL', 'PUT'] as OptionType[]).map((type): OptionSummary => {
        const args = { type, futures: scenario.underlyingPrice, strike, timeToExpiryYears: years, volatility: d(scenario.volatility) }
        const premium = Black76.price(args)
        if (isMoex) {
          const delta = Black76.greeks(args).delta.abs()
          const letters = type === 'CALL' ? MOEX_CALL_MONTHS : MOEX_PUT_MONTHS
          const premiumRub = premium.toDecimalPlaces(0)
          return {
            symbol: `${scenario.family}${strike.toFixed()}B${letters[date.month - 1]}${date.year % 10}${'AB'[series]}`,
            displayName: `${scenario.family}-${quarter}.${two(date.year % 100)}M${two(date.day)}${two(date.month)}${two(date.year % 100)}${type === 'CALL' ? 'C' : 'P'}A${strike.toFixed()}`,
            type, strike,
            underlyingSymbol: futures,
            underlyingFamily: scenario.family,
            expiration,
            minStep: d(1), stepPrice: d(1),
            marginBuy: premiumRub,
            marginSell: premiumRub.plus(d(13000).times(delta.times('0.6').plus('0.4'))).toDecimalPlaces(0),
            exchangeFeePerSide: d(2), exerciseFee: d(2),
          }
        }
        const occDate = `${two(date.year % 100)}${two(date.month)}${two(date.day)}`
        return {
          symbol: `${scenario.family}${occDate}${type === 'CALL' ? 'C' : 'P'}${strike.times(1000).toFixed().padStart(8, '0')}`,
          displayName: `${scenario.family} ${strike.toFixed()} ${type === 'CALL' ? 'C' : 'P'} · ${date.toString()}`,
          type, strike,
          underlyingSymbol: scenario.family,
          underlyingFamily: scenario.family,
          expiration,
          minStep: d('0.01'), stepPrice: d(1),
          marginBuy: null, marginSell: null,
          exchangeFeePerSide: d(0), exerciseFee: d(0),
          referencePremium: premium.toDecimalPlaces(2),
        }
      }))
    })
    chainCache = { key, chain }
    return chain
  },

  /** The option of the nearest series at [strike]. */
  option(scenario: OptionTutorialScenario, strike: Decimal, type: OptionType = 'CALL', now?: Temporal.Instant): OptionSummary {
    const chain = OptionTutorialScenario.chain(scenario, now)
    const first = chain[0].expiration
    return chain.find((it) => it.type === type && it.strike.eq(strike) && it.expiration?.equals(first!) === true)!
  },

  /** An offline adapter serving the chain and the underlying's quote. */
  adapter(scenario: OptionTutorialScenario): ExchangeAdapter & OptionChainProviding {
    const underlying: OptionUnderlying = {
      family: scenario.family, displayName: scenario.underlyingName, expirationCount: scenario.seriesDays.length,
    }
    return {
      exchangeID: scenario.exchange,
      fetchInstruments: async () => [],
      fetchSpec: async () => { throw new Error('no futures in the options tutorial') },
      resolveFrontContract: async () => { throw new Error('no futures in the options tutorial') },
      fetchOptionUnderlyings: async () => [underlying],
      fetchOptionChain: async (family) => (family === scenario.family ? OptionTutorialScenario.chain(scenario) : []),
      fetchUnderlyingPrice: async () => scenario.underlyingPrice,
    }
  },

  /**
   * A throwaway environment around the real options screens: its own IndexedDB (deleted on close), its own
   * preferences, the offline adapter, the practice options deposit typed on the card and, for the
   * strategy tutorial, an empty strategy on the underlying.
   */
  async makeEnvironment(scenario: OptionTutorialScenario, strategyName?: string): Promise<{
    env: AppEnvironment
    strategy: OptionStrategyEntity | null
  }> {
    const env = new AppEnvironment({
      database: new TraderSuiteDatabase(`tradersuite-tutorial-${crypto.randomUUID()}`),
      registry: AppEnvironment.makeDefaultRegistry([OptionTutorialScenario.adapter(scenario)]),
      preferences: new InMemoryKeyValueStore(),
    })
    const raw = ExchangeID.info(scenario.exchange).rawValue
    env.setDepositText(scenario.exchange, 'options', scenario.deposit.toFixed())
    const strategy = strategyName
      ? await env.optionStrategies.create({ exchangeIDRaw: raw, underlyingFamily: scenario.family, name: strategyName })
      : null
    return { env, strategy }
  },

  /** What the card shows for the scenario's option once the price, premium and what-if are typed (a buy, 1 %). */
  cardFigures(scenario: OptionTutorialScenario, now: Temporal.Instant = Temporal.Now.instant()): {
    option: OptionSummary
    model: OptionModelOutput
    whatIf: OptionWhatIfOutput
    sizing: OptionSizingOutput
    premiumMoney: Decimal
  } {
    const option = OptionTutorialScenario.option(scenario, scenario.card.strike, 'CALL', now)
    const card = new OptionCardViewModel({ option, exchange: scenario.exchange, now: () => now })
    card.edit({
      futuresPriceText: scenario.underlyingPrice.toFixed(),
      premiumText: scenario.card.premium,
      whatIfFuturesText: scenario.card.whatIfPrice,
      whatIfDaysText: scenario.card.whatIfDays,
    })
    const model = card.analysis
    const whatIf = card.whatIf
    const sizing = card.sizing(scenario.deposit)
    if (model.kind !== 'value' || whatIf.kind !== 'value' || sizing.kind !== 'value') throw new Error('the practice card has no result')
    return { option, model: model.value, whatIf: whatIf.value, sizing: sizing.value, premiumMoney: model.value.premiumMoney }
  },

  /** The spread's expiration payoff in points, as the editor computes it from its legs. */
  spreadFigures(scenario: OptionTutorialScenario): { breakevens: Decimal[]; maxProfit: PayoffBound; maxLoss: PayoffBound; debit: Decimal } {
    const { spread } = scenario
    const legs = [
      StrategyLeg.make({ kind: 'call', isLong: true, strikeText: spread.buyStrike.toFixed(), premiumText: spread.buyPremium }),
      StrategyLeg.make({ kind: 'call', isLong: false, strikeText: spread.sellStrike.toFixed(), premiumText: spread.sellPremium }),
    ].map((it) => StrategyLeg.coreLeg(it)!)
    return {
      breakevens: OptionPayoff.breakevens(legs),
      maxProfit: OptionPayoff.maxProfit(legs),
      maxLoss: OptionPayoff.maxLoss(legs),
      debit: d(spread.buyPremium).minus(spread.sellPremium),
    }
  },
}
