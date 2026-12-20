import { useEffect, useMemo, useState } from 'react'
import { Spinner } from '../../ui/components'
import { useStrings } from '../../ui/strings'
import { Tutorial, typeInto, type TutorialStep } from '../../ui/tutorial/Tutorial'
import type { AppEnvironment } from '../AppEnvironment'
import { EnvironmentProvider } from '../EnvironmentContext'
import { formatMoney, parseDecimal } from '../Formatting'
import { LotTutorialScenario } from '../LotCalcTutorialScenario'
import { FuturesCalcScreen } from './Calculators'
import { InstrumentIcon, useFamilyDisplayName } from './Common'
import { InstrumentInfoPanel } from './InstrumentInfo'

const input = (testId: string) => document.querySelector<HTMLInputElement>(`.tutorial [data-testid="${testId}"]`)
const holds = (testId: string, value: string) => {
  const typed = parseDecimal(input(testId)?.value ?? '')
  return typed != null && typed.eq(value)
}

/**
 * "How do I use this?" for the lot calculator: the real calculator over practice data, walked
 * through step by step for someone who has never sized a position (what deposit, risk, entry and stop
 * mean, and how to read the result). Nothing the user does here reaches their own data.
 */
export function LotCalcTutorial({ onClose }: { onClose: () => void }) {
  const { t, language } = useStrings()
  const familyName = useFamilyDisplayName()
  const scenario = useMemo(() => LotTutorialScenario.forLanguage(language), [language])
  const detail = useMemo(() => LotTutorialScenario.detail(scenario), [scenario])
  const [env, setEnv] = useState<AppEnvironment | null>(null)

  useEffect(() => {
    let created: AppEnvironment | null = null
    let live = true
    void LotTutorialScenario.makeEnvironment(scenario, detail, false).then((it) => {
      created = it
      if (live) setEnv(it)
      else void it.database.delete()
    })
    return () => {
      live = false
      if (created) void created.database.delete()
    }
  }, [scenario, detail])

  // Non-breaking group spaces: a sum must not wrap in the middle of the card's text.
  const money = (amount: Parameters<typeof formatMoney>[0]) => formatMoney(amount, scenario.currency).replace(/ /g, '\u00a0')
  // Shown exactly as the user should type it (no grouping), so the field and the card match.
  const entry = scenario.entry
  const stop = scenario.stop
  const deposit = scenario.deposit.toFixed()
  const contract = `${familyName(detail.family)} (${detail.symbol})`

  const steps: TutorialStep[] = useMemo(() => [
    { id: 'intro', title: t('web_tutorial_lot_intro_title'), body: t('web_tutorial_lot_intro_body') },
    { id: 'contract', target: '[data-tutorial="contract"]', title: t('web_tutorial_lot_contract_title'), body: t('web_tutorial_lot_contract_body', contract) },
    { id: 'info', target: '[data-tutorial="info"]', title: t('web_tutorial_lot_info_title'), body: t('web_tutorial_lot_info_body') },
    {
      id: 'deposit', target: '.calc-chip:has([data-testid="calc.deposit"])', title: t('web_tutorial_lot_deposit_title'),
      body: t('web_tutorial_lot_deposit_body', deposit),
      isDone: () => holds('calc.deposit', deposit),
      doIt: () => typeInto(input('calc.deposit'), deposit),
    },
    {
      id: 'risk', target: '[data-testid="calc.risk"]', title: t('web_tutorial_lot_risk_title'),
      body: t('web_tutorial_lot_risk_body', money(scenario.deposit), money(scenario.deposit.div(100))),
    },
    {
      id: 'direction', target: '[data-testid="calc.direction"]', title: t('web_tutorial_lot_direction_title'),
      body: t('web_tutorial_lot_direction_body'),
      // The stop step explains a buy: bring a switched chip back.
      isDone: () => document.querySelector('.tutorial [data-testid="calc.direction"] .buy') != null,
      doIt: () => document.querySelector<HTMLButtonElement>('.tutorial [data-testid="calc.direction"]')?.click(),
    },
    {
      id: 'entry', target: '[data-testid="calc.entry"]', title: t('web_tutorial_lot_entry_title'),
      body: t('web_tutorial_lot_entry_body', entry),
      isDone: () => holds('calc.entry', scenario.entry),
      doIt: () => typeInto(input('calc.entry'), scenario.entry),
    },
    {
      id: 'stop', target: '[data-testid="calc.stop"]', title: t('web_tutorial_lot_stop_title'),
      body: t('web_tutorial_lot_stop_body', stop),
      isDone: () => holds('calc.stop', scenario.stop),
      doIt: () => typeInto(input('calc.stop'), scenario.stop),
    },
    { id: 'result', target: '.calc__result', title: t('web_tutorial_lot_result_title'), body: t('web_tutorial_lot_result_body') },
    { id: 'experiment', target: '[data-testid="calc.stop"]', title: t('web_tutorial_lot_experiment_title'), body: t('web_tutorial_lot_experiment_body') },
    { id: 'modes', target: '.calc__mode', title: t('web_tutorial_lot_modes_title'), body: t('web_tutorial_lot_modes_body') },
    { id: 'done', title: t('web_tutorial_lot_done_title'), body: t('web_tutorial_lot_done_body') },
  ], [t, contract, entry, stop, deposit, scenario]) // eslint-disable-line react-hooks/exhaustive-deps

  const stage = env ? (
    <EnvironmentProvider environment={env}>
      <FuturesCalcScreen
        detail={detail}
        calc="lot"
        chrome={{
          header: (
            <div className="contract-header" data-tutorial="contract">
              <InstrumentIcon family={detail.family} size={36} />
              <span className="contract-header__titles">
                <span className="contract-header__name">{familyName(detail.family)}</span>
                <span className="contract-header__symbol"><span>{detail.symbol}</span></span>
              </span>
            </div>
          ),
          picker: <strong className="tutorial-picker">{t('action_position_sizing_short')}</strong>,
          info: <div data-tutorial="info"><InstrumentInfoPanel detail={detail} /></div>,
        }}
      />
    </EnvironmentProvider>
  ) : <Spinner />

  return <Tutorial title={t('web_tutorial_title_lot')} stage={stage} steps={steps} onClose={onClose} />
}
