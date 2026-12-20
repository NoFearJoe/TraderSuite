import { useMemo, useState } from 'react'
import { type Decimal, ONE } from '../../core/decimal'
import type { TradeEntity } from '../../persistence/Entities'
import { Button, Dialog, EmptyState } from '../../ui/components'
import { useStrings } from '../../ui/strings'
import { formatDecimal, formatMoney, formatPrice, formatSignedMoney, formattingLocale } from '../Formatting'
import { type PnLPath, type PnLStep, PnLSimulation } from '../TradeJournal'
import { profitTone } from './Common'

/*
 * The planning's P&L chart (product owner, 2026-11-21): the deposit (Y) trade by trade (X). Every trade
 * ends at its take-profits until its brick is clicked, then at its stop. The bricks are the X axis: one
 * under each point, the ticker and the entry, green for a take-profit, red for a stop.
 */

/** One trade's column: its brick's width plus the gap. */
const SLOT = 112
const HEIGHT = 240
const PAD_TOP = 16
const PAD_BOTTOM = 16
const AXIS_WIDTH = 64

export function PnLDialog({ open, onClose, trades, deposit, currency }: {
  open: boolean
  onClose: () => void
  /** The trades the sums count, in the board's order. */
  trades: readonly TradeEntity[]
  deposit: Decimal | null
  currency: string
}) {
  const { t } = useStrings()
  const [stopped, setStopped] = useState<ReadonlySet<string>>(new Set())
  const path = useMemo(
    () => (deposit == null ? null : PnLSimulation.run(deposit, trades, stopped)),
    [deposit, trades, stopped],
  )
  const toggle = (id: string) => setStopped((it) => {
    const next = new Set(it)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })

  return (
    <Dialog
      open={open}
      onClose={onClose}
      wide
      title={t('web_pnl_title')}
      actions={
        <>
          {path && path.steps.length > 0 && (
            <>
              <Button variant="text" onClick={() => setStopped(new Set())} data-testid="pnl.allTakeProfit">{t('web_pnl_all_take_profit')}</Button>
              <Button variant="text" onClick={() => setStopped(new Set(trades.map((it) => it.id)))} data-testid="pnl.allStop">{t('web_pnl_all_stop')}</Button>
            </>
          )}
          <Button variant="filled" onClick={onClose} data-testid="pnl.close">{t('action_done')}</Button>
        </>
      }
    >
      {path == null && <EmptyState title={t('web_pnl_no_deposit_title')} description={t('web_pnl_no_deposit_description')} />}
      {path && path.steps.length === 0 && <EmptyState title={t('web_pnl_empty_title')} description={t('web_pnl_empty_description')} />}
      {path && path.steps.length > 0 && (
        <div className="pnl" data-testid="pnl">
          <PnLStats path={path} currency={currency} />
          <p className="pnl__hint muted">{t('web_pnl_hint')}</p>
          <PnLChart path={path} currency={currency} onToggle={toggle} />
          {path.withoutTakeProfit > 0 && <p className="pnl__hint muted">{t('web_pnl_without_take_profit')}</p>}
        </div>
      )}
    </Dialog>
  )
}

function PnLStats({ path, currency }: { path: PnLPath; currency: string }) {
  const { t } = useStrings()
  const percent = path.changePercent && `${path.changePercent.gt(0) ? '+' : ''}${formatDecimal(path.changePercent.toDecimalPlaces(2))} %`
  return (
    <div className="trades-stats">
      <Stat label={t('web_pnl_start')} value={formatMoney(path.start, currency)} />
      <Stat label={t('web_pnl_end')} value={formatMoney(path.end, currency)} testId="pnl.end" />
      <Stat label={t('web_pnl_change')} value={formatSignedMoney(path.change, currency)} sub={percent} tone={profitTone(path.change)} testId="pnl.change" />
      <Stat label={t('web_pnl_outcomes')} value={t('web_pnl_outcomes_value', path.takeProfitCount, path.stopLossCount)} />
    </div>
  )
}

function Stat({ label, value, sub, tone, testId }: { label: string; value: string; sub?: string | null; tone?: 'buy' | 'sell'; testId?: string }) {
  return (
    <div className="trades-stat" data-testid={testId}>
      <span className="trades-stat__label">{label}</span>
      <span className={tone ? `trades-stat__value ${tone}` : 'trades-stat__value'}>{value}</span>
      {sub && <span className="trades-stat__sub">{sub}</span>}
    </div>
  )
}

/** Clean ticks over [low, high]: 1, 2 or 5 × a power of ten, about [count] of them. */
function niceTicks(low: number, high: number, count = 4): number[] {
  if (high <= low) {
    const pad = Math.max(Math.abs(high) * 0.01, 1)
    low -= pad
    high += pad
  }
  const raw = (high - low) / count
  const power = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 5, 10].map((it) => it * power).find((it) => it >= raw) ?? raw
  const ticks: number[] = []
  for (let value = Math.floor(low / step) * step; value <= high + step * 1e-9; value += step) ticks.push(value)
  if (ticks[ticks.length - 1] < high) ticks.push(ticks[ticks.length - 1] + step)
  return ticks
}

const compact = (value: number) =>
  new Intl.NumberFormat(formattingLocale(), { notation: 'compact', maximumFractionDigits: 2 }).format(value)

/**
 * The deposit line over the trades: a point per trade (green at a take-profit, red at a stop), the
 * start's level as a reference, and the bricks under the points. Scrolls sideways past the pane.
 */
function PnLChart({ path, currency, onToggle }: { path: PnLPath; currency: string; onToggle: (id: string) => void }) {
  const { t } = useStrings()
  const [hover, setHover] = useState<number | null>(null)
  const ticks = niceTicks(path.low.toNumber(), path.high.toNumber())
  const min = ticks[0]
  const max = ticks[ticks.length - 1]
  const y = (value: number) => PAD_TOP + (HEIGHT - PAD_TOP - PAD_BOTTOM) * (1 - (value - min) / (max - min))
  const x = (index: number) => SLOT / 2 + index * SLOT
  const values = [path.start, ...path.steps.map((it) => it.deposit)].map((it) => it.toNumber())
  const width = SLOT * values.length
  const points = values.map((value, index) => `${x(index)},${y(value)}`).join(' ')
  const hovered = hover == null ? null : hover === 0 ? null : path.steps[hover - 1]

  return (
    <div className="pnl-chart">
      <svg className="pnl-chart__axis" width={AXIS_WIDTH} height={HEIGHT} aria-hidden>
        {ticks.map((tick) => (
          <text key={tick} x={AXIS_WIDTH - 8} y={y(tick)} textAnchor="end" dominantBaseline="middle">{compact(tick)}</text>
        ))}
      </svg>
      <div className="pnl-chart__scroll">
        <div className="pnl-chart__plot" style={{ width }}>
          <svg width={width} height={HEIGHT} role="img" aria-label={t('web_pnl_chart_label', formatMoney(path.start, currency), formatMoney(path.end, currency))}>
            {ticks.map((tick) => <line key={tick} className="pnl-chart__grid" x1={0} x2={width} y1={y(tick)} y2={y(tick)} />)}
            <line className="pnl-chart__start" x1={0} x2={width} y1={y(values[0])} y2={y(values[0])} />
            <polyline className="pnl-chart__line" points={points} />
            {values.map((value, index) => {
              const step = index === 0 ? null : path.steps[index - 1]
              const tone = step == null ? 'start' : step.outcome === 'takeProfit' ? 'buy' : 'sell'
              return (
                <g key={index}>
                  <rect
                    className="pnl-chart__hit"
                    x={x(index) - SLOT / 2}
                    y={0}
                    width={SLOT}
                    height={HEIGHT}
                    onMouseEnter={() => setHover(index)}
                    onMouseLeave={() => setHover(null)}
                  />
                  <circle className={`pnl-chart__dot pnl-chart__dot--${tone}`} cx={x(index)} cy={y(value)} r={hover === index ? 7 : 5} />
                </g>
              )
            })}
          </svg>
          {hover != null && (
            <PnLTooltip
              step={hovered}
              start={path.start}
              currency={currency}
              left={x(hover)}
              top={y(values[hover])}
              alignRight={hover > 0 && hover === values.length - 1 && values.length > 2}
            />
          )}
          <div className="pnl-bricks">
            <div className="pnl-brick pnl-brick--start" style={{ width: SLOT - 8 }}>
              <span className="pnl-brick__symbol">{t('web_pnl_start_brick')}</span>
              <span className="pnl-brick__price">{compact(path.start.toNumber())}</span>
            </div>
            {path.steps.map((step, index) => (
              <Brick key={step.trade.id} step={step} onToggle={() => onToggle(step.trade.id)} onHover={(on) => setHover(on ? index + 1 : null)} />
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

/** A trade under its point: the ticker and the entry; a click flips it between take-profit and stop. */
function Brick({ step, onToggle, onHover }: { step: PnLStep; onToggle: () => void; onHover: (on: boolean) => void }) {
  const { t } = useStrings()
  const trade = step.trade
  const tick = trade.minStep.gt(0) ? trade.minStep : ONE
  const outcome = t(step.outcome === 'takeProfit' ? 'web_pnl_outcome_take_profit' : 'web_pnl_outcome_stop')
  return (
    <button
      type="button"
      className={`pnl-brick pnl-brick--${step.outcome === 'takeProfit' ? 'buy' : 'sell'}`}
      style={{ width: SLOT - 8 }}
      aria-pressed={step.outcome === 'stopLoss'}
      aria-label={`${trade.symbol} ${formatPrice(trade.entryPrice, tick)}: ${outcome}`}
      title={t('web_pnl_brick_hint')}
      onClick={onToggle}
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
      onFocus={() => onHover(true)}
      onBlur={() => onHover(false)}
      data-testid="pnl.brick"
      data-outcome={step.outcome}
    >
      <span className="pnl-brick__symbol">{trade.symbol}</span>
      <span className="pnl-brick__price">{formatPrice(trade.entryPrice, tick)}</span>
    </button>
  )
}

function PnLTooltip({ step, start, currency, left, top, alignRight }: {
  step: PnLStep | null
  start: Decimal
  currency: string
  left: number
  top: number
  alignRight: boolean
}) {
  const { t } = useStrings()
  return (
    <div className={alignRight ? 'pnl-tooltip pnl-tooltip--left' : 'pnl-tooltip'} style={{ left, top }} role="status">
      {step == null
        ? <span>{t('web_pnl_start')}: <strong>{formatMoney(start, currency)}</strong></span>
        : (
          <>
            <strong>{step.trade.symbol} · {t(step.outcome === 'takeProfit' ? 'web_pnl_outcome_take_profit' : 'web_pnl_outcome_stop')}</strong>
            <span className={profitTone(step.change)}>{formatSignedMoney(step.change, currency)}</span>
            <span>{t('web_pnl_deposit_after', formatMoney(step.deposit, currency))}</span>
          </>
        )}
    </div>
  )
}
