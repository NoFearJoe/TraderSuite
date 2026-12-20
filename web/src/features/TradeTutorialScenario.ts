import { type Decimal, d } from '../core/decimal'
import { ExchangeID } from '../exchange/ExchangeTypes'
import { TradeStatus } from '../persistence/Entities'
import type { AppEnvironment } from './AppEnvironment'
import { LotCalcInputs } from './Calculators'
import { LotTutorialScenario, type LotTutorialScenario as LotScenario } from './LotCalcTutorialScenario'
import { TradeJournal, type TradePlan } from './TradeJournal'
import type { InstrumentDetail } from './ViewModels'

/*
 * The practice trades of the planning and journal tutorials, on the lot tutorial's contract and deposit
 * (RU = MOEX Si, others = CME MES), sized by the same calculator the user has: a buy in progress with
 * two take-profits, and a second buy the user adds lower down. The journal also gets a completed trade
 * (with a result, so the stats show) and a planned one to move into progress.
 */

export interface TradeTutorialScenario {
  readonly base: LotScenario
  /** The trade in progress: the lot tutorial's entry and stop, take-profits at 1 and 2 stop distances. */
  readonly openEntry: string
  readonly openStop: string
  readonly openTakeProfits: readonly string[]
  /** The trade the user adds: half a stop distance lower, with the same stop distance. */
  readonly addEntry: string
  readonly addStop: string
  /** The journal's planned trade: above the market, a breakout. */
  readonly plannedEntry: string
  readonly plannedStop: string
  /** Where the user completes the trade in progress (the first take-profit). */
  readonly exit: string
}

const text = (value: Decimal) => value.toString()

export const TradeTutorialScenario = {
  forLanguage(language: string): TradeTutorialScenario {
    const base = LotTutorialScenario.forLanguage(language)
    const entry = d(base.entry)
    const distance = entry.minus(base.stop)
    const addEntry = entry.minus(distance.div(2))
    return {
      base,
      openEntry: base.entry,
      openStop: base.stop,
      openTakeProfits: [text(entry.plus(distance)), text(entry.plus(distance.times(2)))],
      addEntry: text(addEntry),
      addStop: text(addEntry.minus(distance)),
      plannedEntry: text(entry.plus(distance.times(3))),
      plannedStop: text(entry.plus(distance.times(2))),
      exit: text(entry.plus(distance)),
    }
  },

  /** The plan the calculator makes for a buy at [entry] with [stop] and [takeProfits] (1 % risk). */
  plan(scenario: TradeTutorialScenario, detail: InstrumentDetail, entry: string, stop: string, takeProfits: readonly string[] = []): TradePlan {
    const spec = { ...scenario.base.spec, symbol: detail.symbol }
    const inputs = new LotCalcInputs()
    inputs.entryText = entry
    inputs.stopText = stop
    for (const price of takeProfits) inputs.commitTakeProfit(null, price, '')
    const outcome = inputs.outcome(scenario.base.deposit, spec)
    if (outcome.kind !== 'value') throw new Error(`practice trade does not size: ${outcome.kind}`)
    return {
      exchange: detail.exchange,
      family: detail.family,
      symbol: detail.symbol,
      direction: 'LONG',
      entry: d(entry),
      stop: d(stop),
      lots: outcome.value.lots,
      riskPercent: d('0.01'),
      plannedRisk: outcome.value.lossAtStop,
      spec,
      takeProfits: takeProfits.map((price) => ({ price: d(price), lots: null })),
    }
  },

  /** The practice environment: the contract in the favorites, the deposit typed, the trades saved. */
  async makeEnvironment(scenario: TradeTutorialScenario, detail: InstrumentDetail, forJournal: boolean): Promise<AppEnvironment> {
    const env = await LotTutorialScenario.makeEnvironment(scenario.base, detail, true)
    env.selectedExchange = detail.exchange
    await env.watchlist.add({
      exchangeIDRaw: ExchangeID.info(detail.exchange).rawValue,
      family: detail.family,
      activeSymbol: detail.symbol,
      displayName: detail.symbol,
      activeExpiration: detail.expiration,
      iconUrl: null,
    })
    const plan = (entry: string, stop: string, takeProfits: readonly string[] = []) =>
      TradeTutorialScenario.plan(scenario, detail, entry, stop, takeProfits)
    await TradeJournal.save(env.trades, plan(scenario.openEntry, scenario.openStop, scenario.openTakeProfits), TradeStatus.OPEN)
    if (forJournal) {
      await TradeJournal.save(env.trades, plan(scenario.plannedEntry, scenario.plannedStop))
      const done = await TradeJournal.save(env.trades, plan(scenario.addEntry, scenario.addStop), TradeStatus.OPEN)
      await TradeJournal.changeStatus(env.trades, done, TradeStatus.CLOSED, d(scenario.openEntry))
    }
    return env
  },
}
