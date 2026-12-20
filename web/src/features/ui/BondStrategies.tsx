/**
 * The bond strategies (Android `ui/BondStrategies.kt`): the ladder editor with its maturity staircase,
 * the bullet / barbell / income editors, and "create a portfolio from a strategy". Every editor is a
 * DRAFT over its portfolio: "reset" re-seeds it from the positions, "apply" replaces them.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { CalendarX, Info, Plus, Trash2, TriangleAlert, Wand2, X } from 'lucide-react'
import { Temporal } from 'temporal-polyfill'
import type { Decimal } from '../../core/decimal'
import type { BondSummary } from '../../exchange/Capabilities'
import { ExchangeID } from '../../exchange/ExchangeTypes'
import type { BondPositionEntity } from '../../persistence/Entities'
import {
  Banner, Button, ConfirmDialog, Dialog, EmptyState, IconButton, ListRow, Page, PageHeader, ResultRow, Section, Segmented,
  Spinner, TextField,
} from '../../ui/components'
import { useObservable } from '../../ui/Observable'
import { useStrings } from '../../ui/strings'
import { BondReliability } from '../Bonds'
import { PortfolioListViewModel } from '../BondPortfolios'
import {
  BondBucketStrategyFactory, BondStrategyEditorViewModel, BondStrategyKind, LadderEditorViewModel, LadderGrid, LadderStrategy,
  type RungAllocation, type RungBond,
} from '../BondStrategies'
import { useEnvironment } from '../EnvironmentContext'
import { formatDate } from '../Formatting'
import { useResolve } from './Common'
import {
  InfoDialog, InlineNumberInput, ReliabilityStars, StepperRow, WarningLabel, bondsPath, percent, useMoney, useRouteBondsExchange,
} from './BondCommon'
import { BondHelp } from './BondHelp'

const KIND_TITLES: Record<BondStrategyKind, string> = {
  bullet: 'strategy_bullet_title',
  barbell: 'strategy_barbell_title',
  income: 'strategy_income_title',
}
const KIND_SUBTITLES: Record<BondStrategyKind, string> = {
  bullet: 'strategy_bullet_subtitle',
  barbell: 'strategy_barbell_subtitle',
  income: 'strategy_income_subtitle',
}
const KIND_INFO: Record<BondStrategyKind, string> = {
  bullet: 'strategy_bullet_info',
  barbell: 'strategy_barbell_info',
  income: 'strategy_income_info',
}

/** Apply's confirmation: spells out what it will and will not touch, and what happens to the rest. */
function ApplyDialog({ open, message, hasUnassigned, onClose, onApply }: {
  open: boolean
  message: string[]
  hasUnassigned: boolean
  onClose: () => void
  onApply: (keepingUnassigned: boolean) => void
}) {
  const { t } = useStrings()
  const run = (keep: boolean) => { onClose(); onApply(keep) }
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('ladder_apply_confirm_title')}
      actions={
        <>
          <Button variant="text" onClick={onClose}>{t('portfolio_alert_cancel')}</Button>
          {hasUnassigned ? (
            <>
              <Button variant="danger" onClick={() => run(false)}>{t('ladder_apply_remove')}</Button>
              <Button variant="filled" onClick={() => run(true)}>{t('ladder_apply_keep')}</Button>
            </>
          ) : (
            <Button variant="filled" onClick={() => run(false)} data-testid="strategy.apply.confirm">{t('ladder_apply')}</Button>
          )}
        </>
      }
    >
      {message.map((part, i) => <p key={i} className="bpre">{part}</p>)}
    </Dialog>
  )
}

/** The draft's exits: back to the portfolio's state, or onto it. */
function DraftActions({ canApply, onReset, onApply }: { canApply: boolean; onReset: () => void; onApply: () => void }) {
  const { t } = useStrings()
  return (
    <div className="draft-actions">
      <Button variant="outlined" onClick={onReset}>{t('ladder_reset')}</Button>
      <Button variant="filled" onClick={onApply} disabled={!canApply} data-testid="strategy.apply">{t('ladder_apply')}</Button>
    </div>
  )
}

function UnassignedSection({ title, footer, positions }: { title: string; footer: string; positions: BondPositionEntity[] }) {
  const { t } = useStrings()
  if (positions.length === 0) return null
  return (
    <Section title={title} footer={footer}>
      <div className="bpad">
        {positions.map((p) => <ResultRow key={p.id} label={p.displayName} value={`${p.quantity} ${t('portfolio_pieces_suffix')}`} />)}
      </div>
    </Section>
  )
}

/** One seated bond: name, maturity, the editable price, removal. */
function SeatedBondRow({ bond, currency, onPrice, onRemove }: {
  bond: RungBond
  currency: string
  onPrice: (text: string) => void
  onRemove: () => void
}) {
  const { t } = useStrings()
  return (
    <div className="seated">
      <div className="seated__name">
        <div>{bond.displayName}</div>
        {bond.maturityDate && <div className="muted bsmall">{t('bond_maturity_until', formatDate(bond.maturityDate))}</div>}
      </div>
      {bond.isPriceFallback === true && (
        <span className="seated__warn" title={t('strategy_price_fallback_warning')}><TriangleAlert size={18} /></span>
      )}
      <InlineNumberInput label={t('portfolio_price_placeholder')} suffix={currency} width={140} value={bond.priceString} onChange={onPrice} />
      <IconButton label={t('action_delete')} onClick={onRemove}><X size={18} /></IconButton>
    </div>
  )
}

/** Pick a bond: pre-filtered candidates, narrowed by a search. */
function BondPickerDialog({ title, isLoading, emptyTitle, emptyDescription, onClose, candidates, onPick }: {
  title: string
  isLoading: boolean
  emptyTitle: string
  emptyDescription?: string
  onClose: () => void
  candidates: (query: string) => Promise<BondSummary[]>
  onPick: (summary: BondSummary) => void
}) {
  const { t } = useStrings()
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<BondSummary[] | null>(null)
  // `candidates` is a fresh closure every render; the query drives the reload.
  const source = useRef(candidates)
  useEffect(() => {
    let live = true
    void source.current(query).then((list) => { if (live) setResults(list) })
    return () => { live = false }
  }, [query])
  const shown = results?.slice(0, 150) ?? []
  return (
    <Dialog open onClose={onClose} title={title} wide actions={<Button variant="text" onClick={onClose}>{t('portfolio_alert_cancel')}</Button>}>
      <TextField label={t('bonds_search_prompt')} value={query} onChange={setQuery} type="search" autoFocus testId="strategy.picker.search" />
      <div className="bond-picker-list">
        {results == null || isLoading ? (
          <Spinner />
        ) : shown.length === 0 ? (
          <EmptyState icon={<CalendarX size={36} />} title={emptyTitle} description={emptyDescription} />
        ) : (
          shown.map((summary) => {
            const stars = BondReliability.stars(summary.listingLevel)
            return (
              <ListRow
                key={summary.symbol}
                testId={`strategy.picker.${summary.symbol}`}
                title={summary.displayName}
                subtitle={
                  <>
                    {summary.maturityDate && t('bond_maturity_until', formatDate(summary.maturityDate))}
                    {stars != null && <> <ReliabilityStars stars={stars} size={10} /></>}
                  </>
                }
                trailing={summary.couponPercent ? percent(summary.couponPercent) : undefined}
                onClick={() => onPick(summary)}
              />
            )
          })
        )}
      </div>
    </Dialog>
  )
}

function EditorHeader({ exchange, id, onDelete }: { exchange: ExchangeID; id: string; onDelete: () => void }) {
  const { t } = useStrings()
  return (
    <PageHeader
      back={bondsPath(exchange, 'portfolio', { id })}
      backAlways
      title={t('strategy_editor_title')}
      actions={
        <>
          <IconButton label={t('ladder_delete')} onClick={onDelete}><Trash2 size={20} /></IconButton>
          <BondHelp kind="strategy" />
        </>
      }
    />
  )
}

/**
 * `/bonds/strategies?exchange=…`: with `portfolio` + `kind` a portfolio's strategy editor (`ladder`: the
 * ladder's, else a bucket strategy's), without them the "create by strategy" screen.
 */
export function StrategiesToolRoute() {
  const [params] = useSearchParams()
  const exchange = useRouteBondsExchange()
  const id = params.get('portfolio') ?? ''
  const kind = params.get('kind') ?? ''
  if (!exchange) return null
  if (!id || !kind) return <StrategyCreateScreen key={exchange} exchange={exchange} />
  if (kind === 'ladder') return <LadderEditorScreen key={id} id={id} exchange={exchange} />
  return <BondStrategyEditorScreen key={`${id}/${kind}`} id={id} kindRaw={kind} exchange={exchange} />
}

/**
 * A portfolio's ladder: budget, the rung grid with its bonds, and the allocation with the maturity
 * staircase.
 */
function LadderEditorScreen({ id, exchange }: { id: string; exchange: ExchangeID }) {
  const env = useEnvironment()
  const { t } = useStrings()
  const resolve = useResolve()
  const navigate = useNavigate()
  const [model] = useState(() => new LadderEditorViewModel(id, env.ladders, env.portfolios, env.bonds, env.registry))
  useObservable(model)
  const [pickerRung, setPickerRung] = useState<number | null>(null)
  const [confirmApply, setConfirmApply] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const currency = ExchangeID.info(exchange).currencyCode
  const money = useMoney(currency)
  useEffect(() => { void model.load() }, [model])

  if (model.isMissing) return <Page><PageHeader back={bondsPath(exchange, 'portfolio', { id })} backAlways /><EmptyState title={t('web_not_found')} /></Page>
  if (!model.ladder) return <Page><Spinner /></Page>

  const output = model.output
  const targets = model.targetDates
  const unassigned = model.unassignedPositions
  const applyMessage = [
    t('ladder_apply_confirm_message'),
    ...(unassigned.length > 0 ? [t('ladder_apply_unassigned_format', unassigned.length)] : []),
    ...(model.emptyRungCount > 0 ? [t('ladder_apply_empty_format', model.emptyRungCount)] : []),
  ]
  const pickerTarget = pickerRung != null ? targets[pickerRung] : null

  return (
    <Page>
      <EditorHeader exchange={exchange} id={id} onDelete={() => setConfirmDelete(true)} />
      {model.errorMessage && <Banner>{resolve(model.errorMessage)}</Banner>}
      <div className="bcols">
        <div>
          <Section title={t('ladder_section_budget')}>
            <div className="bfields">
              <TextField label={t('ladder_budget_field', currency)} value={model.budgetText} onChange={(text) => void model.setBudget(text)} decimal testId="ladder.budget" />
            </div>
          </Section>
          <Section title={t('ladder_section_rungs')} footer={t('ladder_rungs_footer')} testId="ladder.rungs">
            {targets.map((target, rung) => (
              <div key={rung}>
                <div className="rung-head">
                  <span>{t('ladder_rung_format', rung + 1, formatDate(target))}</span>
                  <IconButton label={t('strategy_add_bond')} onClick={() => setPickerRung(rung)} data-testid={`ladder.rung.${rung}.add`}>
                    <Plus size={20} className="b-accent" />
                  </IconButton>
                </div>
                {model.bonds(rung).map((bond, index) => (
                  <SeatedBondRow
                    key={bond.symbol}
                    bond={bond}
                    currency={currency}
                    onPrice={(text) => void model.setPrice(text, index, rung)}
                    onRemove={() => void model.removeBond(index, rung)}
                  />
                ))}
              </div>
            ))}
          </Section>
          {model.hasFallbackPrices && <WarningLabel>{t('strategy_price_fallback_warning')}</WarningLabel>}
          <UnassignedSection title={t('ladder_unassigned_section')} footer={t('ladder_unassigned_footer')} positions={unassigned} />
        </div>
        <div>
          <Section title={t('ladder_section_result')} testId="ladder.result">
            {output == null ? (
              <p className="bpad muted">{t('ladder_result_hint')}</p>
            ) : (
              <>
                <MaturityStaircase start={model.ladder.startDate} end={targets[targets.length - 1]} rungs={output.rungAllocations} money={money} />
                <div className="bpad">
                  {output.rungAllocations.flatMap((rung) => rung.entries.map((entry) => (
                    <div key={`${rung.index}-${entry.bond.symbol}`} className="alloc-row">
                      <div className="alloc-row__main">
                        <div>{entry.bond.displayName}</div>
                        <div className="muted bsmall">{t('ladder_rung_short_format', rung.index + 1)}</div>
                      </div>
                      <div className="alloc-row__side">
                        {/* A rung the slice cannot afford is a planning problem: make it visible. */}
                        <div className={entry.quantity === 0 ? 'b-sell' : undefined}>{t('ladder_quantity_format', entry.quantity)}</div>
                        <div className="muted bsmall">{money(entry.cost)}</div>
                      </div>
                    </div>
                  )))}
                  <ResultRow label={t('ladder_per_rung')} value={money(output.perRungBudget)} />
                  <ResultRow label={t('ladder_total_cost')} value={money(output.totalCost)} />
                  <ResultRow label={t('ladder_remainder')} value={money(output.remainder)} />
                </div>
              </>
            )}
          </Section>
          <DraftActions canApply={output != null} onReset={() => void model.resetToPortfolio()} onApply={() => setConfirmApply(true)} />
          <p className="section__footer">{t('ladder_actions_footer')}</p>
        </div>
      </div>
      {pickerRung != null && (
        <BondPickerDialog
          title={pickerTarget ? t('ladder_picker_title', formatDate(pickerTarget)) : ''}
          isLoading={model.isLoadingMarket}
          emptyTitle={t('ladder_picker_empty_title')}
          emptyDescription={t('ladder_picker_empty_description')}
          onClose={() => setPickerRung(null)}
          candidates={(query) => model.candidates(pickerRung, query)}
          onPick={(summary) => {
            setPickerRung(null)
            void model.addBond(summary, pickerRung)
          }}
        />
      )}
      <ApplyDialog
        open={confirmApply}
        message={applyMessage}
        hasUnassigned={unassigned.length > 0}
        onClose={() => setConfirmApply(false)}
        onApply={(keep) => void model.applyToPortfolio(keep).then((done) => { if (done) navigate(bondsPath(exchange, 'portfolio', { id })) })}
      />
      <ConfirmDialog
        open={confirmDelete}
        title={t('ladder_delete_confirm_title')}
        message={t('ladder_delete_confirm_message')}
        confirmLabel={t('ladder_delete')}
        destructive
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => void model.deleteStrategy().then((done) => { if (done) navigate(bondsPath(exchange, 'portfolio', { id })) })}
      />
    </Page>
  )
}

/**
 * The rungs as bars from the ladder's start to each maturity: the staircase, shortest to longest. One
 * series, so one accent colour; hovering a rung shows its date, cost and bonds.
 */
function MaturityStaircase({ start, end, rungs, money }: {
  start: Temporal.Instant
  end: Temporal.Instant
  rungs: RungAllocation[]
  money: (amount: Decimal) => string
}) {
  const { t } = useStrings()
  const [hover, setHover] = useState<number | null>(null)
  // Drawn at the container's real width, so labels keep their size in a narrow column.
  const container = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(480)
  useEffect(() => {
    const element = container.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(240, Math.round(entry.contentRect.width))))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const labelWidth = 72
  const rowHeight = 26
  const barHeight = 14
  const axisHeight = 24
  const plotWidth = width - labelWidth - 8
  const height = rungs.length * rowHeight + axisHeight
  const total = Math.max(1, end.epochMilliseconds - start.epochMilliseconds)
  const x = (date: Temporal.Instant) =>
    labelWidth + plotWidth * Math.min(Math.max((date.epochMilliseconds - start.epochMilliseconds) / total, 0.02), 1)
  const mid = Temporal.Instant.fromEpochMilliseconds(start.epochMilliseconds + Math.round(total / 2))
  const hovered = hover != null ? rungs[hover] : null

  return (
    <div className="staircase" data-testid="ladder.staircase" ref={container}>
      <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" aria-label={t('ladder_chart_accessibility')} onMouseLeave={() => setHover(null)}>
        {[start, mid, end].map((tick, i) => (
          <line key={i} className="staircase__grid" x1={x(tick)} x2={x(tick)} y1={0} y2={rungs.length * rowHeight} />
        ))}
        {rungs.map((rung, i) => {
          const y = i * rowHeight + (rowHeight - barHeight) / 2
          const barEnd = x(rung.targetDate)
          return (
            <g key={rung.index} onMouseEnter={() => setHover(i)}>
              <rect x={0} y={i * rowHeight} width={width} height={rowHeight} fill="transparent" />
              <text className="staircase__label" x={0} y={y + barHeight - 2}>{t('ladder_rung_short_format', rung.index + 1)}</text>
              <path
                className={`staircase__bar${hover != null && hover !== i ? ' staircase__bar--dim' : ''}`}
                d={roundedRight(labelWidth, y, barEnd - labelWidth, barHeight, 4)}
              />
            </g>
          )
        })}
        <line className="staircase__axis" x1={labelWidth} x2={width - 8} y1={rungs.length * rowHeight} y2={rungs.length * rowHeight} />
        <text className="staircase__label" x={labelWidth} y={height - 4}>{formatDate(start)}</text>
        <text className="staircase__label" x={width - 8} y={height - 4} textAnchor="end">{formatDate(end)}</text>
      </svg>
      {hovered && hover != null && (
        <div
          className="staircase__tooltip"
          style={{
            // Beside the bar's end, vertically on its row; flipped to the left near the right edge.
            left: 12 + x(hovered.targetDate) + (x(hovered.targetDate) > width * 0.6 ? -8 : 8),
            top: 12 + hover * rowHeight + rowHeight / 2,
            transform: x(hovered.targetDate) > width * 0.6 ? 'translate(-100%, -50%)' : 'translate(0, -50%)',
          }}
        >
          <strong>{t('ladder_rung_format', hovered.index + 1, formatDate(hovered.targetDate))}</strong>
          <div>{t('ladder_quantity_format', hovered.entries.reduce((sum, e) => sum + e.quantity, 0))} · {money(hovered.cost)}</div>
          <div className="muted">{hovered.entries.map((e) => e.bond.displayName).join(', ')}</div>
        </div>
      )}
    </div>
  )
}

/** A bar anchored at the left (the baseline) with rounded data-end corners on the right. */
function roundedRight(x: number, y: number, w: number, h: number, r: number): string {
  const radius = Math.min(r, w / 2, h / 2)
  return `M${x},${y} H${x + w - radius} A${radius},${radius} 0 0 1 ${x + w},${y + radius} V${y + h - radius} ` +
    `A${radius},${radius} 0 0 1 ${x + w - radius},${y + h} H${x} Z`
}


/** The bucket-strategy editor (bullet / barbell / income). */
function BondStrategyEditorScreen({ id, kindRaw, exchange }: { id: string; kindRaw: string; exchange: ExchangeID }) {
  const env = useEnvironment()
  const { t } = useStrings()
  const resolve = useResolve()
  const navigate = useNavigate()
  const [model] = useState(() => new BondStrategyEditorViewModel({
    portfolioID: id, kindRaw, store: env.bondStrategies, portfolioStore: env.portfolios, bondStore: env.bonds, registry: env.registry,
  }))
  useObservable(model)
  const [pickerBucket, setPickerBucket] = useState<number | null>(null)
  const [confirmApply, setConfirmApply] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [autoFilling, setAutoFilling] = useState(false)
  const currency = ExchangeID.info(exchange).currencyCode
  const money = useMoney(currency)
  useEffect(() => { void model.load() }, [model])

  if (model.isMissing) return <Page><PageHeader back={bondsPath(exchange, 'portfolio', { id })} backAlways /><EmptyState title={t('web_not_found')} /></Page>
  if (!model.entity) return <Page><Spinner /></Page>

  const output = model.output
  const unassigned = model.unassignedPositions
  const pieces = t('portfolio_pieces_suffix')
  const applyMessage = [
    t('strategy_apply_confirm_message'),
    ...(unassigned.length > 0 ? [t('ladder_apply_unassigned_format', unassigned.length)] : []),
    ...(model.kind === 'barbell' && model.emptyBucketCount > 0 ? [t('strategy_apply_empty_format', model.emptyBucketCount)] : []),
  ]
  const bucketTitle = (bucket: number) => {
    switch (model.kind) {
      case 'bullet': return t('strategy_bucket_bullet')
      case 'barbell': return bucket === 0
        ? t('strategy_bucket_short_format', model.payload.shortMaxYears ?? 3)
        : t('strategy_bucket_long_format', model.payload.longMinYears ?? 10)
      case 'income': return t('strategy_bucket_income')
    }
  }

  return (
    <Page>
      <EditorHeader exchange={exchange} id={id} onDelete={() => setConfirmDelete(true)} />
      {model.errorMessage && <Banner>{resolve(model.errorMessage)}</Banner>}
      <div className="bcols">
        <div>
          <StrategyParameters model={model} />
          <Section title={t('ladder_section_budget')}>
            <div className="bfields">
              <TextField label={t('ladder_budget_field', currency)} value={model.budgetText} onChange={(text) => void model.setBudget(text)} decimal testId="strategy.budget" />
            </div>
          </Section>
          {model.kind === 'income' && (
            <IncomeCoverage
              model={model}
              autoFilling={autoFilling}
              onAutoFill={async () => {
                setAutoFilling(true)
                await model.autoFillIncome()
                setAutoFilling(false)
              }}
            />
          )}
          {Array.from({ length: model.bucketCount }, (_, bucket) => (
            <Section
              key={bucket}
              title={bucketTitle(bucket)}
              actions={
                <Button variant="text" icon={<Plus size={16} />} onClick={() => setPickerBucket(bucket)} data-testid={`strategy.bucket.${bucket}.add`}>
                  {t('strategy_add_bond')}
                </Button>
              }
            >
              {model.bonds(bucket).length === 0 ? (
                <p className="bpad muted">{t('strategy_add_bond')}</p>
              ) : model.bonds(bucket).map((bond, index) => (
                <SeatedBondRow
                  key={bond.symbol}
                  bond={bond}
                  currency={currency}
                  onPrice={(text) => void model.setPrice(text, index, bucket)}
                  onRemove={() => void model.removeBond(index, bucket)}
                />
              ))}
              {model.hasFallbackPrices(bucket) && <div className="bpad"><WarningLabel>{t('strategy_price_fallback_warning')}</WarningLabel></div>}
            </Section>
          ))}
          <UnassignedSection title={t('strategy_unassigned_section')} footer={t('strategy_unassigned_footer')} positions={unassigned} />
        </div>
        <div>
          {output && (
            <Section title={t('strategy_allocation_section')} footer={t('strategy_allocation_footer')}>
              <div className="bpad">
                {output.bucketAllocations.flatMap((b) => b.entries).map((entry) => (
                  <ResultRow
                    key={entry.bond.symbol}
                    label={entry.bond.displayName}
                    value={<span className={entry.quantity === 0 ? 'b-sell' : undefined}>{`${entry.quantity} ${pieces} · ${money(entry.cost)}`}</span>}
                  />
                ))}
                <ResultRow label={t('ladder_total_cost')} value={money(output.totalCost)} />
                <ResultRow label={t('ladder_remainder')} value={money(output.remainder)} />
              </div>
            </Section>
          )}
          <DraftActions canApply={output != null} onReset={() => void model.resetToPortfolio()} onApply={() => setConfirmApply(true)} />
        </div>
      </div>
      {pickerBucket != null && (
        <BondPickerDialog
          title={t('strategy_add_bond')}
          isLoading={model.isLoadingMarket}
          emptyTitle={t('strategy_picker_empty')}
          onClose={() => setPickerBucket(null)}
          candidates={(query) => model.candidates(pickerBucket, query)}
          onPick={(summary) => {
            setPickerBucket(null)
            void model.addBond(summary, pickerBucket)
          }}
        />
      )}
      <ApplyDialog
        open={confirmApply}
        message={applyMessage}
        hasUnassigned={unassigned.length > 0}
        onClose={() => setConfirmApply(false)}
        onApply={(keep) => void model.applyToPortfolio(keep).then((done) => { if (done) navigate(bondsPath(exchange, 'portfolio', { id })) })}
      />
      <ConfirmDialog
        open={confirmDelete}
        title={t('ladder_delete_confirm_title')}
        message={t('strategy_delete_confirm_message')}
        confirmLabel={t('ladder_delete')}
        destructive
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => void model.deleteStrategy().then((done) => { if (done) navigate(bondsPath(exchange, 'portfolio', { id })) })}
      />
    </Page>
  )
}

function StrategyParameters({ model }: { model: BondStrategyEditorViewModel }) {
  const { t } = useStrings()
  const payload = model.payload
  switch (model.kind) {
    case 'bullet': {
      const target = payload.targetDate ?? Temporal.Now.instant()
      const day = target.toZonedDateTimeISO(LadderGrid.zone).toPlainDate()
      const months = payload.windowMonths ?? 6
      return (
        <Section title={t('section_parameters')} footer={t('strategy_bullet_params_footer')}>
          <div className="bpad">
            <label className="param-row">
              <span>{t('strategy_bullet_target')}</span>
              <input
                type="date"
                className="date-input"
                value={day.toString()}
                onChange={(e) => {
                  if (!e.target.value) return
                  // The picker gives a calendar day: it is a Moscow midnight, like ISS dates.
                  const chosen = Temporal.PlainDate.from(e.target.value).toZonedDateTime({ timeZone: LadderGrid.zone }).toInstant()
                  void model.setTargetDate(chosen)
                }}
                data-testid="strategy.bullet.target"
              />
            </label>
            <StepperRow title={t('strategy_bullet_window_format', months)} value={months} min={1} max={24} onChange={(v) => void model.setWindowMonths(v)} />
          </div>
        </Section>
      )
    }
    case 'barbell': {
      const share = payload.shortSharePercent ?? 50
      const short = payload.shortMaxYears ?? 3
      const long = payload.longMinYears ?? 10
      return (
        <Section title={t('section_parameters')} footer={t('strategy_barbell_params_footer')}>
          <div className="bpad">
            <StepperRow title={t('strategy_barbell_share_format', share, 100 - share)} value={share} min={10} max={90} step={5} onChange={(v) => void model.setShortShare(v)} />
            <StepperRow title={t('strategy_barbell_short_format', short)} value={short} min={1} max={10} onChange={(v) => void model.setShortMaxYears(v)} />
            <StepperRow title={t('strategy_barbell_long_format', long)} value={long} min={2} max={30} onChange={(v) => void model.setLongMinYears(v)} />
          </div>
        </Section>
      )
    }
    case 'income':
      return null
  }
}

function IncomeCoverage({ model, autoFilling, onAutoFill }: {
  model: BondStrategyEditorViewModel
  autoFilling: boolean
  onAutoFill: () => void
}) {
  const { t, language } = useStrings()
  const covered = model.coveredMonths
  const names = useMemo(() => {
    const format = new Intl.DateTimeFormat(language, { month: 'short', timeZone: 'UTC' })
    return Array.from({ length: 12 }, (_, i) => format.format(Date.UTC(2026, i, 1)).replace('.', ''))
  }, [language])
  return (
    <Section
      title={t('strategy_income_coverage')}
      footer={t(covered.size === 12 ? 'strategy_income_coverage_full' : 'strategy_income_coverage_footer')}
      actions={
        <Button variant="text" icon={<Wand2 size={16} />} disabled={autoFilling || covered.size >= 12} onClick={onAutoFill} data-testid="strategy.income.autofill">
          {t(autoFilling ? 'strategy_income_autofill_loading' : 'strategy_income_autofill')}
        </Button>
      }
    >
      <div className="coverage">
        {names.map((name, i) => (
          <div key={i} className={covered.has(i + 1) ? 'coverage__month coverage__month--on' : 'coverage__month'}>{name}</div>
        ))}
      </div>
    </Section>
  )
}

/**
 * "Create from a strategy": an optional name plus the strategy list with info buttons. Picking one
 * creates the portfolio as STRATEGY-MANAGED with its draft (the ladder asks for term × step first)
 * and opens it.
 */
function StrategyCreateScreen({ exchange }: { exchange: ExchangeID }) {
  const env = useEnvironment()
  const { t, plural } = useStrings()
  const navigate = useNavigate()
  const list = useMemo(() => new PortfolioListViewModel(env.portfolios, exchange, env.ladders, env.bondStrategies), [env, exchange])
  const [name, setName] = useState('')
  const [info, setInfo] = useState<BondStrategyKind | 'ladder' | null>(null)
  const [ladderSetup, setLadderSetup] = useState(false)
  const [busy, setBusy] = useState(false)
  const open = (id: string) => navigate(bondsPath(exchange, 'portfolio', { id }), { replace: true })

  const createBucket = async (kind: BondStrategyKind) => {
    if (busy) return
    setBusy(true)
    const title = t(KIND_TITLES[kind])
    const portfolio = await list.create(name, title, true)
    await BondBucketStrategyFactory.create({
      kind, portfolio, name: title, strategyStore: env.bondStrategies, portfolioStore: env.portfolios, bondStore: env.bonds,
    })
    open(portfolio.id)
  }
  const createLadder = async (termYears: number, stepMonths: number) => {
    if (busy) return
    setBusy(true)
    const ladderName = t('ladder_name_format', plural('ladder_name_format_years', termYears), plural('ladder_name_format_months', stepMonths))
    const portfolio = await list.create(name, t('strategy_ladder_title'), true)
    await LadderStrategy.createLadder({
      portfolio, termYears, stepMonths, name: ladderName, ladderStore: env.ladders, portfolioStore: env.portfolios, bondStore: env.bonds,
    })
    open(portfolio.id)
  }

  const row = (key: string, title: string, subtitle: string, onTap: () => void, onInfo: () => void): ReactNode => (
    <div key={key} className="strategy-row">
      <ListRow title={title} subtitle={subtitle} onClick={onTap} testId={`strategyCreate.${key}`} />
      <IconButton label={title} onClick={onInfo}><Info size={20} className="b-accent" /></IconButton>
    </div>
  )

  return (
    <Page narrow>
      <PageHeader back={bondsPath(exchange)} backAlways title={t('portfolios_create_by_strategy')} actions={<BondHelp kind="strategy" />} />
      <TextField label={t('portfolios_name_placeholder')} value={name} onChange={setName} testId="strategyCreate.name" />
      <Section title={t('strategies_title')} footer={t('portfolio_create_strategy_intro')} testId="strategyCreate.list">
        {row('ladder', t('strategy_ladder_title'), t('strategy_ladder_subtitle'), () => setLadderSetup(true), () => setInfo('ladder'))}
        {BondStrategyKind.entries.map((kind) =>
          row(kind, t(KIND_TITLES[kind]), t(KIND_SUBTITLES[kind]), () => void createBucket(kind), () => setInfo(kind)))}
      </Section>
      {ladderSetup && (
        <LadderSetupDialog
          onClose={() => setLadderSetup(false)}
          onCreate={(term, step) => { setLadderSetup(false); void createLadder(term, step) }}
        />
      )}
      <InfoDialog
        open={info != null}
        title={info === 'ladder' ? t('ladder_info_title') : info ? t(KIND_TITLES[info]) : ''}
        paragraphs={info === 'ladder'
          ? [t('ladder_info_intro'), t('ladder_info_steps'), t('ladder_info_benefit')]
          : info ? [t(KIND_INFO[info])] : []}
        onClose={() => setInfo(null)}
      />
    </Page>
  )
}

/** The ladder's grid: term in years and rung spacing in months; the rung count is derived. */
function LadderSetupDialog({ onClose, onCreate }: { onClose: () => void; onCreate: (termYears: number, stepMonths: number) => void }) {
  const { t } = useStrings()
  const [termYears, setTermYears] = useState(5)
  const [stepMonths, setStepMonths] = useState<'3' | '6' | '12'>('6')
  const step = Number(stepMonths)
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('ladder_create_title')}
      actions={
        <>
          <Button variant="text" onClick={onClose}>{t('portfolio_alert_cancel')}</Button>
          <Button variant="filled" onClick={() => onCreate(termYears, step)} data-testid="ladderSetup.create">{t('ladder_setup_create')}</Button>
        </>
      }
    >
      <StepperRow title={`${t('ladder_setup_term')}: ${termYears}`} value={termYears} min={1} max={10} onChange={setTermYears} />
      <div>{t('ladder_setup_step')}</div>
      <Segmented<'3' | '6' | '12'>
        label={t('ladder_setup_step')}
        value={stepMonths}
        onChange={setStepMonths}
        options={[
          { value: '3', label: t('ladder_step_3') },
          { value: '6', label: t('ladder_step_6') },
          { value: '12', label: t('ladder_step_12') },
        ]}
      />
      <ResultRow label={t('ladder_setup_rungs')} value={String(Math.max(1, Math.trunc((termYears * 12) / step)))} />
    </Dialog>
  )
}
