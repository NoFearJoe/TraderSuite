/**
 * "How do I use this?" for the bonds tab: three interactive tutorials over the REAL bonds screens,
 * written for someone who has never bought a bond.
 * - `portfolio`: what a bond is, a manual portfolio, adding a position, the summary and the calendar.
 * - `card`: the bond card: price, accrued interest, yield, duration, tax vs a deposit, the portfolio.
 * - `strategy`: ladder, bullet, barbell and income; building a ladder and applying it.
 * The stage is the tab's own routes in a memory router, inside a practice environment (throwaway
 * IndexedDB, in-memory preferences, the offline practice market of `BondTutorialScenario`), deleted
 * on close: the user's portfolios are never touched.
 */
import { useEffect, useMemo, useState } from 'react'
import type { RouteObject } from 'react-router'
import { d, type Decimal } from '../../core/decimal'
import { Spinner } from '../../ui/components'
import { useStrings } from '../../ui/strings'
import { StageRouter, useStageRouter, type StageRouterInstance } from '../../ui/tutorial/StageRouter'
import { Tutorial, typeInto, waitForStage, type TutorialStep } from '../../ui/tutorial/Tutorial'
import type { AppEnvironment } from '../AppEnvironment'
import type { BondCardOutput } from '../Bonds'
import { BondTutorialScenario } from '../BondTutorialScenario'
import { EnvironmentProvider } from '../EnvironmentContext'
import { formatDecimal, formatMoney, formatPercentOfFraction, parseDecimal } from '../Formatting'
import { bondsPath } from './BondCommon'
import { bondsRoutes } from './BondsRoutes'

export type BondTutorialKind = 'portfolio' | 'card' | 'strategy' | 'analytics' | 'screener' | 'compare'

const ROUTES: RouteObject[] = [{ path: '/', children: [bondsRoutes] }]

// The stage's DOM: everything a step looks at or acts on is inside it.
const find = <E extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<E>(`.tutorial__stage ${selector}`)
const has = (selector: string) => find(selector) != null
const count = (selector: string) => document.querySelectorAll(`.tutorial__stage ${selector}`).length
const holds = (testId: string, value: string) => {
  const typed = parseDecimal(find<HTMLInputElement>(`[data-testid="${testId}"]`)?.value ?? '')
  return typed != null && typed.eq(value)
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function clickWhenReady(selector: string): Promise<boolean> {
  const element = await waitForStage(selector)
  element?.click()
  return element != null
}
async function typeWhenReady(selector: string, value: string): Promise<void> {
  typeInto(await waitForStage<HTMLInputElement>(selector), value)
}

/** Text that must not wrap inside: sums, percents. */
const nb = (text: string) => text.replace(/ /g, ' ')

/** The practice environment of one tutorial, deleted when it closes. */
function usePractice(kind: BondTutorialKind, language: string, portfolioName: string) {
  const scenario = useMemo(() => BondTutorialScenario.forLanguage(language), [language])
  const [practice, setPractice] = useState<{ env: AppEnvironment; portfolioID: string | null } | null>(null)
  useEffect(() => {
    let created: AppEnvironment | null = null
    let live = true
    const withPortfolio = kind === 'card' || kind === 'analytics'
    void BondTutorialScenario.makeEnvironment(scenario, withPortfolio ? portfolioName : null, undefined, kind === 'analytics').then((it) => {
      created = it.env
      if (live) setPractice(it)
      else void it.env.database.delete()
    })
    return () => {
      live = false
      if (created) void created.database.delete()
    }
  }, [scenario, kind, portfolioName])
  return { scenario, practice }
}

/** The tab's routes over the practice environment, starting at [initialEntry]. */
function Stage({ env, initialEntry, onRouter }: {
  env: AppEnvironment
  initialEntry: string
  onRouter: (router: StageRouterInstance) => void
}) {
  const router = useStageRouter(ROUTES, initialEntry)
  useEffect(() => onRouter(router), [router, onRouter])
  return (
    <EnvironmentProvider environment={env}>
      <StageRouter router={router} />
    </EnvironmentProvider>
  )
}

export default function BondTutorial({ kind, onClose }: { kind: BondTutorialKind; onClose: () => void }) {
  const { t, language } = useStrings()
  const portfolioName = t('web_tutorial_bond_demo_portfolio')
  const { scenario, practice } = usePractice(kind, language, portfolioName)
  const [router, setRouter] = useState<StageRouterInstance | null>(null)
  const [card, setCard] = useState<BondCardOutput | null>(null)

  useEffect(() => {
    if (practice && kind === 'card') void BondTutorialScenario.cardExample(practice.env, scenario).then(setCard)
  }, [practice, kind, scenario])

  const steps = useMemo(() => {
    const money = (amount: Decimal) => nb(formatMoney(amount, scenario.currency))
    const pct = (value: Decimal) => nb(`${formatDecimal(value)} %`)
    const rate = (fraction: Decimal | null | undefined) => (fraction ? nb(formatPercentOfFraction(fraction)) : '…')
    const focus = BondTutorialScenario.focusSummary(scenario)
    switch (kind) {
      case 'portfolio': return portfolioSteps(t, scenario, focus.displayName, money, pct, portfolioName)
      case 'card': return cardSteps(t, scenario, card, money, pct, rate, portfolioName)
      case 'strategy': return strategySteps(t, scenario, money, router)
      case 'analytics': return analyticsSteps(t, scenario)
      case 'screener': return screenerSteps(t)
      case 'compare': return compareSteps(t, scenario)
    }
  }, [kind, t, scenario, card, portfolioName, router])

  const initialEntry = (() => {
    switch (kind) {
      case 'portfolio': return bondsPath(scenario.exchange, 'portfolio')
      case 'card': return bondsPath(scenario.exchange, 'bond', { symbol: scenario.focus, portfolio: practice?.portfolioID })
      case 'strategy': return bondsPath(scenario.exchange, 'strategies')
      case 'analytics': return bondsPath(scenario.exchange, 'analytics', { id: practice?.portfolioID })
      case 'screener': return bondsPath(scenario.exchange, 'screener')
      case 'compare': return bondsPath(scenario.exchange, 'compare', { symbols: [scenario.focus, scenario.bonds[0].symbol].join(',') })
    }
  })()
  const stage = practice ? <Stage env={practice.env} initialEntry={initialEntry} onRouter={setRouter} /> : <Spinner />
  const title = t(TITLE_KEYS[kind])
  return <Tutorial title={title} stage={stage} steps={steps} onClose={onClose} note={t('web_tutorial_bond_note')} />
}

const TITLE_KEYS: Record<BondTutorialKind, string> = {
  portfolio: 'web_tutorial_bond_title_portfolio',
  card: 'web_tutorial_bond_title_card',
  strategy: 'web_tutorial_bond_title_strategy',
  analytics: 'web_tutorial_bond_title_analytics',
  screener: 'web_tutorial_bond_title_screener',
  compare: 'web_tutorial_bond_title_compare',
}

type Translate = (key: string, ...args: unknown[]) => string

/** Web 2026-12-06: the portfolio analytics over a practice portfolio of three bonds. */
function analyticsSteps(t: Translate, scenario: BondTutorialScenario): TutorialStep[] {
  const goal = scenario.exchange === 'MOEX' ? '1000' : '50'
  return [
    { id: 'intro', title: t('web_tutorial_bond_a_intro_title'), body: t('web_tutorial_bond_a_intro_body') },
    { id: 'summary', target: '[data-testid="analytics.summary"]', title: t('web_tutorial_bond_a_summary_title'), body: t('web_tutorial_bond_a_summary_body') },
    { id: 'duration', target: '[data-testid="analytics.duration"]', title: t('web_tutorial_bond_a_duration_title'), body: t('web_tutorial_bond_a_duration_body') },
    { id: 'structure', target: '[data-testid="analytics.structure"]', title: t('web_tutorial_bond_a_structure_title'), body: t('web_tutorial_bond_a_structure_body') },
    { id: 'issuers', target: '[data-testid="analytics.issuers"]', title: t('web_tutorial_bond_a_issuers_title'), body: t('web_tutorial_bond_a_issuers_body') },
    { id: 'redemptions', target: '[data-testid="analytics.redemptions"]', title: t('web_tutorial_bond_a_redemptions_title'), body: t('web_tutorial_bond_a_redemptions_body') },
    { id: 'map', target: '[data-testid="analytics.riskMap"]', title: t('web_tutorial_bond_a_map_title'), body: t('web_tutorial_bond_a_map_body') },
    { id: 'rates', target: '[data-testid="analytics.rateShock"]', title: t('web_tutorial_bond_a_rates_title'), body: t('web_tutorial_bond_a_rates_body') },
    { id: 'default', target: '[data-testid="analytics.default"]', title: t('web_tutorial_bond_a_default_title'), body: t('web_tutorial_bond_a_default_body') },
    {
      id: 'goal', target: '[data-testid="analytics.goal"]', title: t('web_tutorial_bond_a_goal_title'),
      body: t('web_tutorial_bond_a_goal_body', nb(formatMoney(d(goal), scenario.currency))),
      isDone: () => holds('analytics.goal.input', goal),
      doIt: () => void typeWhenReady('[data-testid="analytics.goal.input"]', goal),
    },
    {
      id: 'tax', target: '[data-testid="analytics.tax"]', title: t('web_tutorial_bond_a_tax_title'),
      body: t('web_tutorial_bond_a_tax_body', t('web_analytics_tax_account_iis_3')),
      isDone: () => has('[data-testid="analytics.tax.account.IIS_3"][aria-checked="true"]'),
      doIt: () => void clickWhenReady('[data-testid="analytics.tax.account.IIS_3"]'),
    },
    { id: 'done', title: t('web_tutorial_bond_a_done_title'), body: t('web_tutorial_bond_a_done_body') },
  ]
}

/** The visible checkboxes of the screener's results (a table on a wide stage, cards on a narrow one). */
const resultChecks = () =>
  [...document.querySelectorAll<HTMLInputElement>('.tutorial__stage [data-testid="screener.results"] input[type="checkbox"]')]
    .filter((input) => input.offsetParent != null)

function screenerSteps(t: Translate): TutorialStep[] {
  return [
    { id: 'intro', title: t('web_tutorial_bond_f_intro_title'), body: t('web_tutorial_bond_f_intro_body') },
    {
      id: 'filters', target: '[data-testid="screener.filters"]', title: t('web_tutorial_bond_f_filters_title'), body: t('web_tutorial_bond_f_filters_body'),
      isDone: () => has('[data-testid="screener.years.to"]'),
      doIt: () => void clickWhenReady('[data-testid="screener.toggleFilters"]'),
    },
    {
      id: 'years', target: '[data-testid="screener.years.to"]', title: t('web_tutorial_bond_f_years_title'),
      body: t('web_tutorial_bond_f_years_body', '3'),
      isDone: () => holds('screener.years.to', '3'),
      doIt: () => void (async () => {
        // A phone starts with the filters folded.
        if (!has('[data-testid="screener.years.to"]')) await clickWhenReady('[data-testid="screener.toggleFilters"]')
        await typeWhenReady('[data-testid="screener.years.to"]', '3')
      })(),
    },
    { id: 'results', target: '[data-testid="screener.results"]', title: t('web_tutorial_bond_f_results_title'), body: t('web_tutorial_bond_f_results_body') },
    {
      id: 'select', target: '[data-testid="screener.results"]', title: t('web_tutorial_bond_f_select_title'),
      body: t('web_tutorial_bond_f_select_body'),
      isDone: () => resultChecks().filter((c) => c.checked).length >= 2,
      doIt: () => void (async () => {
        await waitForStage('[data-testid="screener.results"] input[type="checkbox"]')
        for (const check of resultChecks().slice(0, 2)) if (!check.checked) { check.click(); await sleep(30) }
      })(),
    },
    {
      id: 'compare', target: '[data-testid="screener.compare"]', title: t('web_tutorial_bond_f_compare_title'),
      body: t('web_tutorial_bond_f_compare_body'),
      isDone: () => has('[data-testid="compare.table"]'),
      doIt: () => void clickWhenReady('[data-testid="screener.compare"]'),
    },
    { id: 'table', target: '[data-testid="compare.table"]', title: t('web_tutorial_bond_m_table_title'), body: t('web_tutorial_bond_m_table_body') },
    { id: 'done', title: t('web_tutorial_bond_f_done_title'), body: t('web_tutorial_bond_f_done_body') },
  ]
}

function compareSteps(t: Translate, scenario: BondTutorialScenario): TutorialStep[] {
  return [
    { id: 'intro', title: t('web_tutorial_bond_m_intro_title'), body: t('web_tutorial_bond_m_intro_body') },
    { id: 'table', target: '[data-testid="compare.table"]', title: t('web_tutorial_bond_m_table_title'), body: t('web_tutorial_bond_m_table_body') },
    { id: 'best', target: '.compare__best', title: t('web_tutorial_bond_m_best_title'), body: t('web_tutorial_bond_m_best_body') },
    {
      id: 'add', target: '[data-testid="compare.search"]', title: t('web_tutorial_bond_m_add_title'),
      body: t('web_tutorial_bond_m_add_body', scenario.bonds[scenario.bonds.length - 1].symbol),
    },
    { id: 'done', title: t('web_tutorial_bond_m_done_title'), body: t('web_tutorial_bond_m_done_body') },
  ]
}

function portfolioSteps(
  t: Translate,
  scenario: BondTutorialScenario,
  bondName: string,
  money: (amount: Decimal) => string,
  pct: (value: Decimal) => string,
  portfolioName: string,
): TutorialStep[] {
  const example = BondTutorialScenario.portfolioExample(scenario)
  const bond = scenario.bonds.find((b) => b.symbol === scenario.focus)!
  const price = parseDecimal(scenario.price)!
  const pricePercent = price.times(100).div(scenario.faceValue)
  const annualCoupon = scenario.faceValue.times(bond.couponPercent).div(100)
  const perBondCoupon = example.couponPerPayment.div(scenario.quantity)

  const openAddDialog = async () => {
    if (!has('[data-testid="portfolio.add.search"]')) await clickWhenReady('[data-testid="portfolio.add"]')
  }
  const pickBond = async () => {
    if (has('[data-testid="portfolio.add.quantity"]')) return
    await openAddDialog()
    await typeWhenReady('[data-testid="portfolio.add.search"]', scenario.search)
    await clickWhenReady('.bond-picker-list .row--clickable')
  }
  const added = () => has('[data-testid="portfolio.holdingsSection"]')
  return [
    { id: 'intro', title: t('web_tutorial_bond_p_intro_title'), body: t('web_tutorial_bond_p_intro_body') },
    {
      id: 'bond', title: t('web_tutorial_bond_p_bond_title'),
      body: t('web_tutorial_bond_p_bond_body', bondName, money(scenario.faceValue), pct(bond.couponPercent), money(annualCoupon), money(bond.couponValue)),
    },
    {
      id: 'price', title: t('web_tutorial_bond_p_price_title'),
      body: t('web_tutorial_bond_p_price_body', pct(pricePercent), money(price), money(scenario.faceValue), money(scenario.faceValue.minus(price))),
    },
    {
      id: 'kinds', target: '.bonds-new-actions', title: t('web_tutorial_bond_p_kinds_title'),
      body: t('web_tutorial_bond_p_kinds_body', t('portfolios_create_manual'), t('portfolios_create_by_strategy')),
    },
    {
      id: 'create', target: '.bonds-new-actions [data-testid="portfolios.createManual"]', title: t('web_tutorial_bond_p_create_title'),
      body: t('web_tutorial_bond_p_create_body', t('portfolios_create_manual'), portfolioName, t('ladder_setup_create')),
      isDone: () => has('[data-testid="portfolio.add"]'),
      doIt: () => void (async () => {
        if (!has('[data-testid="textInput.field"]')) await clickWhenReady('.bonds-new-actions [data-testid="portfolios.createManual"]')
        await typeWhenReady('[data-testid="textInput.field"]', portfolioName)
        await clickWhenReady('[data-testid="textInput.confirm"]')
      })(),
    },
    {
      id: 'add', target: '[data-testid="portfolio.add"]', title: t('web_tutorial_bond_p_add_title'),
      body: t('web_tutorial_bond_p_add_body', t('portfolio_add_title')),
      isDone: () => has('[data-testid="portfolio.add.search"]') || added(),
      doIt: () => void openAddDialog(),
    },
    {
      id: 'search', target: 'dialog[open]:has([data-testid="portfolio.add.search"])', title: t('web_tutorial_bond_p_search_title'),
      body: t('web_tutorial_bond_p_search_body', scenario.search, bondName),
      isDone: () => has('[data-testid="portfolio.add.quantity"]') || added(),
      doIt: () => void pickBond(),
    },
    {
      id: 'position', target: 'dialog[open]:has([data-testid="portfolio.add.quantity"])', title: t('web_tutorial_bond_p_position_title'),
      body: t('web_tutorial_bond_p_position_body', String(scenario.quantity), scenario.price, t('portfolio_alert_add')),
      isDone: added,
      doIt: () => void (async () => {
        await pickBond()
        await typeWhenReady('[data-testid="portfolio.add.quantity"]', String(scenario.quantity))
        await typeWhenReady('[data-testid="portfolio.add.price"]', scenario.price)
        await sleep(50)
        await clickWhenReady('[data-testid="portfolio.add.confirm"]')
      })(),
    },
    {
      id: 'holdings', target: '[data-testid="portfolio.holdingsSection"]', title: t('web_tutorial_bond_p_holdings_title'),
      body: t('web_tutorial_bond_p_holdings_body', String(scenario.quantity), money(price), money(example.cost)),
    },
    {
      id: 'summary', target: '[data-testid="portfolio.summary"]', title: t('web_tutorial_bond_p_summary_title'),
      body: t(
        'web_tutorial_bond_p_summary_body',
        money(example.couponPerPayment), String(scenario.quantity), money(perBondCoupon), money(example.totalIncome),
        String(example.couponsLeft), money(example.principal),
      ),
    },
    {
      id: 'yield', target: '[data-testid="portfolio.summary"]', title: t('web_tutorial_bond_p_yield_title'),
      body: t(
        'web_tutorial_bond_p_yield_body',
        pct(example.annualYieldPercent.toDecimalPlaces(2)), money(example.couponPerPayment.times(example.couponsWithinYear)), money(example.cost),
      ),
    },
    {
      id: 'calendar', target: '[data-testid="portfolio.calendar"]', title: t('web_tutorial_bond_p_calendar_title'),
      body: t('web_tutorial_bond_p_calendar_body', t('portfolio_payment_calendar')),
      isDone: () => has('[data-testid="portfolio.viewMode"]'),
      doIt: () => void clickWhenReady('[data-testid="portfolio.calendar"]'),
    },
    { id: 'grid', target: '.month-card', title: t('web_tutorial_bond_p_grid_title'), body: t('web_tutorial_bond_p_grid_body') },
    {
      id: 'list', target: '[data-testid="portfolio.viewMode"]', title: t('web_tutorial_bond_p_list_title'),
      body: t('web_tutorial_bond_p_list_body', t('portfolio_view_list')),
      isDone: () => has('[data-testid="portfolio.viewMode.list"][aria-checked="true"]'),
      doIt: () => void clickWhenReady('[data-testid="portfolio.viewMode.list"]'),
    },
    {
      // The maturity payment: the only row that splits coupons and principal.
      id: 'principal', target: '.payment-row:has(.payment-row__sources ~ .payment-row__sources)', title: t('web_tutorial_bond_p_principal_title'),
      body: t('web_tutorial_bond_p_principal_body', money(example.couponPerPayment), money(example.principal)),
    },
    { id: 'done', title: t('web_tutorial_bond_p_done_title'), body: t('web_tutorial_bond_p_done_body') },
  ]
}

function cardSteps(
  t: Translate,
  scenario: BondTutorialScenario,
  card: BondCardOutput | null,
  money: (amount: Decimal) => string,
  pct: (value: Decimal) => string,
  rate: (fraction: Decimal | null | undefined) => string,
  portfolioName: string,
): TutorialStep[] {
  const price = parseDecimal(scenario.price)!
  const signed = (fraction: Decimal | null | undefined) => (fraction ? (fraction.gte(0) ? '+' : '−') + rate(fraction.abs()) : '…')
  const orWait = (value: Decimal | null | undefined, format: (it: Decimal) => string) => (value ? format(value) : '…')
  return [
    { id: 'intro', title: t('web_tutorial_bond_c_intro_title'), body: t('web_tutorial_bond_c_intro_body') },
    { id: 'reference', target: '[data-testid="bond.reference"]', title: t('web_tutorial_bond_c_reference_title'), body: t('web_tutorial_bond_c_reference_body') },
    {
      id: 'price', target: '[data-testid="bond.price"]', title: t('web_tutorial_bond_c_price_title'),
      body: t('web_tutorial_bond_c_price_body', scenario.price, pct(price.times(100).div(scenario.faceValue)), t('bond_price_mode_percent'), money(price)),
      isDone: () => holds('bond.price', scenario.price) && has('[data-testid="bond.yield"] .result-row'),
      doIt: () => typeInto(find<HTMLInputElement>('[data-testid="bond.price"]'), scenario.price),
    },
    {
      id: 'accrued', target: '[data-testid="bond.yield"]', title: t('web_tutorial_bond_c_accrued_title'),
      body: t('web_tutorial_bond_c_accrued_body', orWait(card?.accrued, money), orWait(card?.dirtyPrice, money)),
    },
    {
      id: 'ytm', target: '[data-testid="bond.yield"]', title: t('web_tutorial_bond_c_ytm_title'),
      body: t('web_tutorial_bond_c_ytm_body', rate(card?.yieldToMaturity), rate(card?.currentYield)),
    },
    {
      id: 'duration', target: '[data-testid="bond.yield"]', title: t('web_tutorial_bond_c_duration_title'),
      body: t('web_tutorial_bond_c_duration_body', orWait(card?.macaulayYears, (it) => nb(formatDecimal(it))), orWait(card?.priceChangePlus1pp, (it) => money(it.abs()))),
    },
    { id: 'tax', target: '[data-testid="bond.tax"]', title: t('web_tutorial_bond_c_tax_title'), body: t('web_tutorial_bond_c_tax_body') },
    {
      id: 'deposit', target: '[data-testid="bond.deposit"]', title: t('web_tutorial_bond_c_deposit_title'),
      body: t('web_tutorial_bond_c_deposit_body', scenario.depositRate, rate(card?.netAnnualYield), signed(card?.advantageOverDeposit)),
      isDone: () => holds('bond.depositRate', scenario.depositRate),
      doIt: () => typeInto(find<HTMLInputElement>('[data-testid="bond.depositRate"]'), scenario.depositRate),
    },
    {
      id: 'portfolio', target: '[data-testid="bond.portfolioQuantity"]', title: t('web_tutorial_bond_c_portfolio_title'),
      body: t('web_tutorial_bond_c_portfolio_body', String(scenario.quantity), portfolioName),
      isDone: () => holds('bond.portfolioQuantity', String(scenario.quantity)),
      doIt: () => typeInto(find<HTMLInputElement>('[data-testid="bond.portfolioQuantity"]'), String(scenario.quantity)),
    },
    { id: 'done', title: t('web_tutorial_bond_c_done_title'), body: t('web_tutorial_bond_c_done_body') },
  ]
}

function strategySteps(
  t: Translate,
  scenario: BondTutorialScenario,
  money: (amount: Decimal) => string,
  router: StageRouterInstance | null,
): TutorialStep[] {
  const rungCount = (scenario.ladderTermYears * 12) / scenario.ladderStepMonths
  const budget = parseDecimal(scenario.ladderBudget)!
  const stepLabel = t(`ladder_step_${scenario.ladderStepMonths}`)
  const rungsLabel = t('ladder_row_rungs_format', rungCount)
  const ladderReady = () => (find('[data-testid="portfolio.strategyCell.ladder"]')?.textContent ?? '').includes(rungsLabel)
  const rungFilled = (rung: number) => has(`div:has(> .rung-head [data-testid="ladder.rung.${rung}.add"]) > .seated`)
  const fillRung = async (rung: number) => {
    if (rungFilled(rung)) return
    await clickWhenReady(`[data-testid="ladder.rung.${rung}.add"]`)
    await clickWhenReady('.bond-picker-list [data-testid^="strategy.picker."]')
    await sleep(100)
  }
  const onPortfolio = () => router?.state.location.pathname === '/bonds/portfolio' && new URLSearchParams(router.state.location.search).has('id')

  return [
    { id: 'intro', title: t('web_tutorial_bond_s_intro_title'), body: t('web_tutorial_bond_s_intro_body') },
    { id: 'list', target: '[data-testid="strategyCreate.list"]', title: t('web_tutorial_bond_s_list_title'), body: t('web_tutorial_bond_s_list_body') },
    {
      id: 'ladder', target: '[data-testid="strategyCreate.ladder"]', title: t('web_tutorial_bond_s_ladder_title'),
      body: t('web_tutorial_bond_s_ladder_body', t('strategy_ladder_title')),
    },
    {
      id: 'bullet', target: '[data-testid="strategyCreate.bullet"]', title: t('web_tutorial_bond_s_bullet_title'),
      body: t('web_tutorial_bond_s_bullet_body', t('strategy_bullet_title')),
    },
    {
      id: 'barbell', target: '[data-testid="strategyCreate.barbell"]', title: t('web_tutorial_bond_s_barbell_title'),
      body: t('web_tutorial_bond_s_barbell_body', t('strategy_barbell_title')),
    },
    {
      id: 'income', target: '[data-testid="strategyCreate.income"]', title: t('web_tutorial_bond_s_income_title'),
      body: t('web_tutorial_bond_s_income_body', t('strategy_income_title'), t('strategy_income_autofill')),
    },
    {
      id: 'create', target: '[data-testid="strategyCreate.ladder"]', title: t('web_tutorial_bond_s_create_title'),
      body: t('web_tutorial_bond_s_create_body', t('strategy_ladder_title'), String(scenario.ladderTermYears), stepLabel, String(rungCount), t('ladder_setup_create')),
      isDone: ladderReady,
      doIt: () => void (async () => {
        // A ladder on another grid: start over from the strategy list (the practice data is throwaway).
        const location = router?.state.location
        if (router && location && !(location.pathname === '/bonds/strategies' && !new URLSearchParams(location.search).has('portfolio'))) {
          await router.navigate(bondsPath(scenario.exchange, 'strategies'))
        }
        if (!has('[data-testid="ladderSetup.create"]')) await clickWhenReady('[data-testid="strategyCreate.ladder"]')
        const dialog = (await waitForStage('[data-testid="ladderSetup.create"]'))?.closest('dialog')
        if (!dialog) return
        for (let i = 0; i < 12; i++) {
          const term = Number(/\d+/.exec(dialog.querySelector('.stepper-row__title')?.textContent ?? '')?.[0])
          if (!Number.isFinite(term) || term === scenario.ladderTermYears) break
          dialog.querySelectorAll<HTMLButtonElement>('.stepper-row .icon-btn')[term > scenario.ladderTermYears ? 0 : 1]?.click()
          await sleep(60)
        }
        ;[...dialog.querySelectorAll<HTMLButtonElement>('.segmented__item')].find((b) => b.textContent === stepLabel)?.click()
        await sleep(60)
        dialog.querySelector<HTMLButtonElement>('[data-testid="ladderSetup.create"]')?.click()
      })(),
    },
    {
      id: 'managed', target: '[data-testid="portfolio.strategyCell.ladder"]', title: t('web_tutorial_bond_s_managed_title'),
      body: t('web_tutorial_bond_s_managed_body'),
      isDone: () => has('[data-testid="ladder.budget"]'),
      doIt: () => void clickWhenReady('[data-testid="portfolio.strategyCell.ladder"]'),
    },
    {
      id: 'budget', target: '[data-testid="ladder.budget"]', title: t('web_tutorial_bond_s_budget_title'),
      body: t('web_tutorial_bond_s_budget_body', money(budget), String(rungCount), money(budget.div(rungCount))),
      isDone: () => holds('ladder.budget', scenario.ladderBudget),
      doIt: () => typeInto(find<HTMLInputElement>('[data-testid="ladder.budget"]'), scenario.ladderBudget),
    },
    {
      id: 'rung', target: '[data-testid="ladder.rung.0.add"]', title: t('web_tutorial_bond_s_rung_title'),
      body: t('web_tutorial_bond_s_rung_body'),
      isDone: () => rungFilled(0),
      doIt: () => void fillRung(0),
    },
    {
      id: 'rungs', target: '[data-testid="ladder.rungs"]', title: t('web_tutorial_bond_s_rungs_title'),
      body: t('web_tutorial_bond_s_rungs_body', String(rungCount)),
      isDone: () => count('[data-testid="ladder.rungs"] .seated') >= rungCount,
      doIt: () => void (async () => {
        for (let rung = 0; rung < rungCount; rung++) await fillRung(rung)
      })(),
    },
    {
      id: 'allocation', target: '[data-testid="ladder.result"]', title: t('web_tutorial_bond_s_allocation_title'),
      body: t('web_tutorial_bond_s_allocation_body', money(budget.div(rungCount)), t('ladder_remainder')),
    },
    {
      id: 'apply', target: '[data-testid="strategy.apply"]', title: t('web_tutorial_bond_s_apply_title'),
      body: t('web_tutorial_bond_s_apply_body', t('ladder_apply')),
      isDone: () => onPortfolio() && has('[data-testid="portfolio.holdingsSection"]'),
      doIt: () => void (async () => {
        if (!has('[data-testid="strategy.apply.confirm"]')) await clickWhenReady('[data-testid="strategy.apply"]')
        await clickWhenReady('[data-testid="strategy.apply.confirm"]')
      })(),
    },
    {
      id: 'result', target: '[data-testid="portfolio.holdingsSection"]', title: t('web_tutorial_bond_s_result_title'),
      body: t('web_tutorial_bond_s_result_body'),
    },
    { id: 'done', title: t('web_tutorial_bond_s_done_title'), body: t('web_tutorial_bond_s_done_body') },
  ]
}
