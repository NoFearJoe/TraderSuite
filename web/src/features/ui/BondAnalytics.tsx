/**
 * A portfolio's analytics (web, product owner 2026-12-06): the summary (value, yield, duration),
 * the structure (issuer type, currency, coupon type), issuers and concentration, redemptions by year,
 * the risk/yield map against the government curve, scenarios (rates move, an issuer defaults), the
 * monthly income goal and taxes (account type + ЛДВ). Everything is computed in the browser from the
 * positions' schedules and the exchange's prices (`BondAnalyticsViewModel`).
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router'
import { Info, RefreshCw, TriangleAlert } from 'lucide-react'
import { Temporal } from 'temporal-polyfill'
import type { BreakdownSlice, RiskPoint, YearAmount } from '../../core/bonds/PortfolioAnalytics'
import { TAX_ACCOUNTS, TAX_RATES, type TaxAccount } from '../../core/bonds/PortfolioTax'
import { type Decimal, toModelDecimal } from '../../core/decimal'
import type { CurvePoint } from '../../core/bonds/PortfolioAnalytics'
import { ExchangeID } from '../../exchange/ExchangeTypes'
import { Banner, EmptyState, IconButton, Page, PageHeader, Section, Segmented, SelectChip, Spinner, TextField } from '../../ui/components'
import { useObservable } from '../../ui/Observable'
import { useStrings } from '../../ui/strings'
import { BondAnalyticsViewModel, RECOVERY_PRESETS, type AnalyticsReport } from '../BondAnalytics'
import { useEnvironment } from '../EnvironmentContext'
import {
  formatDate, formatDecimal, formatMoney, formatMonthYear, formatPlainDate, formatSignedMoney, formattingLocale,
} from '../Formatting'
import { useCompactMoney, useResolve } from './Common'
import { bondsPath, useRouteBondsExchange } from './BondCommon'
import { BondHelp } from './BondHelp'
import { pct, years } from './analyticsFormat'
import './BondAnalytics.css'

const MOSCOW = 'Europe/Moscow'

const bp = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${formatDecimal(toModelDecimal(Math.abs(value)))}`

/** `/bonds/analytics?exchange=…&id=<portfolio>` */
export function PortfolioAnalyticsRoute() {
  const [params] = useSearchParams()
  const id = params.get('id') ?? ''
  const exchange = useRouteBondsExchange()
  return exchange && id ? <AnalyticsScreen key={id} id={id} exchange={exchange} /> : null
}

function useAnalyticsModel(id: string): BondAnalyticsViewModel {
  const env = useEnvironment()
  const [model] = useState(() => new BondAnalyticsViewModel({
    portfolioID: id,
    portfolios: env.portfolios,
    bonds: env.bonds,
    ladders: env.ladders,
    strategies: env.bondStrategies,
    registry: env.registry,
    preferences: env.preferences,
  }))
  return useObservable(model)
}

function AnalyticsScreen({ id, exchange }: { id: string; exchange: ExchangeID }) {
  const { t } = useStrings()
  const resolve = useResolve()
  const model = useAnalyticsModel(id)
  useEffect(() => { void model.load() }, [model])
  const portfolio = model.base.portfolio
  // Recomputed on every change of the model (prices, settings, dates): cheap next to the network.
  const report = model.isLoaded && portfolio ? model.report() : null
  return (
    <Page className="analytics">
      <PageHeader
        back={bondsPath(exchange, 'portfolio', { id })}
        backAlways
        title={t('web_analytics_title')}
        subtitle={portfolio?.name}
        actions={
          <>
            <IconButton label={t('action_retry')} onClick={() => void model.load()} disabled={model.isLoading}>
              <RefreshCw size={20} className={model.isLoading ? 'spin' : undefined} />
            </IconButton>
            <BondHelp kind="analytics" />
          </>
        }
      />
      {model.errorMessage && <Banner>{resolve(model.errorMessage)}</Banner>}
      {model.base.isMissing ? (
        <EmptyState title={t('web_not_found')} />
      ) : !report ? (
        <div className="muted">{t('portfolio_loading')}<Spinner /></div>
      ) : report.metrics.length === 0 ? (
        <EmptyState title={t('web_analytics_empty_title')} description={t('web_analytics_empty_description')} />
      ) : (
        <AnalyticsBody model={model} report={report} exchange={exchange} />
      )}
    </Page>
  )
}

function AnalyticsBody({ model, report, exchange }: { model: BondAnalyticsViewModel; report: AnalyticsReport; exchange: ExchangeID }) {
  const { t } = useStrings()
  const currency = ExchangeID.info(exchange).currencyCode
  return (
    <div className="analytics__body">
      {report.missing.length > 0 && (
        <Banner tone="info">{t('web_analytics_missing', report.missing.join(', '))}</Banner>
      )}
      <SummarySection report={report} currency={currency} />
      <StructureSection report={report} />
      <IssuersSection report={report} />
      <RedemptionsSection rows={report.redemptions} currency={currency} />
      <RiskMapSection points={report.riskPoints} curve={model.curve?.points ?? null} curveDate={model.curve?.date ?? null} />
      <ScenariosSection model={model} report={report} currency={currency} />
      <IncomeGoalSection model={model} report={report} currency={currency} />
      <TaxSection model={model} report={report} currency={currency} />
    </div>
  )
}

/** A figure tile: label, value, an optional line under it. */
export function Stat({ label, value, sub, tone, testId }: {
  label: string
  value: ReactNode
  sub?: ReactNode
  tone?: 'buy' | 'sell' | 'warning'
  testId?: string
}) {
  return (
    <div className="ba-stat" data-testid={testId}>
      <span className="ba-stat__label">{label}</span>
      <span className={`ba-stat__value${tone ? ` ${tone}` : ''}`}>{value}</span>
      {sub != null && sub !== '' && <span className="ba-stat__sub">{sub}</span>}
    </div>
  )
}

function SummarySection({ report, currency }: { report: AnalyticsReport; currency: string }) {
  const { t } = useStrings()
  const s = report.summary
  const money = (amount: Decimal) => formatMoney(amount, currency)
  const approx = s.isEstimated ? '≈ ' : ''
  const shares = [
    s.floatingShare > 0 && t('web_analytics_share_floating', pct(s.floatingShare)),
    s.offerShare > 0 && t('web_analytics_share_offer', pct(s.offerShare)),
    s.amortizingShare > 0 && t('web_analytics_share_amortizing', pct(s.amortizingShare)),
  ].filter(Boolean).join(' · ')
  const unpriced = report.metrics.filter((m) => m.priceSource !== 'MARKET').length
  return (
    <Section title={t('portfolio_section_summary')} testId="analytics.summary" footer={t('web_analytics_summary_footer')}>
      <div className="ba-stats">
        <Stat label={t('web_analytics_value')} value={approx + money(s.value)}
          sub={unpriced > 0 ? t('web_analytics_value_unpriced', unpriced) : null} testId="analytics.value" />
        {s.cost && (
          <Stat
            label={t('web_analytics_cost')}
            value={money(s.cost)}
            sub={s.unrealizedGain ? t('web_analytics_gain', formatSignedMoney(s.unrealizedGain, currency)) : null}
          />
        )}
        <Stat label={t('web_analytics_yield')} value={`≈ ${pct(s.yield)}`} sub={t('web_analytics_yield_sub')} testId="analytics.yield" />
        <Stat label={t('web_analytics_current_yield')} value={`≈ ${pct(s.currentYield)}`} sub={t('web_analytics_current_yield_sub')} />
        <Stat
          label={t('web_analytics_duration')}
          value={t('web_analytics_years', years(s.macaulayYears))}
          sub={s.modifiedDuration != null ? t('web_analytics_modified_duration', formatDecimal(toModelDecimal(Math.round(s.modifiedDuration * 100) / 100))) : null}
          testId="analytics.duration"
        />
        <Stat label={t('web_analytics_term')} value={t('web_analytics_years', years(s.yearsToRedemption))} sub={shares || null} />
      </div>
    </Section>
  )
}

const CATEGORY_KEYS: Record<string, string> = {
  government: 'web_analytics_category_government',
  regional: 'web_analytics_category_regional',
  corporate: 'web_analytics_category_corporate',
  '': 'web_analytics_category_unknown',
}
const COUPON_KEYS: Record<string, string> = {
  fixed: 'web_analytics_coupon_fixed',
  floating: 'web_analytics_coupon_floating',
  unknown: 'web_analytics_coupon_unknown',
}

function StructureSection({ report }: { report: AnalyticsReport }) {
  const { t } = useStrings()
  return (
    <Section title={t('web_analytics_structure')} testId="analytics.structure">
      <div className="ba-breakdowns">
        <Breakdown title={t('web_analytics_by_category')} slices={report.categories} label={(s) => t(CATEGORY_KEYS[s.key] ?? CATEGORY_KEYS[''])} />
        <Breakdown title={t('web_analytics_by_currency')} slices={report.currencies} label={(s) => s.key} />
        <Breakdown title={t('web_analytics_by_coupon')} slices={report.couponTypes} label={(s) => t(COUPON_KEYS[s.key] ?? COUPON_KEYS.unknown)} />
      </div>
    </Section>
  )
}

/** A stacked bar with its legend: one colour per slice, in order. */
function Breakdown({ title, slices, label }: { title: string; slices: readonly BreakdownSlice[]; label: (slice: BreakdownSlice) => string }) {
  return (
    <div className="ba-breakdown">
      <div className="ba-breakdown__title">{title}</div>
      <div className="ba-bar" role="img" aria-label={slices.map((s) => `${label(s)} ${pct(s.share)}`).join(', ')}>
        {slices.map((s, i) => (
          <span key={s.key} className={`ba-bar__part ba-c${i % 6}`} style={{ width: `${s.share * 100}%` }} title={`${label(s)}: ${pct(s.share)}`} />
        ))}
      </div>
      <ul className="ba-legend">
        {slices.map((s, i) => (
          <li key={s.key}>
            <span className={`ba-dot ba-c${i % 6}`} aria-hidden="true" />
            <span className="ba-legend__label">{label(s)}</span>
            <span className="ba-legend__value">{pct(s.share)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function IssuersSection({ report }: { report: AnalyticsReport }) {
  const { t, plural } = useStrings()
  const c = report.concentration
  const names = new Map(c.issuers.map((s) => [s.key, s.label]))
  return (
    <Section title={t('web_analytics_issuers')} testId="analytics.issuers" footer={t('web_analytics_issuers_footer', pct(c.warnAbove))}>
      <div className="ba-stats">
        <Stat label={t('web_analytics_issuer_count')} value={String(c.issuers.length)} />
        <Stat label={t('web_analytics_top_issuer')} value={pct(c.topShare)} sub={c.issuers[0]?.label} tone={c.overweight.length > 0 ? 'warning' : undefined} />
        <Stat label={t('web_analytics_top5')} value={pct(c.top5Share)} />
        <Stat
          label={t('web_analytics_effective')}
          value={formatDecimal(toModelDecimal(Math.round(c.effectiveIssuers * 10) / 10))}
          sub={t('web_analytics_effective_sub')}
        />
      </div>
      {c.overweight.map((key) => (
        <p key={key} className="warning-label ba-warning">
          <TriangleAlert size={16} /> {t('web_analytics_overweight', names.get(key) ?? key, pct(c.issuers.find((s) => s.key === key)?.share ?? 0))}
        </p>
      ))}
      <ul className="ba-issuers">
        {c.issuers.map((s) => (
          <li key={s.key} className="ba-issuer">
            <div className="ba-issuer__head">
              <span className="ba-issuer__name">{s.label}</span>
              <span className="ba-issuer__share">{pct(s.share)}</span>
            </div>
            <div className="ba-meter"><span className={`ba-meter__fill${c.overweight.includes(s.key) ? ' ba-meter__fill--warn' : ''}`} style={{ width: `${s.share * 100}%` }} /></div>
            <div className="muted bsmall">
              {s.isGovernment ? `${t('web_analytics_category_government')} · ` : ''}{plural('web_analytics_bonds_count', s.symbols.length)}
            </div>
          </li>
        ))}
      </ul>
    </Section>
  )
}

function RedemptionsSection({ rows, currency }: { rows: readonly YearAmount[]; currency: string }) {
  const { t } = useStrings()
  const compact = useCompactMoney()
  const [hover, setHover] = useState<number | null>(null)
  if (rows.length === 0) return null
  const max = rows.reduce((m, r) => Math.max(m, r.amount.toNumber()), 0)
  const barWidth = 44
  const gap = 12
  const height = 150
  const width = rows.length * (barWidth + gap)
  const shown = hover != null ? rows[hover] : null
  return (
    <Section title={t('web_analytics_redemptions')} testId="analytics.redemptions" footer={t('web_analytics_redemptions_footer')}>
      <div className="ba-chart-scroll">
        <svg className="ba-years" viewBox={`0 0 ${width} ${height + 36}`} width={width} height={height + 36} role="img"
          aria-label={rows.map((r) => `${r.year}: ${formatMoney(r.amount, currency)}`).join(', ')} onMouseLeave={() => setHover(null)}>
          {rows.map((r, i) => {
            const h = max > 0 ? Math.max(2, (r.amount.toNumber() / max) * (height - 18)) : 2
            const x = i * (barWidth + gap)
            return (
              <g key={r.year} onMouseEnter={() => setHover(i)} onClick={() => setHover(i)}>
                <rect x={x} y={0} width={barWidth + gap} height={height + 36} fill="transparent" />
                <rect className={`ba-years__bar${hover === i ? ' ba-years__bar--on' : ''}`} x={x} y={height - h} width={barWidth} height={h} rx={4} />
                <text className="ba-axis" x={x + barWidth / 2} y={height - h - 4} textAnchor="middle">{compact(r.amount)}</text>
                <text className="ba-axis" x={x + barWidth / 2} y={height + 16} textAnchor="middle">{r.year}</text>
              </g>
            )
          })}
        </svg>
      </div>
      {shown && (
        <p className="bsmall ba-hover-note">
          <b>{shown.year}</b> · {formatMoney(shown.amount, currency)} · {shown.names.join(', ')}
        </p>
      )}
    </Section>
  )
}

/** Duration (x) against yield (y); the dot's area follows its share; the curve as a line. */
function RiskMapSection({ points, curve, curveDate }: { points: readonly RiskPoint[]; curve: readonly CurvePoint[] | null; curveDate: Temporal.PlainDate | null }) {
  const { t } = useStrings()
  const [hover, setHover] = useState<string | null>(null)
  if (points.length === 0) return null
  const width = 640
  const height = 300
  const pad = { left: 44, right: 16, top: 12, bottom: 32 }
  const maxYears = Math.max(1, ...points.map((p) => p.years)) * 1.1
  const curveIn = (curve ?? []).filter((p) => p.years <= maxYears)
  const ys = [...points.map((p) => p.yieldPercent), ...curveIn.map((p) => p.yieldPercent)]
  const minY = Math.floor(Math.min(...ys) - 1)
  const maxY = Math.ceil(Math.max(...ys) + 1)
  const x = (v: number) => pad.left + (v / maxYears) * (width - pad.left - pad.right)
  const y = (v: number) => pad.top + (1 - (v - minY) / (maxY - minY || 1)) * (height - pad.top - pad.bottom)
  const xTicks = niceTicks(0, maxYears, 5)
  const yTicks = niceTicks(minY, maxY, 5)
  const shown = points.find((p) => p.symbol === hover) ?? null
  const curvePath = curveIn.length > 1 ? curveIn.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p.years).toFixed(1)},${y(p.yieldPercent).toFixed(1)}`).join(' ') : null
  return (
    <Section
      title={t('web_analytics_risk_map')}
      testId="analytics.riskMap"
      footer={curve ? t('web_analytics_risk_map_footer_curve', curveDate ? formatPlainDate(curveDate) : '—') : t('web_analytics_risk_map_footer')}
    >
      <div className="ba-chart">
        <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={t('web_analytics_risk_map')} onMouseLeave={() => setHover(null)}>
          {yTicks.map((v) => (
            <g key={`y${v}`}>
              <line className="ba-grid" x1={pad.left} x2={width - pad.right} y1={y(v)} y2={y(v)} />
              <text className="ba-axis" x={pad.left - 6} y={y(v) + 4} textAnchor="end">{formatDecimal(toModelDecimal(v))} %</text>
            </g>
          ))}
          {xTicks.map((v) => (
            <text key={`x${v}`} className="ba-axis" x={x(v)} y={height - 10} textAnchor="middle">{formatDecimal(toModelDecimal(v))}</text>
          ))}
          {curvePath && <path className="ba-curve" d={curvePath} />}
          {points.map((p) => (
            <circle
              key={p.symbol}
              className={`ba-point${p.spreadBp != null && p.spreadBp < 0 ? ' ba-point--below' : ''}${hover === p.symbol ? ' ba-point--on' : ''}`}
              cx={x(p.years)}
              cy={y(p.yieldPercent)}
              r={5 + Math.sqrt(p.share) * 14}
              onMouseEnter={() => setHover(p.symbol)}
              onClick={() => setHover(p.symbol)}
            >
              <title>{p.name}</title>
            </circle>
          ))}
        </svg>
        <div className="ba-chart__axis-title">{t('web_analytics_axis_duration')}</div>
      </div>
      {shown && (
        <p className="bsmall ba-hover-note">
          <b>{shown.name}</b> · {t('web_analytics_yield')} {shown.isEstimated ? '≈ ' : ''}{formatDecimal(toModelDecimal(Math.round(shown.yieldPercent * 100) / 100))} %
          {' · '}{t('web_analytics_duration')} {t('web_analytics_years', years(shown.years))}
          {shown.spreadBp != null && <> · {t('web_analytics_spread', bp(shown.spreadBp))}</>}
        </p>
      )}
      <div className="bwide table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>{t('web_bonds_column_bond')}</th>
              <th className="num">{t('web_analytics_yield')}</th>
              <th className="num">{t('web_analytics_duration')}</th>
              {curve && <th className="num">{t('web_analytics_spread_column')}</th>}
              <th className="num">{t('web_analytics_share_column')}</th>
            </tr>
          </thead>
          <tbody>
            {[...points].sort((a, b) => b.yieldPercent - a.yieldPercent).map((p) => (
              <tr key={p.symbol} onMouseEnter={() => setHover(p.symbol)}>
                <td>{p.name}</td>
                <td className="num">{p.isEstimated ? '≈ ' : ''}{formatDecimal(toModelDecimal(Math.round(p.yieldPercent * 100) / 100))} %</td>
                <td className="num">{years(p.years)}</td>
                {curve && <td className="num">{p.spreadBp != null ? bp(p.spreadBp) : '—'}</td>}
                <td className="num">{pct(p.share)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  )
}

/** Round tick values covering [from, to]. */
function niceTicks(from: number, to: number, count: number): number[] {
  const span = to - from
  if (!(span > 0)) return [from]
  const raw = span / count
  const magnitude = Math.pow(10, Math.floor(Math.log10(raw)))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => s >= raw) ?? raw
  const ticks: number[] = []
  for (let v = Math.ceil(from / step) * step; v <= to + 1e-9; v += step) ticks.push(Math.round(v * 1000) / 1000)
  return ticks
}

function ScenariosSection({ model, report, currency }: { model: BondAnalyticsViewModel; report: AnalyticsReport; currency: string }) {
  const { t } = useStrings()
  const scenario = model.defaultScenario(report)
  const issuer = model.scenarioIssuer(report)
  const money = (amount: Decimal) => formatMoney(amount, currency)
  return (
    <Section title={t('web_analytics_scenarios')} testId="analytics.scenarios">
      <div className="ba-scenarios">
        <div>
          <h3 className="ba-subtitle">{t('web_analytics_rates_title')}</h3>
          <table className="table ba-shock" data-testid="analytics.rateShock">
            <thead>
              <tr>
                <th>{t('web_analytics_rates_move')}</th>
                <th className="num">{t('web_analytics_rates_change')}</th>
                <th className="num">%</th>
              </tr>
            </thead>
            <tbody>
              {report.rateShock.map((row) => (
                <tr key={row.shiftBp}>
                  <td>{t('web_analytics_rates_shift', `${row.shiftBp > 0 ? '+' : '−'}${formatDecimal(toModelDecimal(Math.abs(row.shiftBp) / 100))}`)}</td>
                  <td className={`num ${row.change.gt(0) ? 'buy' : row.change.lt(0) ? 'sell' : ''}`}>≈ {formatSignedMoney(row.change, currency)}</td>
                  <td className={`num ${row.change.gt(0) ? 'buy' : row.change.lt(0) ? 'sell' : ''}`}>{row.changeShare >= 0 ? '+' : '−'}{pct(Math.abs(row.changeShare))}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="section__footer">{t('web_analytics_rates_footer')}</p>
        </div>
        <div data-testid="analytics.default">
          <h3 className="ba-subtitle">{t('web_analytics_default_title')}</h3>
          <div className="ba-controls">
            {issuer && (
              <SelectChip
                label={t('web_analytics_default_issuer')}
                value={issuer}
                options={report.concentration.issuers.map((s) => ({ value: s.key, label: s.label }))}
                onChange={(key) => model.setDefaultIssuer(key)}
              />
            )}
            <Segmented<string>
              label={t('web_analytics_default_recovery')}
              value={String(model.recovery)}
              onChange={(value) => model.setRecovery(Number(value))}
              options={RECOVERY_PRESETS.map((r) => ({ value: String(r), label: t('web_analytics_default_recovery_option', pct(r)) }))}
            />
          </div>
          {scenario && (
            <div className="ba-stats">
              <Stat label={t('web_analytics_default_exposure')} value={money(scenario.exposure)} sub={pct(scenario.exposureShare)} />
              <Stat label={t('web_analytics_default_loss')} value={`≈ ${money(scenario.loss)}`} sub={t('web_analytics_default_loss_sub', pct(scenario.lossShare))} tone={scenario.loss.gt(0) ? 'sell' : undefined} />
              <Stat label={t('web_analytics_default_payments')} value={money(scenario.paymentsAfter)} sub={t('web_analytics_default_payments_sub', money(scenario.paymentsBefore))} />
            </div>
          )}
          <p className="section__footer">{t('web_analytics_default_footer')}</p>
        </div>
      </div>
    </Section>
  )
}

function IncomeGoalSection({ model, report, currency }: { model: BondAnalyticsViewModel; report: AnalyticsReport; currency: string }) {
  const { t } = useStrings()
  const compact = useCompactMoney()
  const goal = model.incomeGoal(report)
  const money = (amount: Decimal) => formatMoney(amount, currency)
  const max = goal ? Math.max(goal.target.toNumber(), ...goal.months.map((m) => m.income.toNumber())) : 0
  return (
    <Section title={t('web_analytics_goal_title')} testId="analytics.goal" footer={t('web_analytics_goal_footer')}>
      <div className="ba-goal-input">
        <TextField
          label={t('web_analytics_goal_field', currency)}
          value={model.settings.goalText}
          onChange={(text) => model.updateSettings({ goalText: text })}
          decimal
          testId="analytics.goal.input"
        />
      </div>
      {goal && (
        <>
          <div className="ba-stats">
            <Stat label={t('web_analytics_goal_average')} value={`${goal.months.some((m) => m.isEstimated) ? '≈ ' : ''}${money(goal.averageMonthly)}`}
              sub={t('web_analytics_goal_progress', pct(Math.min(goal.progress, 9.99)))} tone={goal.shortfall.isZero() ? 'buy' : undefined} testId="analytics.goal.average" />
            {!goal.shortfall.isZero() && <Stat label={t('web_analytics_goal_shortfall')} value={money(goal.shortfall)} />}
            {!goal.shortfall.isZero() && (
              <Stat label={t('web_analytics_goal_capital')} value={goal.extraCapital ? `≈ ${money(goal.extraCapital)}` : '—'}
                sub={t('web_analytics_goal_capital_sub', pct(report.summary.currentYield))} testId="analytics.goal.capital" />
            )}
            <Stat label={t('web_analytics_goal_months_below')} value={`${goal.monthsBelowGoal} / 12`} />
          </div>
          <div className="ba-months" role="img" aria-label={goal.months.map((m) => `${m.month.toString()}: ${money(m.income)}`).join(', ')}>
            {goal.months.map((m) => (
              <div key={m.month.toString()} className="ba-month" title={`${formatMonthYear(m.month)}: ${money(m.income)}`}>
                <div className="ba-month__track">
                  <div className="ba-month__target" style={{ bottom: `${(goal.target.toNumber() / (max || 1)) * 100}%` }} />
                  <div className={`ba-month__bar${m.meetsGoal ? ' ba-month__bar--ok' : ''}`} style={{ height: `${(m.income.toNumber() / (max || 1)) * 100}%` }} />
                </div>
                <span className="ba-month__value">{m.income.isZero() ? '0' : compact(m.income)}</span>
                <span className="ba-month__label">{shortMonth(m.month)}</span>
              </div>
            ))}
          </div>
        </>
      )}
    </Section>
  )
}

/** "янв.", "Feb": the month's short name in the UI language. */
function shortMonth(month: Temporal.PlainYearMonth): string {
  return new Intl.DateTimeFormat(formattingLocale(), { month: 'short', timeZone: 'UTC' }).format(Date.UTC(month.year, month.month - 1, 15))
}

const ACCOUNT_KEYS: Record<TaxAccount, string> = {
  BROKERAGE: 'web_analytics_tax_account_brokerage',
  IIS_A: 'web_analytics_tax_account_iis_a',
  IIS_B: 'web_analytics_tax_account_iis_b',
  IIS_3: 'web_analytics_tax_account_iis_3',
}

function TaxSection({ model, report, currency }: { model: BondAnalyticsViewModel; report: AnalyticsReport; currency: string }) {
  const { t } = useStrings()
  const tax = useMemo(() => model.tax(report), [model, report])
  const money = (amount: Decimal) => formatMoney(amount, currency)
  const signed = (amount: Decimal) => formatSignedMoney(amount, currency)
  const account = model.settings.account
  const exempt = account === 'IIS_B' || account === 'IIS_3'
  const names = new Map(report.metrics.map((m) => [m.position.symbol, m.position.name]))
  const editable = model.canEditPositions
  return (
    <Section title={t('web_analytics_tax_title')} testId="analytics.tax" footer={t('web_analytics_tax_footer')}>
      <div className="ba-controls">
        <Segmented<TaxAccount>
          label={t('web_analytics_tax_account')}
          value={account}
          onChange={(value) => model.updateSettings({ account: value })}
          options={TAX_ACCOUNTS.map((a) => ({ value: a, label: t(ACCOUNT_KEYS[a]) }))}
          testIdPrefix="analytics.tax.account."
        />
        {!exempt && (
          <Segmented<(typeof TAX_RATES)[number]>
            label={t('web_analytics_tax_rate')}
            value={model.settings.rate}
            onChange={(value) => model.updateSettings({ rate: value })}
            options={TAX_RATES.map((r) => ({ value: r, label: `${formatDecimal(toModelDecimal(Number(r) * 100))} %` }))}
          />
        )}
      </div>
      <p className="muted bsmall ba-tax-hint"><Info size={14} /> {t(exempt ? 'web_analytics_tax_exempt_hint' : 'web_analytics_tax_rate_hint')}</p>
      <div className="ba-stats">
        <Stat label={t('web_analytics_tax_coupons')} value={money(tax.coupons)} sub={exempt ? t('web_analytics_tax_free') : t('web_analytics_tax_amount', money(tax.couponTax))} />
        <Stat label={t('web_analytics_tax_price_result')} value={signed(tax.priceResult)}
          sub={exempt ? t('web_analytics_tax_free') : tax.priceTax.lt(0) ? t('web_analytics_tax_offset', money(tax.priceTax.abs())) : t('web_analytics_tax_amount', money(tax.priceTax))} />
        <Stat label={t('web_analytics_tax_total')} value={money(tax.totalTax)} tone={tax.totalTax.gt(0) ? 'sell' : undefined} testId="analytics.tax.total" />
        <Stat label={t('web_analytics_tax_net_income')} value={`≈ ${signed(tax.netIncome)}`} sub={t('web_analytics_tax_gross', signed(tax.grossIncome))} />
        <Stat label={t('web_analytics_tax_net_yield')} value={`≈ ${pct(tax.netYield)}`} sub={t('web_analytics_tax_net_yield_sub', pct(report.summary.yield))} testId="analytics.tax.netYield" />
        {tax.ldvSaving.gt(0) && <Stat label={t('web_analytics_tax_ldv_saving')} value={money(tax.ldvSaving)} tone="buy" />}
      </div>
      <div className="table-wrap">
        <table className="table" data-testid="analytics.tax.positions">
          <thead>
            <tr>
              <th>{t('web_bonds_column_bond')}</th>
              <th>{t('web_analytics_tax_bought')}</th>
              {account === 'BROKERAGE' && <th>{t('web_analytics_tax_ldv_from')}</th>}
              <th className="num">{t('web_analytics_tax_price_result')}</th>
            </tr>
          </thead>
          <tbody>
            {tax.positions.map((p) => {
              const m = report.metrics.find((it) => it.position.symbol === p.symbol)
              const bought = m?.position.purchaseDate.toZonedDateTimeISO(MOSCOW).toPlainDate()
              return (
                <tr key={p.symbol}>
                  <td>{names.get(p.symbol)}{p.costIsAssumed && <span className="muted bsmall"> · {t('web_analytics_tax_cost_assumed')}</span>}</td>
                  <td>
                    {editable && bought ? (
                      <input
                        type="date"
                        className="date-input"
                        value={bought.toString()}
                        max={Temporal.Now.plainDateISO(MOSCOW).toString()}
                        aria-label={t('web_analytics_tax_bought')}
                        onChange={(e) => {
                          if (e.target.value) void model.setPurchaseDate(p.symbol, Temporal.PlainDate.from(e.target.value))
                        }}
                      />
                    ) : m ? formatDate(m.position.purchaseDate) : '—'}
                  </td>
                  {account === 'BROKERAGE' && (
                    <td className={p.ldvApplies ? 'buy' : undefined}>
                      {formatDate(p.ldvDate)}{p.ldvApplies ? ` · ${t('web_analytics_tax_ldv_yes')}` : ''}
                    </td>
                  )}
                  <td className="num">{signed(p.priceResult)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </Section>
  )
}
