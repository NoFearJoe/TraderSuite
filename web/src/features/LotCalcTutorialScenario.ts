import { Temporal } from 'temporal-polyfill'
import type { ContractSpec } from '../core/ContractSpec'
import { d, type Decimal } from '../core/decimal'
import { ExchangeID, type ExchangeAdapter, type InstrumentSummary } from '../exchange/ExchangeTypes'
import { InMemoryKeyValueStore } from '../persistence/KeyValueStore'
import { TraderSuiteDatabase } from '../persistence/TraderSuiteDatabase'
import { AppEnvironment } from './AppEnvironment'
import type { InstrumentDetail } from './ViewModels'

/**
 * The practice trade of the position-sizing tutorial. Russian readers size a MOEX USD/RUB future, the
 * rest a CME Micro E-mini S&P 500; the numbers are round on purpose so the arithmetic in the copy is
 * easy to follow. The specs are fixed (no network): the tutorial must work offline and stay stable.
 */
export interface LotTutorialScenario {
  readonly exchange: ExchangeID
  readonly family: string
  readonly spec: ContractSpec
  readonly deposit: Decimal
  readonly currency: string
  readonly entry: string
  readonly stop: string
}

const MONTH_CODES = 'FGHJKMNQUVXZ'

export const LotTutorialScenario = {
  forLanguage(language: string): LotTutorialScenario {
    return language === 'ru'
      ? {
          exchange: ExchangeID.MOEX,
          family: 'Si',
          spec: { symbol: '', minStep: d(1), stepPrice: d(1), initialMargin: d(13000), exchangeFeePerSide: d(2) },
          deposit: d(500000),
          currency: 'RUB',
          entry: '92000',
          stop: '91600',
        }
      : {
          exchange: ExchangeID.CME,
          family: 'MES',
          spec: { symbol: '', minStep: d('0.25'), stepPrice: d('1.25'), initialMargin: d(2400), exchangeFeePerSide: d('0.35') },
          deposit: d(20000),
          currency: 'USD',
          entry: '6000',
          stop: '5990',
        }
  },

  /** A contract two months out, so it never reads as expiring: "SiH7"-style code, today relative. */
  detail(scenario: LotTutorialScenario, now: Temporal.Instant = Temporal.Now.instant()): InstrumentDetail {
    const zone = ExchangeID.info(scenario.exchange).zone
    const date = now.toZonedDateTimeISO(zone).toPlainDate().add({ months: 2 }).with({ day: 15 })
    return {
      exchange: scenario.exchange,
      family: scenario.family,
      symbol: `${scenario.family}${MONTH_CODES[date.month - 1]}${date.year % 10}`,
      expiration: date.toZonedDateTime(zone).toInstant(),
      iconUrl: null,
    }
  },

  /**
   * A throwaway environment around the real calculator: its own IndexedDB (deleted on close), its own
   * preferences, and an offline adapter serving the scenario's contract. The user's data is untouched.
   * [depositTyped] puts the practice deposit in the field (the averaging tutorial); the lot tutorial
   * has the user type it.
   */
  async makeEnvironment(scenario: LotTutorialScenario, detail: InstrumentDetail, depositTyped: boolean): Promise<AppEnvironment> {
    const spec = { ...scenario.spec, symbol: detail.symbol }
    const summary: InstrumentSummary = {
      symbol: detail.symbol, family: detail.family, displayName: detail.symbol, isPerpetual: false,
      expiration: detail.expiration, iconUrl: null,
    }
    const adapter: ExchangeAdapter = {
      exchangeID: scenario.exchange,
      fetchInstruments: async () => [summary],
      fetchSpec: async () => spec,
      resolveFrontContract: async () => spec,
    }
    const env = new AppEnvironment({
      database: new TraderSuiteDatabase(`tradersuite-tutorial-${crypto.randomUUID()}`),
      registry: AppEnvironment.makeDefaultRegistry([adapter]),
      preferences: new InMemoryKeyValueStore(),
    })
    if (depositTyped) env.setDepositText(scenario.exchange, 'futures', scenario.deposit.toFixed())
    return env
  },
}
