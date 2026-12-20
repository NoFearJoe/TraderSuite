/**
 * The strategy editor (Android `ui/OptionStrategies.kt`): legs from the underlying's chain (one series
 * per strategy), the exact expiration payoff as an SVG chart with a hover crosshair, and a what-if.
 * Every edit is saved as it happens.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { Minus, Pencil, Plus, Trash2 } from 'lucide-react'
import { Temporal } from 'temporal-polyfill'
import { type Decimal, ONE, ZERO } from '../../core/decimal'
import type { OptionType } from '../../core/options/OptionInstrument'
import type { PayoffBound } from '../../core/options/OptionPayoff'
import type { OptionSummary } from '../../exchange/Capabilities'
import { ExchangeID } from '../../exchange/ExchangeTypes'
import type { OptionStrategyEntity } from '../../persistence/Entities'
import {
  Button, ConfirmDialog, Dialog, EmptyState, IconButton, List, ListRow, Page, PageHeader, ResultRow, Section,
  Segmented, SelectChip, Spinner, TextField,
} from '../../ui/components'
import { useObservable } from '../../ui/Observable'
import { useStrings } from '../../ui/strings'
import { useEnvironment } from '../EnvironmentContext'
import { formatDate, formatDecimal, formatMoney, formatPrice, formatStrike, parseDecimal, significantScale } from '../Formatting'
import {
  OptionStrategyEditorViewModel, STRATEGY_TEMPLATES, displayCode, type StrategyAnalysis, type StrategyLeg,
  type StrategyTemplate,
} from '../Options'
import { signedText } from './OptionCard'
import { profitTone, useResolve } from './Common'
import { ActionMenu, centerInScroller, optionsPath, steppedText, useChain, useOptionsExchange } from './Options'
import { OptionsHelp } from './OptionTutorials'

const TEMPLATE_TITLES: Record<StrategyTemplate, string> = {
  BULL_SPREAD: 'option_template_bull_spread',
  STRADDLE: 'option_template_straddle',
  STRANGLE: 'option_template_strangle',
  IRON_CONDOR: 'option_template_iron_condor',
  COVERED_CALL: 'option_template_covered_call',
}

export function OptionStrategyEditorScreen() {
  const exchange = useOptionsExchange()
  const [params] = useSearchParams()
  const id = params.get('id') ?? ''
  if (!exchange) return null
  return <EditorLoader key={id} exchange={exchange} id={id} />
}

function EditorLoader({ exchange, id }: { exchange: ExchangeID; id: string }) {
  const env = useEnvironment()
  const { t } = useStrings()
  const navigate = useNavigate()
  const [entity, setEntity] = useState<OptionStrategyEntity | null | undefined>(undefined)
  useEffect(() => {
    let live = true
    env.optionStrategies.all(ExchangeID.info(exchange).rawValue).then((all) => {
      if (live) setEntity(all.find((it) => it.id === id) ?? null)
    })
    return () => { live = false }
  }, [env, exchange, id])
  const chain = useChain(exchange, entity?.underlyingFamily ?? '')

  useEffect(() => {
    if (entity === null) navigate(optionsPath(exchange), { replace: true })
  }, [entity, exchange, navigate])

  if (!entity || chain == null) {
    return (
      <Page className="opt-detail">
        <PageHeader title={entity?.name ?? ''} back={optionsPath(exchange)} backAlways />
        <div className="opt-loading"><Spinner label={t('options_loading')} /><span>{t('options_loading')}</span></div>
      </Page>
    )
  }
  return <EditorContent entity={entity} chain={chain} exchange={exchange} />
}

function EditorContent({ entity, chain, exchange }: { entity: OptionStrategyEntity; chain: OptionSummary[]; exchange: ExchangeID }) {
  const env = useEnvironment()
  const { t } = useStrings()
  const [model] = useState(() => new OptionStrategyEditorViewModel({ entity, store: env.optionStrategies, chain }))
  useObservable(model)
  const [renaming, setRenaming] = useState(false)
  const [picking, setPicking] = useState(false)
  const [pendingTemplate, setPendingTemplate] = useState<StrategyTemplate | null>(null)
  const [needsPrice, setNeedsPrice] = useState(false)
  const zone = ExchangeID.info(exchange).zone

  useEffect(() => {
    const provider = env.registry.optionChainProvider(exchange)
    if (provider) model.autoFillFuturesPrice(provider)
  }, [env, exchange, model])

  const apply = async (template: StrategyTemplate) => setNeedsPrice(!(await model.applyTemplate(template)))
  const analysis = model.analysis
  const days = model.daysToExpiry

  return (
    <Page className="opt-detail">
      <PageHeader
        title={model.name}
        subtitle={displayCode(entity.underlyingFamily)}
        // Back to the chain (`/options` reopens the last underlying).
        back={optionsPath(exchange)}
        backAlways
        actions={
          <>
            <ActionMenu
              label={t('option_templates')}
              variant="text"
              testId="strategy.templates"
              options={STRATEGY_TEMPLATES.map((it) => ({ value: it, label: t(TEMPLATE_TITLES[it]) }))}
              onSelect={(value) => {
                const template = value as StrategyTemplate
                if (model.legs.length === 0) apply(template)
                else setPendingTemplate(template)
              }}
            />
            <IconButton label={t('option_strategy_rename')} onClick={() => setRenaming(true)}>
              <Pencil size={18} />
            </IconButton>
            <OptionsHelp tool="strategy" />
          </>
        }
      />
      <div className="opt-columns">
        <div className="opt-column">
          <Section title={t('section_option_inputs')}>
            <TextField
              label={t('option_chain_futures_price')}
              value={model.futuresPriceText}
              onChange={(value) => { model.setFuturesPrice(value); setNeedsPrice(false) }}
              decimal
              testId="strategy.futures"
              hint={model.underlyingSymbol ? t('option_chain_underlying_format', displayCode(model.underlyingSymbol)) : undefined}
            />
            {model.expiration && (
              <>
                <ResultRow label={t('option_chain_series')} value={formatDate(model.expiration, zone)} />
                {days != null && days >= 0 && <ResultRow label={t('option_days_left')} value={String(days)} />}
              </>
            )}
            {needsPrice && <p className="opt-error">{t('option_template_needs_price')}</p>}
          </Section>

          <Section
            title={t('option_legs_title')}
            footer={model.unpricedLegCount > 0
              ? t('option_legs_unpriced_format', model.unpricedLegCount)
              : model.legs.length === 0 ? t('option_legs_empty_hint') : undefined}
          >
            {model.legs.map((leg) => <LegRow key={leg.id} leg={leg} model={model} chain={chain} />)}
            <div className="opt-controls" style={{ paddingTop: 8 }}>
              <ActionMenu
                label={t('option_leg_add')}
                icon={<Plus size={18} />}
                testId="strategy.addLeg"
                options={[
                  { value: 'option', label: t('option_leg_add_option') },
                  { value: 'long', label: t('option_leg_add_futures_long') },
                  { value: 'short', label: t('option_leg_add_futures_short') },
                ]}
                onSelect={(value) => {
                  if (value === 'option') setPicking(true)
                  else model.addUnderlyingLeg(value === 'long')
                }}
              />
            </div>
          </Section>
        </div>
        <div className="opt-column">
          {analysis && (
            <>
              <AnalysisSection model={model} analysis={analysis} exchange={exchange} />
              <WhatIfSection model={model} exchange={exchange} />
            </>
          )}
        </div>
      </div>

      {picking && <LegPickerDialog model={model} exchange={exchange} onClose={() => setPicking(false)} />}
      {renaming && <RenameDialog name={model.name} onClose={() => setRenaming(false)} onSave={(name) => model.rename(name)} />}
      <ConfirmDialog
        open={pendingTemplate != null}
        title={t('option_template_replace_title')}
        message={t('option_template_replace_message')}
        confirmLabel={t('option_template_replace_confirm')}
        onClose={() => setPendingTemplate(null)}
        onConfirm={() => { if (pendingTemplate) apply(pendingTemplate) }}
      />
    </Page>
  )
}

/** One leg: side + kind + strike, a quantity stepper, and the premium the payoff waits for. */
function LegRow({ leg, model, chain }: { leg: StrategyLeg; model: OptionStrategyEditorViewModel; chain: OptionSummary[] }) {
  const { t } = useStrings()
  const strikeValue = parseDecimal(leg.strikeText)
  const strike = strikeValue ? formatStrike(strikeValue) : leg.strikeText
  const kind = leg.kind === 'underlying'
    ? t('option_leg_futures')
    : <>{t(leg.kind === 'call' ? 'option_type_call' : 'option_type_put')} <span className="nowrap">{strike}</span></>
  const tick = (leg.symbol ? chain.find((it) => it.symbol === leg.symbol)?.minStep : null) ?? ONE
  return (
    <div className="leg" data-kind={leg.kind} data-long={leg.isLong} data-strike={strikeValue?.toFixed()}>
      <div className="leg__head">
        <span className={`leg__side ${leg.isLong ? 'buy' : 'sell'}`}>{t(leg.isLong ? 'option_leg_side_long' : 'option_leg_side_short')}</span>
        <span className="leg__kind">{kind}</span>
        <IconButton label="−1" disabled={leg.quantity <= 1} onClick={() => model.updateLeg({ ...leg, quantity: Math.max(1, leg.quantity - 1) })}>
          <Minus size={16} />
        </IconButton>
        <span className="leg__qty">×{leg.quantity}</span>
        <IconButton label="+1" disabled={leg.quantity >= 1000} onClick={() => model.updateLeg({ ...leg, quantity: Math.min(1000, leg.quantity + 1) })}>
          <Plus size={16} />
        </IconButton>
        <IconButton label={t('action_delete')} onClick={() => model.removeLeg(leg)}>
          <Trash2 size={16} />
        </IconButton>
      </div>
      <TextField
        label={t(leg.kind === 'underlying' ? 'option_leg_entry_price' : 'field_premium_points')}
        value={leg.premiumText}
        onChange={(value) => model.updateLeg({ ...leg, premiumText: value })}
        decimal
        onStep={leg.kind === 'underlying' ? undefined : (steps) => model.updateLeg({ ...leg, premiumText: steppedText(leg.premiumText, tick, steps) })}
      />
    </div>
  )
}

/** Money when the point value is known, points otherwise. */
function useAmount(model: OptionStrategyEditorViewModel, exchange: ExchangeID): (points: Decimal) => string {
  const { t } = useStrings()
  const point = model.pointValue
  const currency = ExchangeID.info(exchange).currencyCode
  return (points) => (point ? formatMoney(points.times(point), currency) : `${formatDecimal(points)} ${t('option_points_suffix')}`)
}

function AnalysisSection({ model, analysis, exchange }: {
  model: OptionStrategyEditorViewModel
  analysis: StrategyAnalysis
  exchange: ExchangeID
}) {
  const { t } = useStrings()
  const amount = useAmount(model, exchange)
  // Breakevens can be divisions: show them at the precision of the strikes, not 38 digits.
  const tick = model.legs
    .map((it) => parseDecimal(it.strikeText))
    .reduce<Decimal>((best, it) => (it && significantScale(it) > significantScale(best) ? it : best), ONE)
  const priceText = (price: Decimal) => formatPrice(price, tick)
  const bound = (value: PayoffBound) => (value.kind === 'unlimited' ? t('option_strategy_unlimited') : amount(value.value))
  return (
    <div data-testid="strategyEditor.payoff">
      <Section title={t('option_strategy_payoff')} footer={t('option_strategy_payoff_footer')}>
        <PayoffChart analysis={analysis} priceText={priceText} amountText={amount} />
        {analysis.breakevens.length > 0 && (
          <ResultRow label={t('option_strategy_breakevens')} value={analysis.breakevens.map(priceText).join(' · ')} />
        )}
        <ResultRow label={t('option_strategy_max_profit')} value={bound(analysis.maxProfit)} />
        <ResultRow label={t('option_strategy_max_loss')} value={bound(analysis.maxLoss)} />
      </Section>
    </div>
  )
}

const CHART_HEIGHT = 220
const PAD = { top: 12, right: 8, bottom: 22, left: 8 }

/**
 * The expiration payoff: one line, so no legend (the section title names it). Gains and losses are
 * tinted against the dashed zero rule, breakevens ringed, the extremes labelled on the side; hover (or
 * drag on a touch screen) shows the exact value at any price. The rows under it carry the same facts.
 */
function PayoffChart({ analysis, priceText, amountText }: {
  analysis: StrategyAnalysis
  priceText: (price: Decimal) => string
  amountText: (amount: Decimal) => string
}) {
  const profile = analysis.profile
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(600)
  const [inspected, setInspected] = useState<number | null>(null)

  useLayoutEffect(() => {
    const element = box.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(200, entry.contentRect.width)))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const geometry = useMemo(() => {
    const xs = profile.map((it) => it.underlying.toNumber())
    const ys = profile.map((it) => it.profit.toNumber())
    // Always includes zero: the zero line is what the chart is read against.
    const low = profile.reduce((min, it) => (it.profit.lt(min) ? it.profit : min), ZERO)
    const high = profile.reduce((max, it) => (it.profit.gt(max) ? it.profit : max), ZERO)
    return { xs, ys, low, high }
  }, [profile])

  if (profile.length < 2) return null
  const { xs, ys, low, high } = geometry
  // The extremes' labels sit to the right of the plot.
  const labelWidth = Math.min(120, Math.max(...[amountText(high), amountText(low)].map((it) => it.length)) * 7 + 8)
  const plotLeft = PAD.left
  const plotRight = width - PAD.right - labelWidth
  const plotTop = PAD.top
  const plotBottom = CHART_HEIGHT - PAD.bottom
  const minX = xs[0]
  const maxX = xs[xs.length - 1]
  const minY = low.toNumber()
  const spanY = high.toNumber() - minY || 1
  const px = (x: number) => plotLeft + ((x - minX) / (maxX - minX || 1)) * (plotRight - plotLeft)
  const py = (y: number) => plotTop + (1 - (y - minY) / spanY) * (plotBottom - plotTop)
  const zeroY = py(0)

  const line = xs.map((x, i) => `${i === 0 ? 'M' : 'L'}${px(x).toFixed(1)},${py(ys[i]).toFixed(1)}`).join('')
  const area = `${line}L${px(maxX).toFixed(1)},${zeroY.toFixed(1)}L${px(minX).toFixed(1)},${zeroY.toFixed(1)}Z`

  const inspect = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const x = minX + ((event.clientX - rect.left - plotLeft) / (plotRight - plotLeft)) * (maxX - minX)
    let best = 0
    for (let i = 1; i < xs.length; i++) if (Math.abs(xs[i] - x) < Math.abs(xs[best] - x)) best = i
    setInspected(best)
  }

  const point = inspected != null ? profile[inspected] : null
  const summary = `${priceText(profile[0].underlying)}: ${amountText(profile[0].profit)} … ${priceText(profile[profile.length - 1].underlying)}: ${amountText(profile[profile.length - 1].profit)}`

  return (
    <div className="payoff" ref={box}>
      <svg
        width={width}
        height={CHART_HEIGHT}
        viewBox={`0 0 ${width} ${CHART_HEIGHT}`}
        role="img"
        aria-label={summary}
        onPointerMove={inspect}
        onPointerDown={inspect}
        onPointerLeave={(event) => { if (event.pointerType === 'mouse') setInspected(null) }}
      >
        <defs>
          <clipPath id="payoff-above"><rect x={0} y={0} width={width} height={Math.max(0, zeroY)} /></clipPath>
          <clipPath id="payoff-below"><rect x={0} y={zeroY} width={width} height={Math.max(0, CHART_HEIGHT - zeroY)} /></clipPath>
        </defs>
        <path d={area} className="payoff__gain" clipPath="url(#payoff-above)" />
        <path d={area} className="payoff__loss" clipPath="url(#payoff-below)" />
        <line x1={plotLeft} x2={plotRight} y1={zeroY} y2={zeroY} className="payoff__zero" />
        <path d={line} className="payoff__line" />
        {analysis.breakevens.map((it) => (
          <circle key={it.toString()} cx={px(it.toNumber())} cy={zeroY} r={4.5} className="payoff__dot" />
        ))}
        {point && inspected != null && (
          <>
            <line x1={px(xs[inspected])} x2={px(xs[inspected])} y1={plotTop} y2={plotBottom} className="payoff__crosshair" />
            <circle cx={px(xs[inspected])} cy={py(ys[inspected])} r={5} className="payoff__dot" />
          </>
        )}
        <text x={plotRight + 6} y={py(high.toNumber()) + 4} className="payoff__axis">{amountText(high)}</text>
        <text x={plotRight + 6} y={py(low.toNumber()) + 4} className="payoff__axis">{amountText(low)}</text>
        <text x={plotLeft} y={CHART_HEIGHT - 4} className="payoff__axis">{priceText(profile[0].underlying)}</text>
        <text x={plotRight} y={CHART_HEIGHT - 4} textAnchor="end" className="payoff__axis">{priceText(profile[profile.length - 1].underlying)}</text>
      </svg>
      {point && inspected != null && (
        <div
          className="payoff__tooltip"
          style={{ left: Math.min(Math.max(px(xs[inspected]), 70), width - 70) }}
          role="status"
        >
          <span className="muted">{priceText(point.underlying)}</span>
          <strong className={profitTone(point.profit)}>{amountText(point.profit)}</strong>
        </div>
      )}
    </div>
  )
}

function WhatIfSection({ model, exchange }: { model: OptionStrategyEditorViewModel; exchange: ExchangeID }) {
  const { t } = useStrings()
  const resolve = useResolve()
  const currency = ExchangeID.info(exchange).currencyCode
  const whatIf = model.whatIf
  return (
    <Section title={t('section_what_if')} footer={t('option_strategy_whatif_footer')}>
      <TextField label={t('field_whatif_futures')} value={model.whatIfFuturesText} onChange={(v) => model.setWhatIfFutures(v)} decimal testId="strategy.whatIf.futures" />
      <div className="opt-controls">
        <TextField label={t('field_whatif_vol')} value={model.whatIfVolText} onChange={(v) => model.setWhatIfVol(v)} decimal suffix="%" testId="strategy.whatIf.vol" />
        <TextField label={t('field_whatif_days')} value={model.whatIfDaysText} onChange={(v) => model.setWhatIfDays(v)} decimal />
      </div>
      {whatIf.kind === 'invalid' && <p className="opt-error">{resolve(whatIf.message)}</p>}
      {whatIf.kind === 'value' && (
        <ResultRow
          label={whatIf.value.remainingDays === 0 ? t('option_strategy_whatif_expiry') : t('option_whatif_result_days', whatIf.value.remainingDays)}
          value={whatIf.value.profitMoney
            ? signedText(whatIf.value.profitMoney, (it) => formatMoney(it, currency))
            : signedText(whatIf.value.profitPoints, (it) => `${formatDecimal(it)} ${t('option_points_suffix')}`)}
          tone={profitTone(whatIf.value.profitPoints)}
        />
      )}
    </Section>
  )
}

/** Side, type, series (locked once one exists) and the strike. Picking a strike adds the leg. */
function LegPickerDialog({ model, exchange, onClose }: {
  model: OptionStrategyEditorViewModel
  exchange: ExchangeID
  onClose: () => void
}) {
  const { t } = useStrings()
  const [side, setSide] = useState<'long' | 'short'>('long')
  const [type, setType] = useState<OptionType>('CALL')
  const [series, setSeries] = useState<Temporal.Instant | null>(() => model.candidateSeries[0] ?? null)
  const candidates = model.candidateSeries
  const zone = ExchangeID.info(exchange).zone
  const currency = ExchangeID.info(exchange).currencyCode
  const seriesMs = series?.epochMilliseconds
  const rows = useMemo(() => (seriesMs != null ? model.strikeRows(Temporal.Instant.fromEpochMilliseconds(seriesMs)) : []), [seriesMs, model])
  const options = rows.flatMap((row) => {
    const option = type === 'CALL' ? row.call : row.put
    return option ? [option] : []
  })
  const futures = parseDecimal(model.futuresPriceText)
  let atmSymbol: string | null = null
  if (futures && futures.gt(0) && options.length > 0) {
    atmSymbol = options.reduce((best, it) => (it.strike.minus(futures).abs().lt(best.strike.minus(futures).abs()) ? it : best)).symbol
  }
  const atmRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    centerInScroller(atmRef.current)
  }, [atmSymbol, type, seriesMs])

  return (
    <Dialog open onClose={onClose} title={t('option_leg_add_option')}
      actions={<Button variant="text" onClick={onClose}>{t('action_cancel')}</Button>}>
      <Segmented<'long' | 'short'>
        options={[{ value: 'long', label: t('trade_direction_buy') }, { value: 'short', label: t('trade_direction_sell') }]}
        value={side}
        onChange={setSide}
        testIdPrefix="legPicker.side."
      />
      <Segmented<OptionType>
        options={[{ value: 'CALL', label: t('option_type_call') }, { value: 'PUT', label: t('option_type_put') }]}
        value={type}
        onChange={setType}
        testIdPrefix="legPicker.type."
      />
      {candidates.length > 0 && (
        <SelectChip
          label={t('option_chain_series')}
          value={String(seriesMs ?? '')}
          options={candidates.map((it) => ({ value: String(it.epochMilliseconds), label: formatDate(it, zone) }))}
          onChange={(value) => setSeries(candidates.find((it) => String(it.epochMilliseconds) === value) ?? null)}
        />
      )}
      {options.length === 0
        ? <EmptyState title={t('option_chain_empty')} />
        : (
          <div className="opt-picker">
            <List>
              {options.map((option) => {
                const cell = option.marginBuy != null ? formatMoney(option.marginBuy, currency)
                  : option.referencePremium != null ? formatDecimal(option.referencePremium) : null
                return (
                  <div key={option.symbol} ref={option.symbol === atmSymbol ? atmRef : undefined}>
                    <ListRow
                      title={formatStrike(option.strike)}
                      trailing={cell && <span className="muted">{cell}</span>}
                      selected={option.symbol === atmSymbol}
                      testId={`legPicker.${option.symbol}`}
                      onClick={async () => {
                        onClose()
                        await model.addLeg(option, side === 'long')
                      }}
                    />
                  </div>
                )
              })}
            </List>
          </div>
        )}
    </Dialog>
  )
}

function RenameDialog({ name, onClose, onSave }: {
  name: string
  onClose: () => void
  onSave: (name: string) => void
}) {
  const { t } = useStrings()
  const [value, setValue] = useState(name)
  const save = () => { onSave(value); onClose() }
  return (
    <Dialog open onClose={onClose} title={t('option_strategy_rename')}
      actions={
        <>
          <Button variant="text" onClick={onClose}>{t('action_cancel')}</Button>
          <Button variant="filled" onClick={save}>{t('action_save')}</Button>
        </>
      }>
      <TextField label={t('portfolios_name_placeholder')} value={value} onChange={setValue} autoFocus onEnter={save} />
    </Dialog>
  )
}
