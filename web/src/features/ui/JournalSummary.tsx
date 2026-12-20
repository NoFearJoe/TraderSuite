import { useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Temporal } from 'temporal-polyfill'
import { type Decimal, ONE } from '../../core/decimal'
import type { TradeEntity } from '../../persistence/Entities'
import { IconButton, Segmented } from '../../ui/components'
import { useStrings } from '../../ui/strings'
import { formatDate, formatDecimal, formatMonthYear, formatPlainDateRange, formatPrice, formatSignedMoney } from '../Formatting'
import { JournalPeriod, type JournalPeriodKind } from '../JournalPeriod'
import { type JournalFamily, JournalSummary, TradeDirections, type TradeResult } from '../TradeJournal'
import { profitTone, useFamilyDisplayName } from './Common'
import { formatRewardToRisk } from './TradeCommon'

/*
 * The journal's summary on top of the page (product owner, 2026-11-23; parts already closed of trades in
 * progress count too): how many trades, the result
 * in money and as a share of the deposit, win rate, average win and loss, the reward/risk planned and
 * made, how much of the plan the trades made, and the contracts and trades that stand out. A period
 * (week, month, all time by default) narrows it to what was booked inside (2026-11-23, `JournalPeriod`).
 */

/** Numbers and dates don't break across lines. */
const unbreakable = (text: string) => text.replace(/ /g, '\u00a0')
const percent = (value: Decimal, digits = 1) => `${formatDecimal(value.toDecimalPlaces(digits))} %`
const signedPercent = (value: Decimal) => `${value.gt(0) ? '+' : ''}${percent(value, 2)}`
const r = (value: Decimal) => `${formatDecimal(value.toDecimalPlaces(2))} R`

export function JournalSummaryView({ trades, deposit, currency }: {
  trades: readonly TradeEntity[]
  deposit: Decimal | null
  currency: string
}) {
  const { t, plural } = useStrings()
  const familyName = useFamilyDisplayName()
  const [period, setPeriod] = useState<JournalPeriod>(JournalPeriod.ALL)
  const today = JournalPeriod.today()
  const summary = JournalSummary.of(trades, deposit, JournalPeriod.range(period))
  const whole = period.kind === 'all'
  const signed = (value: Decimal) => formatSignedMoney(value, currency)
  const tradeName = (trade: TradeEntity) => {
    const side = t(TradeDirections.of(trade) === 'LONG' ? 'trade_direction_buy' : 'trade_direction_sell')
    return `${trade.symbol} · ${side} ${t('web_journal_summary_from', unbreakable(formatPrice(trade.entryPrice, trade.minStep.gt(0) ? trade.minStep : ONE)))}`
  }
  const tradeSub = (result: TradeResult) => [
    unbreakable(signed(result.profit)),
    result.partial ? t('web_trade_closed_part', result.lots, result.trade.lots) : null,
    result.closedAt ? unbreakable(formatDate(result.closedAt)) : null,
  ].filter(Boolean).join(' · ')
  const family = (it: JournalFamily | null, sub: (it: JournalFamily) => string, tone?: 'buy' | 'sell') =>
    it == null ? { value: '—', sub: null } : { value: familyName(it.family), sub: sub(it), tone }
  const has = summary.closedCount > 0

  const popular = family(summary.popular, (it) => plural('web_deposit_trades', it.count))
  const best = family(summary.mostProfitable, (it) => signed(it.profit), 'buy')
  const worst = family(summary.leastProfitable, (it) => signed(it.profit), 'sell')

  return (
    <section className="planning-summary journal-summary" data-testid="journal.stats">
      <header className="planning-summary__head">
        <h2 className="planning-summary__title">{t('web_planning_totals')}</h2>
        <Segmented<JournalPeriodKind>
          label={t('web_journal_period')}
          options={[
            { value: 'week', label: t('web_journal_period_week') },
            { value: 'month', label: t('web_journal_period_month') },
            { value: 'all', label: t('web_journal_period_all') },
          ]}
          value={period.kind}
          onChange={(kind) => setPeriod(JournalPeriod.of(kind, today))}
          testIdPrefix="journal.period."
        />
      </header>
      {!whole && <PeriodStepper period={period} today={today} onChange={setPeriod} />}
      <div className="trades-stats">
        <Stat
          label={t('web_journal_summary_completed')}
          value={String(summary.closedCount)}
          sub={[
            whole ? t('web_journal_summary_total', summary.total, summary.openCount, summary.plannedCount) : null,
            summary.partialCount > 0 ? plural('web_journal_summary_partial', summary.partialCount) : null,
          ].filter(Boolean).join('\n')}
          testId="journal.summary.count"
        />
        <Stat
          label={t('field_total_result')}
          value={has ? signed(summary.totalProfit) : '—'}
          sub={[
            summary.profitPercent && t('web_planning_share_of_deposit', signedPercent(summary.profitPercent)),
            summary.averageR && t('web_journal_summary_average_r', r(summary.averageR)),
          ].filter(Boolean).join('\n') || null}
          tone={has ? profitTone(summary.totalProfit) : undefined}
          testId="journal.summary.result"
        />
        <Stat
          label={t('field_winrate')}
          value={summary.winRatePercent ? percent(summary.winRatePercent, 0) : '—'}
          sub={has ? t('web_journal_summary_wins', summary.winCount, summary.closedCount) : null}
        />
        <Stat label={t('web_journal_summary_average_win')} value={summary.averageWin ? signed(summary.averageWin) : '—'} tone={summary.averageWin ? 'buy' : undefined} />
        <Stat label={t('web_journal_summary_average_loss')} value={summary.averageLoss ? signed(summary.averageLoss) : '—'} tone={summary.averageLoss ? 'sell' : undefined} />
        <Stat
          label={t('web_field_reward_to_risk')}
          value={summary.actualRewardToRisk ? formatRewardToRisk(summary.actualRewardToRisk) : '—'}
          sub={summary.plannedRewardToRisk && t('web_journal_summary_planned_rr', formatRewardToRisk(summary.plannedRewardToRisk))}
          testId="journal.summary.rr"
        />
      </div>

      {summary.plan && (
        <div className="journal-plan" data-testid="journal.summary.plan">
          <div className="journal-plan__head">
            <span className="trades-stat__label">{t('web_journal_summary_plan')}</span>
            <strong className={summary.plan.percent.gte(100) ? 'buy' : summary.plan.actualR.lt(0) ? 'sell' : undefined}>{percent(summary.plan.percent, 0)}</strong>
          </div>
          <PlanBars planned={summary.plan.plannedR} actual={summary.plan.actualR} />
          <span className="trades-stat__sub">{plural('web_journal_summary_plan_note', summary.plan.count)}</span>
        </div>
      )}

      <div className="trades-stats">
        <Stat label={t('web_journal_summary_popular')} value={popular.value} sub={popular.sub} testId="journal.summary.popular" />
        <Stat label={t('web_journal_summary_most_profitable')} value={best.value} sub={best.sub} subTone={best.tone} testId="journal.summary.mostProfitable" />
        <Stat label={t('web_journal_summary_least_profitable')} value={worst.value} sub={worst.sub} subTone={worst.tone} testId="journal.summary.leastProfitable" />
        <Stat
          label={t('web_journal_summary_best')}
          value={summary.best ? tradeName(summary.best.trade) : '—'}
          sub={summary.best && tradeSub(summary.best)}
          subTone="buy"
          small
          testId="journal.summary.best"
        />
        <Stat
          label={t('web_journal_summary_worst')}
          value={summary.worst ? tradeName(summary.worst.trade) : '—'}
          sub={summary.worst && tradeSub(summary.worst)}
          subTone="sell"
          small
          testId="journal.summary.worst"
        />
      </div>
      <p className="planning-insights__note muted">
        {has ? t('journal_commission_note') : t(whole ? 'web_journal_summary_empty' : 'web_journal_summary_period_empty')}
      </p>
    </section>
  )
}

/** The week or month shown, with arrows to the one before and after (none after the current one). */
function PeriodStepper({ period, today, onChange }: {
  period: JournalPeriod
  today: Temporal.PlainDate
  onChange: (period: JournalPeriod) => void
}) {
  const { t } = useStrings()
  const start = period.start!
  const label = period.kind === 'week'
    ? formatPlainDateRange(start, JournalPeriod.lastDay(period)!)
    : formatMonthYear(start.toPlainYearMonth())
  const current = JournalPeriod.isCurrent(period, today)
  return (
    <div className="journal-period" data-testid="journal.period.stepper">
      <IconButton label={t('web_journal_period_previous')} onClick={() => onChange(JournalPeriod.shift(period, -1))} data-testid="journal.period.previous">
        <ChevronLeft size={18} />
      </IconButton>
      <span className="journal-period__label" aria-live="polite" data-testid="journal.period.label">{label}</span>
      <IconButton label={t('web_journal_period_next')} onClick={() => onChange(JournalPeriod.shift(period, 1))} disabled={current} data-testid="journal.period.next">
        <ChevronRight size={18} />
      </IconButton>
    </div>
  )
}

/** Planned R against made R on the same trades, as two bars on one scale (a loss draws red). */
function PlanBars({ planned, actual }: { planned: Decimal; actual: Decimal }) {
  const { t } = useStrings()
  const scale = Math.max(planned.abs().toNumber(), actual.abs().toNumber(), 0.0001)
  const width = (value: Decimal) => `${Math.max(2, (value.abs().toNumber() / scale) * 100)}%`
  return (
    <div className="journal-plan__bars">
      <span className="journal-plan__label muted">{t('web_journal_summary_planned')}</span>
      <span className="journal-plan__track"><span className="journal-plan__bar journal-plan__bar--plan" style={{ width: width(planned) }} /></span>
      <span className="journal-plan__value">{r(planned)}</span>
      <span className="journal-plan__label muted">{t('web_journal_summary_actual')}</span>
      <span className="journal-plan__track">
        <span className={`journal-plan__bar ${actual.lt(0) ? 'journal-plan__bar--loss' : 'journal-plan__bar--made'}`} style={{ width: width(actual) }} />
      </span>
      <span className={`journal-plan__value ${profitTone(actual) ?? ''}`}>{r(actual)}</span>
    </div>
  )
}

function Stat({ label, value, sub, tone, subTone, small, testId }: {
  label: string
  value: string
  sub?: string | null
  tone?: 'buy' | 'sell'
  subTone?: 'buy' | 'sell'
  small?: boolean
  testId?: string
}) {
  return (
    <div className="trades-stat" data-testid={testId}>
      <span className="trades-stat__label">{label}</span>
      <span className={['trades-stat__value', tone, small && 'trades-stat__value--small'].filter(Boolean).join(' ')}>{value}</span>
      {sub && <span className={subTone ? `trades-stat__sub ${subTone}` : 'trades-stat__sub'}>{sub}</span>}
    </div>
  )
}
