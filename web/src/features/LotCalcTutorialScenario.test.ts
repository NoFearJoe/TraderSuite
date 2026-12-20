import { Temporal } from 'temporal-polyfill'
import { d } from '../core/decimal'
import { CommissionModel } from '../core/CommissionModel'
import { PositionSizing } from '../core/PositionSizing'
import { LotTutorialScenario } from './LotCalcTutorialScenario'

describe('LotTutorialScenario', () => {
  for (const language of ['ru', 'en']) {
    it(`gives a sensible practice trade in ${language}`, () => {
      const scenario = LotTutorialScenario.forLanguage(language)
      const result = PositionSizing.calculate({
        deposit: scenario.deposit,
        riskPercent: d('0.01'),
        direction: 'LONG',
        entry: d(scenario.entry),
        stop: d(scenario.stop),
        spec: scenario.spec,
        commission: CommissionModel.fromSpec(scenario.spec, d(0)),
      })
      // Several lots, limited by risk (not margin), and the loss stays within 1 % of the deposit.
      expect(result.recommendedLots).toBeGreaterThan(1)
      expect(result.limitedByMargin).toBe(false)
      expect(result.totalRisk.lte(scenario.deposit.times('0.01'))).toBe(true)
    })
  }

  it('names a contract two months out', () => {
    const detail = LotTutorialScenario.detail(LotTutorialScenario.forLanguage('ru'), Temporal.Instant.from('2026-11-07T10:00:00Z'))
    expect(detail.symbol).toBe('SiF7')
  })

  it('builds a sandboxed environment, the practice deposit typed only when asked', async () => {
    const scenario = LotTutorialScenario.forLanguage('en')
    const detail = LotTutorialScenario.detail(scenario)
    expect((await LotTutorialScenario.makeEnvironment(scenario, detail, false)).depositText('CME', 'futures')).toBe('')
    const env = await LotTutorialScenario.makeEnvironment(scenario, detail, true)
    expect(env.depositText('CME', 'futures')).toBe('20000')
    expect((await env.specProvider.spec(detail.symbol, 'CME')).stepPrice.eq('1.25')).toBe(true)
    await env.database.delete()
  })
})
