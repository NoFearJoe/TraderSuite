/**
 * "How do I use this?" for the options tools: the chain, the option card and the strategy editor. Each
 * stage is the REAL screen over practice data (`OptionTutorialScenario`: RU = MOEX Si options, others =
 * Cboe SPY) with the tab's routes in a stage router (the screens read their place from the URL).
 * Nothing the user does here reaches their own data.
 */
import { useEffect, useMemo, useState } from 'react'
import { Navigate, type RouteObject } from 'react-router'
import { Temporal } from 'temporal-polyfill'
import type { Decimal } from '../../core/decimal'
import { ExchangeID } from '../../exchange/ExchangeTypes'
import { Spinner } from '../../ui/components'
import { useStrings } from '../../ui/strings'
import { StageRouter, useStageRouter } from '../../ui/tutorial/StageRouter'
import { HowToButton, Tutorial, typeInto, waitForStage, type TutorialStep } from '../../ui/tutorial/Tutorial'
import type { AppEnvironment } from '../AppEnvironment'
import { EnvironmentProvider } from '../EnvironmentContext'
import { formatDecimal, formatStrike, parseDecimal } from '../Formatting'
import { displayCode } from '../Options'
import { OptionTutorialScenario } from '../OptionTutorialScenario'
import { OptionCardScreen, signedText } from './OptionCard'
import { OptionChainScreen, optionsPath, useOptionsBoard } from './Options'
import { OptionStrategyEditorScreen } from './OptionStrategies'
import {
  fieldHolds, moneyText, settle, stageElement, stageInput, unbreakable, usePracticeEnvironment,
} from './TutorialSupport'

export type OptionsTool = 'chain' | 'card' | 'strategy'

/** The tool's "How do I use this?" button (icon-only in a phone header) and, once pressed, its tutorial. */
export function OptionsHelp({ tool }: { tool: OptionsTool }) {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  return (
    <>
      <HowToButton onClick={() => setOpen(true)} compact />
      {open && tool === 'chain' && <ChainTutorial onClose={close} />}
      {open && tool === 'card' && <CardTutorial onClose={close} />}
      {open && tool === 'strategy' && <StrategyTutorial onClose={close} />}
    </>
  )
}

// The stage

/** Loads the board, so the chain is titled with the underlying's name. */
function BoardLoader({ exchange }: { exchange: ExchangeID }) {
  const board = useOptionsBoard()
  useEffect(() => { board.load(exchange) }, [board, exchange])
  return null
}

/** The options tab's detail screens, starting at [path]; anything else leads back there. */
function stageRoutes(path: string): RouteObject[] {
  return [
    { path: '/options/strategy', element: <OptionStrategyEditorScreen /> },
    { path: '/options/chain', element: <OptionChainScreen /> },
    { path: '/options/option', element: <OptionCardScreen /> },
    { path: '*', element: <Navigate to={path} replace /> },
  ]
}

/** The options screens at [path] over the practice environment. */
function OptionsStage({ env, exchange, path }: { env: AppEnvironment; exchange: ExchangeID; path: string }) {
  const router = useStageRouter(stageRoutes(path), path)
  return (
    <EnvironmentProvider environment={env}>
      <BoardLoader exchange={exchange} />
      <StageRouter router={router} />
    </EnvironmentProvider>
  )
}

/** The scenario of the current language and its practice environment (plus a strategy, when named). */
function useOptionsPractice(strategyName?: string) {
  const { language } = useStrings()
  const scenario = useMemo(() => OptionTutorialScenario.forLanguage(language), [language])
  const [strategyID, setStrategyID] = useState<string | null>(null)
  const env = usePracticeEnvironment(async () => {
    const made = await OptionTutorialScenario.makeEnvironment(scenario, strategyName)
    setStrategyID(made.strategy?.id ?? null)
    return made.env
  }, [scenario, strategyName])
  return { scenario, env, strategyID }
}

// Shared copy helpers

/** A price or strike for the copy: grouped, unbreakable. */
const strikeText = (value: Decimal) => unbreakable(formatStrike(value))

const cellSelector = (strike: Decimal, side: 'call' | 'put') => `tr[data-strike="${strike.toFixed()}"] .chain__cell--${side}`

// The chain

function ChainTutorial({ onClose }: { onClose: () => void }) {
  const { t } = useStrings()
  const { scenario, env } = useOptionsPractice()
  const path = optionsPath(scenario.exchange, 'chain', { underlying: scenario.family })

  const steps: TutorialStep[] = useMemo(() => {
    const atm = scenario.underlyingPrice
    const atmCall = OptionTutorialScenario.option(scenario, atm)
    // MOEX: the buyer's margin in money; Cboe: a premium per share, and a contract is 100 shares.
    const cell = atmCall.marginBuy ?? atmCall.referencePremium!
    const cellMoney = atmCall.marginBuy ?? atmCall.referencePremium!.times(atmCall.stepPrice.div(atmCall.minStep))
    const cardStrike = scenario.card.strike
    const name = displayCode(scenario.family)
    return [
      { id: 'intro', title: t('web_tutorial_opt_chain_intro_title'), body: t('web_tutorial_opt_chain_intro_body') },
      { id: 'kinds', title: t('web_tutorial_opt_chain_kinds_title'), body: t('web_tutorial_opt_chain_kinds_body') },
      {
        id: 'underlying', target: '.field:has([data-testid="chain.futures"])', title: t('web_tutorial_opt_chain_underlying_title'),
        body: t('web_tutorial_opt_chain_underlying_body', name, strikeText(atm)),
      },
      {
        id: 'series', target: '.opt-detail .opt-controls > .chip--select', title: t('web_tutorial_opt_chain_series_title'),
        body: t('web_tutorial_opt_chain_series_body', scenario.seriesDays[0]),
      },
      { id: 'table', target: '.chain thead', title: t('web_tutorial_opt_chain_table_title'), body: t('web_tutorial_opt_chain_table_body') },
      {
        id: 'cell', target: cellSelector(atm, 'call'), title: t('web_tutorial_opt_chain_cell_title'),
        body: t('web_tutorial_opt_chain_cell_body', strikeText(atm), unbreakable(formatDecimal(cell)), moneyText(cellMoney, scenario.currency)),
      },
      { id: 'atm', target: '.chain__atm', title: t('web_tutorial_opt_chain_atm_title'), body: t('web_tutorial_opt_chain_atm_body', strikeText(atm)) },
      {
        id: 'open', target: cellSelector(cardStrike, 'call'), title: t('web_tutorial_opt_chain_open_title'),
        body: t('web_tutorial_opt_chain_open_body', strikeText(cardStrike)),
        isDone: () => stageElement('.opt-columns--card') != null,
        doIt: () => stageElement<HTMLButtonElement>(cellSelector(cardStrike, 'call'))?.click(),
      },
      { id: 'done', title: t('web_tutorial_opt_chain_done_title'), body: t('web_tutorial_opt_chain_done_body') },
    ]
  }, [t, scenario])

  const stage = env ? <OptionsStage env={env} exchange={scenario.exchange} path={path} /> : <Spinner />
  return <Tutorial title={t('web_tutorial_opt_chain_heading')} stage={stage} steps={steps} onClose={onClose} />
}

// The card

function CardTutorial({ onClose }: { onClose: () => void }) {
  const { t } = useStrings()
  const { scenario, env } = useOptionsPractice()
  const now = useMemo(() => Temporal.Now.instant(), [])
  const figures = useMemo(() => OptionTutorialScenario.cardFigures(scenario, now), [scenario, now])
  const path = optionsPath(scenario.exchange, 'option', { underlying: scenario.family, symbol: figures.option.symbol })

  const steps: TutorialStep[] = useMemo(() => {
    const { option, model, whatIf, sizing } = figures
    const point = option.stepPrice.div(option.minStep)
    const money = (amount: Decimal) => moneyText(amount, scenario.currency)
    const card = scenario.card
    const percent = (fraction: Decimal) => unbreakable(`${formatDecimal(fraction.times(100))} %`)
    return [
      {
        id: 'intro', title: t('web_tutorial_opt_card_intro_title'),
        body: t('web_tutorial_opt_card_intro_body', strikeText(card.strike), scenario.seriesDays[0]),
      },
      { id: 'about', target: '.opt-about', title: t('web_tutorial_opt_card_about_title'), body: t('web_tutorial_opt_card_about_body') },
      {
        id: 'direction', target: '.segmented:has([data-testid="optionCard.direction.LONG"])', title: t('web_tutorial_opt_card_direction_title'),
        body: t('web_tutorial_opt_card_direction_body'),
        isDone: () => stageElement('[data-testid="optionCard.direction.LONG"][aria-checked="true"]') != null,
        doIt: () => stageElement<HTMLButtonElement>('[data-testid="optionCard.direction.LONG"]')?.click(),
      },
      {
        id: 'futures', target: '.field:has([data-testid="optionCard.futures"])', title: t('web_tutorial_opt_card_futures_title'),
        body: t('web_tutorial_opt_card_futures_body', strikeText(scenario.underlyingPrice)),
        isDone: () => fieldHolds('optionCard.futures', scenario.underlyingPrice.toFixed()),
        doIt: () => typeInto(stageInput('optionCard.futures'), scenario.underlyingPrice.toFixed()),
      },
      {
        id: 'premium', target: '.field:has([data-testid="optionCard.premium"])', title: t('web_tutorial_opt_card_premium_title'),
        body: t('web_tutorial_opt_card_premium_body', card.premium, money(figures.premiumMoney)),
        isDone: () => fieldHolds('optionCard.premium', card.premium),
        doIt: () => typeInto(stageInput('optionCard.premium'), card.premium),
      },
      {
        id: 'model', target: '[data-testid="optionCard.model"]', title: t('web_tutorial_opt_card_model_title'),
        body: t('web_tutorial_opt_card_model_body', percent(model.impliedVol), unbreakable(formatDecimal(model.greeks.delta))),
      },
      {
        id: 'greeks', target: '[data-testid="optionCard.model"]', title: t('web_tutorial_opt_card_greeks_title'),
        body: t(
          'web_tutorial_opt_card_greeks_body',
          money(model.greeks.thetaPerDay.times(point).abs()), money(model.greeks.vega.div(100).times(point)), strikeText(model.breakeven),
        ),
      },
      {
        id: 'whatif', target: '.section:has([data-testid="optionCard.whatIf.futures"])', title: t('web_tutorial_opt_card_whatif_title'),
        body: t(
          'web_tutorial_opt_card_whatif_body', card.whatIfPrice, card.whatIfDays, whatIf.remainingDays,
          unbreakable(signedText(whatIf.profitMoney, (it) => moneyText(it, scenario.currency))),
        ),
        isDone: () => fieldHolds('optionCard.whatIf.futures', card.whatIfPrice) && fieldHolds('optionCard.whatIf.days', card.whatIfDays),
        doIt: () => {
          typeInto(stageInput('optionCard.whatIf.futures'), card.whatIfPrice)
          typeInto(stageInput('optionCard.whatIf.days'), card.whatIfDays)
        },
      },
      {
        id: 'sizing', target: '.section:has([data-testid="optionCard.risk.1"])', title: t('web_tutorial_opt_card_sizing_title'),
        body: t(
          'web_tutorial_opt_card_sizing_body', money(scenario.deposit), money(scenario.deposit.div(100)),
          sizing.result.recommendedLots, money(sizing.result.totalRisk), money(sizing.totalMargin),
        ),
      },
      { id: 'done', title: t('web_tutorial_opt_card_done_title'), body: t('web_tutorial_opt_card_done_body') },
    ]
  }, [t, scenario, figures])

  const stage = env ? <OptionsStage env={env} exchange={scenario.exchange} path={path} /> : <Spinner />
  return <Tutorial title={t('web_tutorial_opt_card_heading')} stage={stage} steps={steps} onClose={onClose} />
}

// The strategy editor

/** The legs section, or the leg picker while it's open (it floats over the editor). */
const LEGS_OR_PICKER = '.tutorial__stage:not(:has(dialog[open])) .section:has([data-testid="strategy.addLeg"]), .tutorial__stage dialog[open]'

/** A leg row of the editor by what it is. */
const legSelector = (isLong: boolean, strike: Decimal) => `.leg[data-kind="call"][data-long="${isLong}"][data-strike="${strike.toFixed()}"]`

/** Opens "Add Leg" -> "Option from the Chain" and picks the call like a user would. */
async function pickCall(isLong: boolean, symbol: string): Promise<void> {
  const menu = stageElement<HTMLSelectElement>('[data-testid="strategy.addLeg"]')
  if (!menu) return
  menu.value = 'option'
  menu.dispatchEvent(new Event('change', { bubbles: true }))
  const side = await waitForStage<HTMLButtonElement>(`[data-testid="legPicker.side.${isLong ? 'long' : 'short'}"]`)
  side?.click()
  stageElement<HTMLButtonElement>('[data-testid="legPicker.type.CALL"]')?.click()
  await settle()
  stageElement<HTMLElement>(`[data-testid="legPicker.${symbol}"]`)?.click()
}

function StrategyTutorial({ onClose }: { onClose: () => void }) {
  const { t } = useStrings()
  const { scenario, env, strategyID } = useOptionsPractice(t('option_template_bull_spread'))
  const path = strategyID ? optionsPath(scenario.exchange, 'strategy', { id: strategyID }) : null

  const steps: TutorialStep[] = useMemo(() => {
    const { spread } = scenario
    const figures = OptionTutorialScenario.spreadFigures(scenario)
    const buy = OptionTutorialScenario.option(scenario, spread.buyStrike)
    const sell = OptionTutorialScenario.option(scenario, spread.sellStrike)
    const point = buy.stepPrice.div(buy.minStep)
    const money = (points: Decimal) => moneyText(points.times(point), scenario.currency)
    const bound = (value: typeof figures.maxProfit) => (value.kind === 'amount' ? money(value.value.abs()) : '∞')
    const premiumOf = (isLong: boolean, strike: Decimal) => stageElement<HTMLInputElement>(`${legSelector(isLong, strike)} input`)
    const holds = (input: HTMLInputElement | null, value: string) => input != null && fieldHoldsValue(input.value, value)
    return [
      { id: 'intro', title: t('web_tutorial_opt_strategy_intro_title'), body: t('web_tutorial_opt_strategy_intro_body') },
      {
        id: 'futures', target: '.field:has([data-testid="strategy.futures"])', title: t('web_tutorial_opt_strategy_futures_title'),
        body: t('web_tutorial_opt_strategy_futures_body', strikeText(scenario.underlyingPrice)),
      },
      {
        id: 'buy', target: LEGS_OR_PICKER, title: t('web_tutorial_opt_strategy_buy_title'),
        body: t('web_tutorial_opt_strategy_buy_body', strikeText(spread.buyStrike)),
        isDone: () => stageElement(legSelector(true, spread.buyStrike)) != null,
        doIt: () => void pickCall(true, buy.symbol),
      },
      {
        id: 'sell', target: LEGS_OR_PICKER, title: t('web_tutorial_opt_strategy_sell_title'),
        body: t('web_tutorial_opt_strategy_sell_body', strikeText(spread.sellStrike)),
        isDone: () => stageElement(legSelector(false, spread.sellStrike)) != null,
        doIt: () => void pickCall(false, sell.symbol),
      },
      {
        id: 'premiums', target: '.section:has([data-testid="strategy.addLeg"])', title: t('web_tutorial_opt_strategy_premiums_title'),
        body: t('web_tutorial_opt_strategy_premiums_body', spread.buyPremium, strikeText(spread.buyStrike), spread.sellPremium, strikeText(spread.sellStrike)),
        isDone: () => holds(premiumOf(true, spread.buyStrike), spread.buyPremium) && holds(premiumOf(false, spread.sellStrike), spread.sellPremium),
        doIt: () => {
          typeInto(premiumOf(true, spread.buyStrike), spread.buyPremium)
          typeInto(premiumOf(false, spread.sellStrike), spread.sellPremium)
        },
      },
      {
        id: 'payoff', target: '[data-testid="strategyEditor.payoff"]', title: t('web_tutorial_opt_strategy_payoff_title'),
        body: t('web_tutorial_opt_strategy_payoff_body', money(figures.debit), strikeText(figures.breakevens[0]), bound(figures.maxProfit), bound(figures.maxLoss), strikeText(spread.sellStrike)),
      },
      {
        id: 'whatif', target: '.section:has([data-testid="strategy.whatIf.futures"])', title: t('web_tutorial_opt_strategy_whatif_title'),
        body: t('web_tutorial_opt_strategy_whatif_body', spread.whatIfPrice, spread.whatIfVol),
        isDone: () => fieldHolds('strategy.whatIf.futures', spread.whatIfPrice) && fieldHolds('strategy.whatIf.vol', spread.whatIfVol),
        doIt: () => {
          typeInto(stageInput('strategy.whatIf.futures'), spread.whatIfPrice)
          typeInto(stageInput('strategy.whatIf.vol'), spread.whatIfVol)
        },
      },
      {
        id: 'experiment', target: '[data-testid="strategy.templates"]', title: t('web_tutorial_opt_strategy_experiment_title'),
        body: t('web_tutorial_opt_strategy_experiment_body'),
      },
      { id: 'done', title: t('web_tutorial_opt_strategy_done_title'), body: t('web_tutorial_opt_strategy_done_body') },
    ]
  }, [t, scenario])

  const stage = env && path ? <OptionsStage env={env} exchange={scenario.exchange} path={path} /> : <Spinner />
  return <Tutorial title={t('web_tutorial_opt_strategy_heading')} stage={stage} steps={steps} onClose={onClose} />
}

/** [text] as typed holds the number [value]. */
function fieldHoldsValue(text: string, value: string): boolean {
  const typed = parseDecimal(text)
  return typed != null && typed.eq(value)
}
