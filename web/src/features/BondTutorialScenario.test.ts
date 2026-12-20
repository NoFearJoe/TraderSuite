import { Temporal } from 'temporal-polyfill'
import { d } from '../core/decimal'
import { ExchangeID } from '../exchange/ExchangeTypes'
import { BondPortfolioViewModel } from './BondPortfolios'
import { LadderEditorViewModel, LadderGrid, LadderStrategy } from './BondStrategies'
import { BondTutorialScenario } from './BondTutorialScenario'

/** Days that stress the "counted from today" dates: month ends, a leap day, a year end, late evening. */
const DAYS = [
  '2026-11-07T10:00:00Z',
  '2027-01-31T21:30:00Z',
  '2028-02-29T12:00:00Z',
  '2026-08-31T20:59:00Z',
  '2026-12-31T23:00:00Z',
].map((it) => Temporal.Instant.from(it))

describe('BondTutorialScenario', () => {
  it('uses MOEX ОФЗ in Russian and German federal bonds otherwise', () => {
    expect(BondTutorialScenario.forLanguage('ru').exchange).toBe(ExchangeID.MOEX)
    for (const language of ['en', 'de', 'fr', 'it']) expect(BondTutorialScenario.forLanguage(language).exchange).toBe(ExchangeID.EUREX)
  })

  it('finds exactly the focus bond with the search the copy asks for', () => {
    for (const language of ['ru', 'en']) {
      const scenario = BondTutorialScenario.forLanguage(language)
      const query = scenario.search.toLowerCase()
      const hits = BondTutorialScenario.market(scenario, DAYS[0]).summaries.filter((s) => s.displayName.toLowerCase().includes(query))
      expect(hits.map((s) => s.symbol)).toEqual([scenario.focus])
    }
  })

  // The copy quotes these numbers (Russian: 10 bonds at 850 RUB, coupon 40 RUB twice a year; others:
  // 100 bonds at 98 EUR, coupon 2.50 EUR once a year).
  const expected = {
    ru: { cost: '8500', coupon: '400', left: 7, withinYear: 2, principal: '10000', total: '12800', annual: '9.41' },
    en: { cost: '9800', coupon: '250', left: 4, withinYear: 1, principal: '10000', total: '11000', annual: '2.55' },
  } as const

  for (const language of ['ru', 'en'] as const) {
    for (const now of DAYS) {
      it(`portfolio numbers match the portfolio screen in ${language} on ${now}`, async () => {
        const scenario = BondTutorialScenario.forLanguage(language)
        const example = BondTutorialScenario.portfolioExample(scenario, now)
        const want = expected[language]
        expect(example.cost.eq(want.cost)).toBe(true)
        expect(example.couponPerPayment.eq(want.coupon)).toBe(true)
        expect(example.couponsLeft).toBe(want.left)
        expect(example.couponsWithinYear).toBe(want.withinYear)
        expect(example.principal.eq(want.principal)).toBe(true)
        expect(example.totalIncome.eq(want.total)).toBe(true)
        expect(example.annualYieldPercent.toDecimalPlaces(2).eq(want.annual)).toBe(true)

        // The real portfolio screen's model over the practice environment.
        const { env, portfolioID } = await BondTutorialScenario.makeEnvironment(scenario, 'Practice', now)
        const portfolio = new BondPortfolioViewModel(portfolioID!, env.portfolios, env.bonds, env.ladders, env.bondStrategies, env.registry)
        await portfolio.reload()
        const summary = BondTutorialScenario.focusSummary(scenario, now)
        await portfolio.addPosition(summary, scenario.quantity, d(scenario.price), now)
        await portfolio.loadMissingSchedules(now)
        expect(portfolio.totalCost().eq(example.cost)).toBe(true)
        expect(portfolio.nextPayment(now)?.amount.eq(example.couponPerPayment)).toBe(true)
        expect(portfolio.totalIncome(now).eq(example.totalIncome)).toBe(true)
        expect(portfolio.totalIncomeIsEstimated(now)).toBe(false)
        expect(portfolio.approximateAnnualYieldPercent(now)?.toDecimalPlaces(2).eq(want.annual)).toBe(true)
        // The last payment returns the face value with the last coupon: the calendar splits the two.
        const months = portfolio.monthSections(now)
        const last = months.at(-1)!.payments.at(-1)!
        expect(last.couponAmount.eq(example.couponPerPayment)).toBe(true)
        expect(last.principalAmount.eq(example.principal)).toBe(true)
        expect(months.flatMap((m) => m.payments)).toHaveLength(want.left)
        await env.database.delete()
      })
    }
  }

  for (const language of ['ru', 'en']) {
    it(`gives the bond card a sensible worked example in ${language}`, async () => {
      for (const now of DAYS) {
        const scenario = BondTutorialScenario.forLanguage(language)
        const { env } = await BondTutorialScenario.makeEnvironment(scenario, null, now)
        const output = (await BondTutorialScenario.cardExample(env, scenario, now))!
        const summary = BondTutorialScenario.focusSummary(scenario, now)
        expect(output.accrued.eq(summary.accruedInterest!)).toBe(true)
        expect(output.accrued.gt(0)).toBe(true)
        // Bought below face: the yield to maturity beats the current (coupon) yield.
        expect(output.yieldToMaturity!.gt(output.currentYield!)).toBe(true)
        // Duration: shorter than the 3 years 2 months to maturity, longer than 2.5 years.
        expect(output.macaulayYears!.toNumber()).toBeGreaterThan(2.5)
        expect(output.macaulayYears!.toNumber()).toBeLessThan(38 / 12)
        expect(output.priceChangePlus1pp!.lt(0)).toBe(true)
        // The copy says the bond beats the deposit after tax.
        expect(output.netAnnualYield!.gt(0)).toBe(true)
        expect(output.advantageOverDeposit!.gt(0)).toBe(true)
        await env.database.delete()
      }
    })

    it(`fills every ladder rung with exactly one bond in ${language}`, async () => {
      for (const now of DAYS) {
        const scenario = BondTutorialScenario.forLanguage(language)
        const market = BondTutorialScenario.market(scenario, now)
        const targets = LadderGrid.targetDates(now, scenario.ladderStepMonths, (scenario.ladderTermYears * 12) / scenario.ladderStepMonths)
        expect(targets).toHaveLength(3)
        const picks = targets.map((target) => LadderEditorViewModel.candidates(market.summaries, target, ''))
        for (const candidates of picks) expect(candidates).toHaveLength(1)

        // Through the real ladder editor: create, budget, seat, apply.
        const { env } = await BondTutorialScenario.makeEnvironment(scenario, null, now)
        const raw = ExchangeID.info(scenario.exchange).rawValue
        const portfolio = await env.portfolios.createPortfolio({ name: 'Ladder', exchangeIDRaw: raw, isStrategyManaged: true, now })
        await LadderStrategy.createLadder({
          portfolio, termYears: scenario.ladderTermYears, stepMonths: scenario.ladderStepMonths, name: 'Ladder',
          ladderStore: env.ladders, portfolioStore: env.portfolios, bondStore: env.bonds, now,
        })
        const editor = new LadderEditorViewModel(portfolio.id, env.ladders, env.portfolios, env.bonds, env.registry)
        await editor.load()
        await editor.setBudget(scenario.ladderBudget)
        for (const [rung, candidates] of picks.entries()) await editor.addBond(candidates[0], rung)
        const output = editor.output!
        expect(output.perRungBudget.eq(d(scenario.ladderBudget).div(3))).toBe(true)
        for (const rung of output.rungAllocations) expect(rung.entries[0].quantity).toBeGreaterThan(0)
        expect(output.remainder.gte(0)).toBe(true)
        // The seated price is what a buyer pays: the market price plus accrued interest.
        const first = picks[0][0]
        expect(d(editor.bonds(0)[0].priceString).eq(first.faceValue.times(first.lastPricePercent!).div(100).plus(first.accruedInterest!))).toBe(true)
        expect(await editor.applyToPortfolio(false, now)).toBe(true)
        expect(await env.portfolios.positions(portfolio.id)).toHaveLength(3)
        await env.database.delete()
      }
    })
  }
})
