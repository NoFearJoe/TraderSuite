import { useMemo } from 'react'
import { Spinner } from '../../ui/components'
import { useStrings } from '../../ui/strings'
import { Tutorial, typeInto, waitForStage, type TutorialStep } from '../../ui/tutorial/Tutorial'
import { AveragingTutorialScenario } from '../AveragingTutorialScenario'
import type { Decimal } from '../../core/decimal'
import { EnvironmentProvider } from '../EnvironmentContext'
import { formatPrice, parseDecimal } from '../Formatting'
import { LotTutorialScenario } from '../LotCalcTutorialScenario'
import { FuturesCalcScreen } from './Calculators'
import { InstrumentIcon, useFamilyDisplayName } from './Common'
import { InstrumentInfoPanel } from './InstrumentInfo'
import {
  fieldHolds, moneyText, settle, stageElement, stageInput, unbreakable, usePracticeEnvironment,
} from './TutorialSupport'

/** The open legs' chips, read back as (entry, lots). */
function typedLegs(): { entry: Decimal | null; lots: string }[] {
  return [...document.querySelectorAll('.tutorial [data-testid="averaging.leg"]')].map((chip) => {
    const [entry = '', lots = ''] = (chip.textContent ?? '').split('×')
    return { entry: parseDecimal(entry), lots: lots.trim() }
  })
}

/** Opens the leg dialog (on the first leg, else a new one), fills it like a user and confirms. */
async function enterLeg(entry: string, lots: string): Promise<void> {
  const chip = stageElement<HTMLButtonElement>('[data-testid="averaging.leg"]') ?? stageElement<HTMLButtonElement>('[data-testid="averaging.addLeg"]')
  chip?.click()
  const field = await waitForStage<HTMLInputElement>('[data-testid="averaging.leg.entry"]')
  await settle()
  typeInto(field, entry)
  typeInto(stageInput('averaging.leg.lots'), lots)
  await settle()
  stageElement<HTMLButtonElement>('[data-testid="averaging.leg.done"]')?.click()
}

/**
 * "How do I use this?" for the averaging calculator: the real calculator over practice data, for
 * someone who has never added to a position. One open buy, an addition lower down under one common
 * stop, then an addition on the way up, where the first leg in profit at the stop frees budget.
 */
export function AveragingTutorial({ onClose }: { onClose: () => void }) {
  const { t, language } = useStrings()
  const familyName = useFamilyDisplayName()
  const scenario = useMemo(() => AveragingTutorialScenario.forLanguage(language), [language])
  const base = scenario.base
  const detail = useMemo(() => LotTutorialScenario.detail(base), [base])
  const env = usePracticeEnvironment(() => LotTutorialScenario.makeEnvironment(base, detail, true), [base, detail])

  const contract = `${familyName(detail.family)} (${detail.symbol})`

  const steps: TutorialStep[] = useMemo(() => {
    const money = (amount: Decimal) => moneyText(amount, base.currency)
    const price = (value: Decimal) => unbreakable(formatPrice(value, base.spec.minStep))
    const lower = AveragingTutorialScenario.figures(scenario, scenario.entry, scenario.stop)
    const up = AveragingTutorialScenario.figures(scenario, scenario.pyramidEntry, scenario.pyramidStop)
    const legDone = () => {
      const legs = typedLegs()
      return legs.length === 1 && legs[0].entry != null && legs[0].entry.eq(scenario.legEntry) && legs[0].lots === scenario.legLots
    }
    return [
      { id: 'intro', title: t('web_tutorial_avg_intro_title'), body: t('web_tutorial_avg_intro_body') },
      { id: 'contract', target: '[data-tutorial="contract"]', title: t('web_tutorial_avg_contract_title'), body: t('web_tutorial_avg_contract_body', contract) },
      {
        id: 'risk', target: '[data-testid="calc.risk"]', title: t('web_tutorial_avg_risk_title'),
        body: t('web_tutorial_avg_risk_body', money(base.deposit), money(lower.perPosition), money(lower.result.riskBudget)),
      },
      {
        id: 'direction', target: '[data-testid="calc.direction"]', title: t('web_tutorial_avg_direction_title'),
        body: t('web_tutorial_avg_direction_body'),
        isDone: () => stageElement('[data-testid="calc.direction"] .buy') != null,
        doIt: () => stageElement<HTMLButtonElement>('[data-testid="calc.direction"]')?.click(),
      },
      {
        // The leg dialog, while it's open: it floats over the calculator.
        id: 'legs', target: '.tutorial__stage:not(:has(dialog[open])) .calc-legs, .tutorial__stage dialog[open]', title: t('web_tutorial_avg_legs_title'),
        body: t('web_tutorial_avg_legs_body', scenario.legLots, scenario.legEntry),
        isDone: legDone,
        doIt: () => void enterLeg(scenario.legEntry, scenario.legLots),
      },
      {
        id: 'entry', target: '[data-testid="averaging.newEntry"]', title: t('web_tutorial_avg_entry_title'),
        body: t('web_tutorial_avg_entry_body', scenario.entry),
        isDone: () => fieldHolds('averaging.newEntry', scenario.entry),
        doIt: () => typeInto(stageInput('averaging.newEntry'), scenario.entry),
      },
      {
        id: 'stop', target: '[data-testid="averaging.stop"]', title: t('web_tutorial_avg_stop_title'),
        body: t('web_tutorial_avg_stop_body', scenario.stop),
        isDone: () => fieldHolds('averaging.stop', scenario.stop),
        doIt: () => typeInto(stageInput('averaging.stop'), scenario.stop),
      },
      {
        id: 'result', target: '[data-testid="calc.result"]', title: t('web_tutorial_avg_result_title'),
        body: t(
          'web_tutorial_avg_result_body',
          lower.result.newLots, money(lower.result.riskBudget), scenario.legLots, money(lower.legRiskPerLot),
          money(lower.result.existingRisk), money(lower.remaining), money(lower.newRiskPerLot),
        ),
      },
      {
        id: 'details', target: '.calc-details', title: t('web_tutorial_avg_details_title'),
        body: t(
          'web_tutorial_avg_details_body',
          lower.result.totalLots, price(lower.result.newAveragePrice), money(lower.result.totalRiskAtStop), money(lower.result.riskBudget),
        ),
      },
      { id: 'warnings', target: '.calc-details', title: t('web_tutorial_avg_warnings_title'), body: t('web_tutorial_avg_warnings_body') },
      {
        id: 'profit', target: '.calc-fields', title: t('web_tutorial_avg_profit_title'),
        body: t(
          'web_tutorial_avg_profit_body',
          scenario.pyramidEntry, scenario.pyramidStop, scenario.legEntry, money(up.result.existingRisk.neg()),
          money(up.remaining), up.result.newLots,
        ),
        isDone: () => fieldHolds('averaging.newEntry', scenario.pyramidEntry) && fieldHolds('averaging.stop', scenario.pyramidStop),
        doIt: () => {
          typeInto(stageInput('averaging.newEntry'), scenario.pyramidEntry)
          typeInto(stageInput('averaging.stop'), scenario.pyramidStop)
        },
      },
      { id: 'experiment', target: '.calc-legs', title: t('web_tutorial_avg_experiment_title'), body: t('web_tutorial_avg_experiment_body') },
      { id: 'done', title: t('web_tutorial_avg_done_title'), body: t('web_tutorial_avg_done_body') },
    ]
  }, [t, scenario, base, contract])

  const stage = env ? (
    <EnvironmentProvider environment={env}>
      <FuturesCalcScreen
        detail={detail}
        calc="averaging"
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
          picker: <strong className="tutorial-picker">{t('averaging_title')}</strong>,
          info: <InstrumentInfoPanel detail={detail} />,
        }}
      />
    </EnvironmentProvider>
  ) : <Spinner />

  return <Tutorial title={t('web_tutorial_avg_heading')} stage={stage} steps={steps} onClose={onClose} />
}
