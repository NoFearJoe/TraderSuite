import { useState } from 'react'
import { AlertOctagon, AlertTriangle, CheckCircle2, ChevronDown, Info, Lightbulb, SlidersHorizontal } from 'lucide-react'
import { type Decimal, ONE, d } from '../../core/decimal'
import type { TradeEntity } from '../../persistence/Entities'
import { Badge, Button, Dialog, IconButton, TextField } from '../../ui/components'
import { useStrings } from '../../ui/strings'
import { formatDecimal, formatMoney, formatPrice } from '../Formatting'
import {
  InsightEntries, type Insight, type InsightSeverity, type TradeInsight, type InsightThresholdKey, type InsightThresholdProblem, InsightThresholds,
} from '../TradeInsights'
import { TradeDirections, TradeFigures } from '../TradeJournal'
import { useFamilyDisplayName } from './Common'
import { formatRewardToRisk } from './TradeCommon'

/*
 * The insights panel under the planning summary (product owner, 2026-11-22): `TradeInsights` as a list,
 * the most severe first, each naming the trades it is about by contract and entry.
 */

const ICONS: Record<InsightSeverity, typeof Info> = { critical: AlertOctagon, warning: AlertTriangle, info: Info }
const COUNT_TONES: Record<InsightSeverity, 'sell' | 'warning' | 'accent'> = { critical: 'sell', warning: 'warning', info: 'accent' }

/** Numbers in a sentence don't break across lines: their spaces become non-breaking. */
const unbreakable = (text: string) => text.replace(/ /g, '\u00a0')
const percent = (value: Decimal) => unbreakable(`${formatDecimal(value.toDecimalPlaces(1))} %`)

export function PlanningInsights({ insights, currency, thresholds, onThresholds }: {
  insights: readonly Insight[]
  currency: string
  thresholds: InsightThresholds
  onThresholds: (value: InsightThresholds) => void
}) {
  const { t } = useStrings()
  const text = useInsightText(currency, thresholds)
  const { tradeTitle, tradeLine } = useTradeInsightText(currency, thresholds)
  const [settings, setSettings] = useState(false)
  // Collapsed by default (product owner, 2026-11-22): the header shows how many there are.
  const [expanded, setExpanded] = useState(false)
  const entries = InsightEntries.of(insights)
  const worst = entries[0]?.severity ?? 'info'
  return (
    <section className="planning-insights" data-testid="planning.insights">
      <header className="planning-insights__head">
        <button
          type="button"
          className="planning-insights__toggle"
          onClick={() => setExpanded((it) => !it)}
          aria-expanded={expanded}
          data-testid="planning.insights.toggle"
        >
          <Lightbulb size={20} className="planning-insights__icon" />
          <h2 className="planning-insights__title">{t('web_insights_title')}</h2>
          {entries.length > 0
            ? <Badge tone={COUNT_TONES[worst]}><span data-testid="planning.insights.count">{entries.length}</span></Badge>
            : <CheckCircle2 size={18} className="planning-insights__ok" aria-label={t('web_insights_none_short')} />}
          <ChevronDown size={18} className={expanded ? 'planning-insights__chevron planning-insights__chevron--open' : 'planning-insights__chevron'} />
        </button>
        <IconButton
          label={t('web_insight_settings_title')}
          className="planning-insights__settings"
          onClick={() => setSettings(true)}
          data-testid="planning.insights.settings"
        >
          <SlidersHorizontal size={18} />
        </IconButton>
      </header>
      {expanded && (insights.length === 0
        ? (
          <p className="planning-insight planning-insight--ok" data-testid="planning.insights.none">
            <CheckCircle2 size={18} className="planning-insight__icon" />
            <span className="planning-insight__body">{t('web_insights_none')}</span>
          </p>
        )
        : (
          <ul className="planning-insights__list">
            {entries.map((entry, index) => {
              const Icon = ICONS[entry.severity]
              if (entry.kind === 'trade') {
                return (
                  <li
                    key={entry.trade.id}
                    className={`planning-insight planning-insight--${entry.severity}`}
                    data-testid="planning.insight"
                    data-kind="trade"
                  >
                    <Icon size={18} className="planning-insight__icon" />
                    <span className="planning-insight__text">
                      <strong className="planning-insight__title">{tradeTitle(entry.trade)}</strong>
                      <ul className="planning-insight__findings">
                        {entry.insights.map((it) => {
                          const line = tradeLine(it)
                          return (
                            <li key={it.kind} className={`planning-insight__finding planning-insight__finding--${it.severity}`} data-kind={it.kind}>
                              <span className="planning-insight__finding-title">{line.title}</span>
                              {line.detail && <span className="planning-insight__body">{line.detail}</span>}
                            </li>
                          )
                        })}
                      </ul>
                    </span>
                  </li>
                )
              }
              const { title, body } = text(entry.insight)
              return (
                <li
                  key={index}
                  className={`planning-insight planning-insight--${entry.severity}`}
                  data-testid="planning.insight"
                  data-kind={entry.insight.kind}
                >
                  <Icon size={18} className="planning-insight__icon" />
                  <span className="planning-insight__text">
                    <strong className="planning-insight__title">{title}</strong>
                    <span className="planning-insight__body">{body}</span>
                  </span>
                </li>
              )
            })}
          </ul>
        ))}
      {expanded && <p className="planning-insights__note muted">{t('web_insights_note')}</p>}
      {settings && (
        <InsightSettingsDialog
          thresholds={thresholds}
          onSave={onThresholds}
          onClose={() => setSettings(false)}
        />
      )}
    </section>
  )
}

/** An insight's title and sentence in the UI language. */
function useInsightText(currency: string, limits: InsightThresholds): (insight: Insight) => { title: string; body: string } {
  const { t, plural } = useStrings()
  const { tradeTitle, tradeLine } = useTradeInsightText(currency, limits)
  const symbols = (list: readonly TradeEntity[]) => [...new Set(list.map((it) => it.symbol))].join(', ')
  const money = (value: Decimal) => unbreakable(formatMoney(value, currency))
  const trade = (it: TradeEntity) => t('web_insight_trade', it.symbol, unbreakable(formatPrice(it.entryPrice, it.minStep.gt(0) ? it.minStep : ONE)))
  const trades = (list: readonly TradeEntity[]) => list.map(trade).join(', ')
  const group = (key: string) => t(`web_asset_group_${key}`)
  return (insight) => {
    switch (insight.kind) {
      case 'totalRisk':
        return {
          title: t('web_insight_total_risk_title'),
          body: t('web_insight_total_risk_body', money(insight.risk), percent(insight.share), percent(limits.totalRiskWarning)),
        }
      case 'margin':
        return { title: t('web_insight_margin_title'), body: t('web_insight_margin_body', percent(insight.share)) }
      case 'tradeRisk':
      case 'riskOutlier':
      case 'lowRewardToRisk':
        // Listed under their trade (`useTradeInsightText`); here only for completeness.
        return { title: tradeTitle(insight.trade), body: tradeLine(insight).title }
      case 'noTakeProfit':
        return { title: t('web_insight_no_take_profit_title'), body: plural('web_insight_no_take_profit_body', insight.trades.length, trades(insight.trades)) }
      case 'concentration':
        return {
          title: t('web_insight_concentration_title'),
          body: t('web_insight_concentration_body', symbols(insight.trades), percent(insight.share)),
        }
      case 'offsetting':
        return { title: t('web_insight_offsetting_title'), body: t('web_insight_offsetting_body', group(insight.group), trades(insight.trades)) }
      case 'expiring':
        if (insight.daysLeft == null) return { title: t('web_insight_expired_title'), body: t('web_insight_expired_body', insight.symbol) }
        return {
          title: t('web_insight_expiring_title'),
          body: insight.daysLeft === 0
            ? t('web_insight_expiring_today', insight.symbol)
            : plural('web_insight_expiring_body', insight.daysLeft, insight.symbol),
        }
    }
  }
}

/** The settings dialog's fields, in groups: the key, its label and the unit beside the value. */
const SETTINGS: readonly { title: string; fields: readonly { key: InsightThresholdKey; label: string; unit: 'percent' | 'times' | 'ratio' | 'days' }[] }[] = [
  {
    title: 'web_insight_settings_deposit',
    fields: [
      { key: 'tradeRisk', label: 'web_insight_settings_trade_risk', unit: 'percent' },
      { key: 'totalRiskWarning', label: 'web_insight_settings_total_warning', unit: 'percent' },
      { key: 'totalRiskCritical', label: 'web_insight_settings_total_critical', unit: 'percent' },
      { key: 'marginWarning', label: 'web_insight_settings_margin_warning', unit: 'percent' },
      { key: 'marginCritical', label: 'web_insight_settings_margin_critical', unit: 'percent' },
    ],
  },
  {
    title: 'web_insight_settings_trades',
    fields: [
      { key: 'outlierTimes', label: 'web_insight_settings_outlier', unit: 'times' },
      { key: 'lowRewardToRisk', label: 'web_insight_settings_reward_to_risk', unit: 'ratio' },
    ],
  },
  {
    title: 'web_insight_settings_instruments',
    fields: [
      { key: 'concentrationShare', label: 'web_insight_settings_concentration', unit: 'percent' },
      { key: 'expiringDays', label: 'web_insight_settings_expiring', unit: 'days' },
    ],
  },
]

const textsOf = (value: InsightThresholds) =>
  Object.fromEntries(InsightThresholds.keys.map((key) => [key, formatDecimal(d(value[key]))])) as Record<InsightThresholdKey, string>

/**
 * The insights' thresholds (product owner, 2026-11-22): every limit as a field, grouped; "Defaults"
 * puts the usual values back. Saved on Done, when every field is valid.
 */
function InsightSettingsDialog({ thresholds, onSave, onClose }: {
  thresholds: InsightThresholds
  onSave: (value: InsightThresholds) => void
  onClose: () => void
}) {
  const { t } = useStrings()
  const [texts, setTexts] = useState(() => textsOf(thresholds))
  const parsed = InsightThresholds.parse(texts)
  const problems = parsed.kind === 'invalid' ? parsed.problems : {}
  const label = (key: InsightThresholdKey) =>
    t(SETTINGS.flatMap((it) => it.fields).find((it) => it.key === key)!.label)
  const error = (key: InsightThresholdKey, problem: InsightThresholdProblem | undefined): string | null => {
    if (!problem) return null
    if (problem.kind === 'notAbove') return t('web_insight_settings_not_above', label(problem.other), texts[problem.other])
    if (key === 'expiringDays') return t('web_insight_settings_whole_days')
    if (key === 'outlierTimes') return t('web_insight_settings_above_one')
    return t('web_insight_settings_positive')
  }
  const done = () => {
    if (parsed.kind !== 'value') return
    onSave(parsed.value)
    onClose()
  }
  const units = {
    percent: '%',
    times: '×',
    ratio: null,
    days: t('web_insight_settings_days_unit'),
  }
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('web_insight_settings_title')}
      actions={
        <>
          <Button variant="text" onClick={() => setTexts(textsOf(InsightThresholds.DEFAULTS))} data-testid="insightSettings.reset">
            {t('web_insight_settings_reset')}
          </Button>
          <Button variant="text" onClick={onClose}>{t('action_cancel')}</Button>
          <Button variant="filled" disabled={parsed.kind !== 'value'} onClick={done} data-testid="insightSettings.done">{t('action_done')}</Button>
        </>
      }
    >
      <div className="insight-settings" data-testid="insightSettings">
        <p className="insight-settings__note muted">{t('web_insight_settings_note')}</p>
        {SETTINGS.map((section) => (
          <fieldset key={section.title} className="insight-settings__group">
            <legend className="insight-settings__legend">{t(section.title)}</legend>
            {section.fields.map(({ key, label: fieldLabel, unit }) => (
              <TextField
                key={key}
                label={t(fieldLabel)}
                value={texts[key]}
                onChange={(value) => setTexts((it) => ({ ...it, [key]: value }))}
                decimal
                onEnter={done}
                suffix={units[unit] && <span className="insight-settings__unit">{units[unit]}</span>}
                error={error(key, problems[key])}
                testId={`insightSettings.${key}`}
              />
            ))}
          </fieldset>
        ))}
      </div>
    </Dialog>
  )
}

/** A trade's entry: the contract and the entry as its title, and a short line per finding. */
function useTradeInsightText(currency: string, limits: InsightThresholds) {
  const { t } = useStrings()
  const familyName = useFamilyDisplayName()
  const money = (value: Decimal) => unbreakable(formatMoney(value, currency))
  const tradeTitle = (trade: TradeEntity) => {
    const entry = unbreakable(formatPrice(trade.entryPrice, trade.minStep.gt(0) ? trade.minStep : ONE))
    const side = t(TradeDirections.of(trade) === 'LONG' ? 'trade_direction_buy' : 'trade_direction_sell')
    return `${familyName(trade.family)} · ${t('web_insight_trade_side', trade.symbol, side, entry)}`
  }
  const tradeLine = (insight: TradeInsight): { title: string; detail: string | null } => {
    switch (insight.kind) {
      case 'tradeRisk':
        return {
          title: t('web_insight_trade_risk_title', percent(limits.tradeRisk)),
          detail: t('web_insight_trade_risk_short', money(TradeFigures.of(insight.trade).risk), percent(insight.share)),
        }
      case 'riskOutlier':
        return {
          title: t('web_insight_outlier_title'),
          detail: t('web_insight_outlier_short', unbreakable(formatDecimal(insight.times.toDecimalPlaces(1))), money(insight.typical)),
        }
      case 'lowRewardToRisk':
        return { title: t('web_insight_low_rr_title'), detail: t('web_insight_low_rr_short', unbreakable(formatRewardToRisk(insight.ratio))) }
      case 'noTakeProfit':
        return { title: t('web_insight_no_take_profit_title'), detail: t('web_insight_no_take_profit_short') }
    }
  }
  return { tradeTitle, tradeLine }
}

