import { useMemo } from 'react'
import type { RouteObject } from 'react-router'
import { type Decimal, d } from '../../core/decimal'
import { ExchangeID } from '../../exchange/ExchangeTypes'
import { Spinner } from '../../ui/components'
import { useStrings } from '../../ui/strings'
import { StageRouter, useStageRouter } from '../../ui/tutorial/StageRouter'
import { Tutorial, type TutorialStep, typeInto, waitForStage } from '../../ui/tutorial/Tutorial'
import type { AppEnvironment } from '../AppEnvironment'
import { EnvironmentProvider } from '../EnvironmentContext'
import { formatPrice } from '../Formatting'
import { LotTutorialScenario } from '../LotCalcTutorialScenario'
import { TradeStatus } from '../../persistence/Entities'
import { TradeFigures, TradePlan, TradeTotals } from '../TradeJournal'
import { TradeTutorialScenario } from '../TradeTutorialScenario'
import { useFamilyDisplayName } from './Common'
import { futuresRoutes } from './FuturesRoutes'
import { moneyText, stageElement, stageInput, unbreakable, usePracticeEnvironment } from './TutorialSupport'

/*
 * "How do I use this?" for the journal and trade planning: the futures tab's real routes over practice
 * trades (`TradeTutorialScenario`), on the lot tutorial's contract and deposit.
 */

const ROUTES: RouteObject[] = [{ path: '/', children: [futuresRoutes] }]

const count = (selector: string) => document.querySelectorAll(`.tutorial__stage ${selector}`).length

async function click(selector: string): Promise<void> {
  (await waitForStage<HTMLElement>(selector))?.click()
}

/** The stage: the futures tab's routes over [env], opened at [path]. */
function Stage({ env, path }: { env: AppEnvironment; path: string }) {
  const router = useStageRouter(ROUTES, path)
  return (
    <EnvironmentProvider environment={env}>
      <StageRouter router={router} />
    </EnvironmentProvider>
  )
}

function usePractice(forJournal: boolean) {
  const { language } = useStrings()
  const scenario = useMemo(() => TradeTutorialScenario.forLanguage(language), [language])
  const detail = useMemo(() => LotTutorialScenario.detail(scenario.base), [scenario])
  const env = usePracticeEnvironment(() => TradeTutorialScenario.makeEnvironment(scenario, detail, forJournal), [scenario, detail, forJournal])
  const path = `/futures/${forJournal ? 'journal' : 'planning'}?exchange=${ExchangeID.info(detail.exchange).rawValue}`
  return { scenario, detail, env, path }
}

/** Planning: a column per contract, the trade in progress, adding one lower down, counting it in, the sums, hiding, the AI prompt, the P&L chart. */
export function PlanningTutorial({ onClose }: { onClose: () => void }) {
  const { t } = useStrings()
  const familyName = useFamilyDisplayName()
  const { scenario, detail, env, path } = usePractice(false)

  const steps = useMemo((): TutorialStep[] => {
    const { base } = scenario
    const money = (amount: Decimal) => moneyText(amount, base.currency)
    const price = (value: string) => unbreakable(formatPrice(d(value), base.spec.minStep))
    const open = TradeTutorialScenario.plan(scenario, detail, scenario.openEntry, scenario.openStop, scenario.openTakeProfits)
    const added = TradeTutorialScenario.plan(scenario, detail, scenario.addEntry, scenario.addStop)
    const openFigures = TradeFigures.of(TradePlan.asTrade(open))
    const breakevenRisk = TradeFigures.of({ ...TradePlan.asTrade(open), statusRaw: TradeStatus.OPEN, stopAtBreakeven: true }).risk
    const totals = TradeTotals.of([TradePlan.asTrade(open), TradePlan.asTrade(added)])
    const contract = `${familyName(detail.family)} (${detail.symbol})`
    const addDone = () => count('[data-testid="planning.trade"]') >= 2
    return [
      { id: 'intro', title: t('web_tutorial_plan_intro_title'), body: t('web_tutorial_plan_intro_body') },
      {
        id: 'column', target: '[data-testid="planning.column"] .planning-column__head', title: t('web_tutorial_plan_column_title'),
        body: t('web_tutorial_plan_column_body', contract),
      },
      {
        id: 'trade', target: '[data-testid="planning.trade"]', title: t('web_tutorial_plan_trade_title'),
        body: t(
          'web_tutorial_plan_trade_body',
          open.lots, price(scenario.openEntry), price(scenario.openStop), money(open.plannedRisk),
          price(scenario.openTakeProfits[0]), price(scenario.openTakeProfits[1]), money(openFigures.takeProfit!.totalProfit),
        ),
      },
      {
        id: 'add', target: '[data-testid="planning.add"]', title: t('web_tutorial_plan_add_title'), body: t('web_tutorial_plan_add_body'),
        isDone: () => stageInput('tradeEditor.entry') != null || addDone(),
        doIt: () => void click('[data-testid="planning.add"]'),
      },
      {
        id: 'dialog', target: '.tutorial__stage dialog[open], [data-testid="planning.column"]', title: t('web_tutorial_plan_dialog_title'),
        body: t('web_tutorial_plan_dialog_body', price(scenario.addEntry), price(scenario.addStop), added.lots),
        isDone: addDone,
        doIt: () => void (async () => {
          if (stageInput('tradeEditor.entry') == null) await click('[data-testid="planning.add"]')
          typeInto(await waitForStage<HTMLInputElement>('[data-testid="tradeEditor.entry"]'), scenario.addEntry)
          typeInto(stageInput('tradeEditor.stop'), scenario.addStop)
          await new Promise((resolve) => setTimeout(resolve, 120))
          stageElement<HTMLButtonElement>('[data-testid="tradeEditor.save"]')?.click()
        })(),
      },
      { id: 'order', target: '.planning-column__trades', title: t('web_tutorial_plan_order_title'), body: t('web_tutorial_plan_order_body') },
      {
        id: 'scope', target: '.tutorial__stage [data-testid="planning.totals"] .segmented', title: t('web_tutorial_plan_scope_title'),
        body: t('web_tutorial_plan_scope_body'),
        isDone: () => stageElement('[data-testid="planning.scope.all"][aria-checked="true"]') != null,
        doIt: () => void click('[data-testid="planning.scope.all"]'),
      },
      {
        id: 'totals', target: '[data-testid="planning.totals"]', title: t('web_tutorial_plan_totals_title'),
        body: t('web_tutorial_plan_totals_body', money(totals.risk), money(base.deposit), money(totals.margin)),
      },
      { id: 'insights', target: '[data-testid="planning.insights"]', title: t('web_tutorial_plan_insights_title'), body: t('web_tutorial_plan_insights_body') },
      {
        id: 'hide', target: '[data-testid="planning.trade"]:last-child [data-testid="planning.trade.hide"]', title: t('web_tutorial_plan_hide_title'),
        body: t('web_tutorial_plan_hide_body'),
        isDone: () => stageElement('.trade-cell--hidden') != null,
        doIt: () => void click('[data-testid="planning.trade"]:last-child [data-testid="planning.trade.hide"]'),
      },
      { id: 'aiPrompt', target: '[data-testid="planning.aiPrompt"]', title: t('web_tutorial_plan_ai_title'), body: t('web_tutorial_plan_ai_body') },
      {
        id: 'pnl', target: '[data-testid="planning.pnl"]', title: t('web_tutorial_plan_pnl_title'), body: t('web_tutorial_plan_pnl_body'),
        isDone: () => stageElement('[data-testid="pnl"]') != null,
        doIt: () => void click('[data-testid="planning.pnl"]'),
      },
      {
        id: 'pnlBrick', target: '.tutorial__stage dialog[open] .pnl-bricks', title: t('web_tutorial_plan_pnl_brick_title'),
        body: t('web_tutorial_plan_pnl_brick_body', money(openFigures.takeProfit!.totalProfit), money(open.plannedRisk)),
        isDone: () => stageElement('[data-testid="pnl.brick"][data-outcome="stopLoss"]') != null,
        doIt: () => void click('[data-testid="pnl.brick"]'),
      },
      {
        id: 'breakeven', target: '[data-testid="planning.trade.breakeven"]', title: t('web_tutorial_plan_breakeven_title'),
        body: t('web_tutorial_plan_breakeven_body', money(breakevenRisk)),
        isDone: () => stageElement('[data-testid="planning.trade.breakeven"][aria-pressed="true"]') != null,
        doIt: () => void (async () => {
          stageElement<HTMLButtonElement>('[data-testid="pnl.close"]')?.click()
          await click('[data-testid="planning.trade.breakeven"]')
        })(),
      },
      { id: 'done', title: t('web_tutorial_plan_done_title'), body: t('web_tutorial_plan_done_body') },
    ]
  }, [t, scenario, detail, familyName])

  return <Tutorial title={t('web_tutorial_plan_heading')} stage={env ? <Stage env={env} path={path} /> : <Spinner />} steps={steps} onClose={onClose} />
}

/** Journal: the trades by status, completing one at an exit price, the planned one, the results. */
export function JournalTutorial({ onClose }: { onClose: () => void }) {
  const { t } = useStrings()
  const { scenario, env, path } = usePractice(true)

  const steps = useMemo((): TutorialStep[] => {
    const price = (value: string) => unbreakable(formatPrice(d(value), scenario.base.spec.minStep))
    const openSection = '[data-testid="journal.web_trade_section_open"]'
    const completed = () => stageElement(openSection) == null
    const closedLabel = t('web_trade_status_closed')
    return [
      { id: 'intro', title: t('web_tutorial_journal_intro_title'), body: t('web_tutorial_journal_intro_body') },
      { id: 'open', target: openSection, title: t('web_tutorial_journal_open_title'), body: t('web_tutorial_journal_open_body') },
      {
        id: 'complete', target: `.tutorial__stage dialog[open], .tutorial__stage .context-menu, ${openSection} [data-testid="trade.status"]`,
        title: t('web_tutorial_journal_complete_title'),
        body: t('web_tutorial_journal_complete_body', price(scenario.exit)),
        isDone: completed,
        doIt: () => void (async () => {
          if (stageInput('trade.close.exit') == null) {
            await click(`${openSection} [data-testid="trade.status"]`)
            const item = [...document.querySelectorAll<HTMLButtonElement>('.tutorial__stage .context-menu button')]
              .find((it) => it.textContent?.trim() === closedLabel)
            item?.click()
          }
          typeInto(await waitForStage<HTMLInputElement>('[data-testid="trade.close.exit"]'), scenario.exit)
          await new Promise((resolve) => setTimeout(resolve, 120))
          stageElement<HTMLButtonElement>('[data-testid="trade.close.done"]')?.click()
        })(),
      },
      {
        id: 'planned', target: '[data-testid="journal.web_trade_section_planned"]', title: t('web_tutorial_journal_planned_title'),
        body: t('web_tutorial_journal_planned_body', price(scenario.plannedEntry)),
      },
      { id: 'stats', target: '[data-testid="journal.stats"]', title: t('web_tutorial_journal_stats_title'), body: t('web_tutorial_journal_stats_body') },
      { id: 'done', title: t('web_tutorial_journal_done_title'), body: t('web_tutorial_journal_done_body') },
    ]
  }, [t, scenario])

  return <Tutorial title={t('web_tutorial_journal_heading')} stage={env ? <Stage env={env} path={path} /> : <Spinner />} steps={steps} onClose={onClose} />
}
