import { Temporal } from 'temporal-polyfill'
import { ExchangeID } from '../exchange/ExchangeTypes'
import { OptionChainViewModel, OptionStrategyEditorViewModel, daysBetween } from './Options'
import { OptionTutorialScenario } from './OptionTutorialScenario'

const NOW = Temporal.Instant.from('2026-11-07T10:00:00Z')

describe('OptionTutorialScenario', () => {
  for (const language of ['ru', 'en']) {
    const scenario = OptionTutorialScenario.forLanguage(language)

    it(`lists two series 30 and 58 days out with calls and puts on every strike (${language})`, () => {
      const chain = OptionTutorialScenario.chain(scenario, NOW)
      expect(chain).toHaveLength(scenario.strikes.length * 2 * 2)
      expect(new Set(chain.map((it) => it.symbol)).size).toBe(chain.length)
      const zone = ExchangeID.info(scenario.exchange).zone
      expect(OptionTutorialScenario.expirations(scenario, NOW).map((it) => daysBetween(NOW, it, zone))).toEqual([30, 58])
      // Late in the evening the day count holds too.
      const late = Temporal.Instant.from('2026-11-07T20:59:00Z')
      expect(OptionTutorialScenario.expirations(scenario, late).map((it) => daysBetween(late, it, zone))).toEqual([30, 58])
    })

    it(`centres the chain on the underlying's price (${language})`, async () => {
      const chain = OptionTutorialScenario.chain(scenario, NOW)
      const model = new OptionChainViewModel({ family: scenario.family, exchange: scenario.exchange, chain, now: NOW })
      await model.autoFillFuturesPrice(OptionTutorialScenario.adapter(scenario))
      expect(model.rows).toHaveLength(scenario.strikes.length)
      expect(model.atmStrike?.eq(scenario.underlyingPrice)).toBe(true)
      // The cell is the buyer's margin on MOEX, the delayed premium on Cboe.
      const atm = model.rows.find((it) => it.strike.eq(scenario.underlyingPrice))!
      if (scenario.exchange === ExchangeID.MOEX) {
        expect(atm.call?.marginBuy?.eq(1424)).toBe(true)
        expect(atm.call?.referencePremium).toBeUndefined()
      } else {
        expect(atm.call?.marginBuy).toBeNull()
        expect(atm.call?.referencePremium?.eq('13.36')).toBe(true)
      }
    })
  }

  it('gives the card figures the copy quotes (RU)', () => {
    const scenario = OptionTutorialScenario.forLanguage('ru')
    const figures = OptionTutorialScenario.cardFigures(scenario, NOW)
    expect(figures.premiumMoney.eq(650)).toBe(true)
    // Priced at 15 %: a premium a little under the model's 656 solves to a little under 15 %.
    expect(figures.model.impliedVol.toNumber()).toBeGreaterThan(0.145)
    expect(figures.model.impliedVol.toNumber()).toBeLessThan(0.15)
    expect(figures.model.greeks.delta.toNumber()).toBeCloseTo(0.3, 1)
    expect(figures.model.greeks.thetaPerDay.toNumber()).toBeLessThan(0)
    expect(figures.model.breakeven.eq(85650)).toBe(true)
    expect(figures.whatIf.remainingDays).toBe(20)
    expect(figures.whatIf.profitMoney.toNumber()).toBeGreaterThan(0)
    // 1 % of 500 000 = 5 000; 650 + 2 × 2 fees = 654 per contract -> 7 contracts, held on the buyer's margin.
    expect(figures.sizing.result.recommendedLots).toBe(7)
    expect(figures.sizing.result.totalRisk.eq(4578)).toBe(true)
    expect(figures.sizing.totalMargin.eq(7 * 656)).toBe(true)
  })

  it('gives the card figures the copy quotes (others)', () => {
    const scenario = OptionTutorialScenario.forLanguage('en')
    const figures = OptionTutorialScenario.cardFigures(scenario, NOW)
    expect(figures.option.referencePremium?.eq('3.57')).toBe(true)
    expect(figures.premiumMoney.eq(357)).toBe(true)
    expect(figures.model.impliedVol.toNumber()).toBeCloseTo(0.16, 2)
    expect(figures.model.breakeven.eq('763.57')).toBe(true)
    expect(figures.whatIf.profitMoney.toNumber()).toBeGreaterThan(0)
    // 1 % of 100 000 = 1 000; 357 a contract, paid upfront -> 2 contracts.
    expect(figures.sizing.result.recommendedLots).toBe(2)
    expect(figures.sizing.result.totalRisk.eq(714)).toBe(true)
    expect(figures.sizing.totalMargin.eq(714)).toBe(true)
  })

  it('gives the spread payoff the copy quotes, as the editor computes it', async () => {
    for (const [language, breakeven, profit, loss] of [['ru', '83770', '1230', '-770'], ['en', '734.32', '5.68', '-4.32']]) {
      const scenario = OptionTutorialScenario.forLanguage(language)
      const figures = OptionTutorialScenario.spreadFigures(scenario)
      expect(figures.breakevens.map((it) => it.toFixed())).toEqual([breakeven])
      expect(figures.maxProfit.kind === 'amount' && figures.maxProfit.value.eq(profit)).toBe(true)
      expect(figures.maxLoss.kind === 'amount' && figures.maxLoss.value.eq(loss)).toBe(true)

      // The real editor, legs picked from the chain and priced as the user types them.
      const { env, strategy } = await OptionTutorialScenario.makeEnvironment(scenario, 'Spread')
      const chain = OptionTutorialScenario.chain(scenario, NOW)
      const editor = new OptionStrategyEditorViewModel({ entity: strategy!, store: env.optionStrategies, chain, now: () => NOW })
      const first = chain[0].expiration!
      const pick = (strike: typeof scenario.spread.buyStrike) =>
        chain.find((it) => it.type === 'CALL' && it.strike.eq(strike) && it.expiration!.equals(first))!
      await editor.addLeg(pick(scenario.spread.buyStrike), true)
      await editor.addLeg(pick(scenario.spread.sellStrike), false)
      await editor.updateLeg({ ...editor.legs[0], premiumText: scenario.spread.buyPremium })
      await editor.updateLeg({ ...editor.legs[1], premiumText: scenario.spread.sellPremium })
      const analysis = editor.analysis!
      expect(analysis.breakevens.map((it) => it.toFixed())).toEqual([breakeven])
      expect(analysis.maxProfit).toEqual(figures.maxProfit)
      expect(analysis.maxLoss).toEqual(figures.maxLoss)
      await editor.setWhatIfFutures(scenario.spread.whatIfPrice)
      await editor.setWhatIfVol(scenario.spread.whatIfVol)
      expect(editor.whatIf.kind).toBe('value')
      expect(env.depositText(scenario.exchange, 'options')).toBe(scenario.deposit.toFixed())
      await env.database.delete()
    }
  })
})
