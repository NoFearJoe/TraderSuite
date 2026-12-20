import { useEffect, useState, type MouseEvent, type ReactNode } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { useLiveQuery } from 'dexie-react-hooks'
import { Temporal } from 'temporal-polyfill'
import {
  BookOpen, Calculator, ChartLine, ClipboardList, Search, ShieldCheck, ShieldOff, Sparkles, Eye, EyeOff, MoreHorizontal, Pencil, Plus, Trash2,
} from 'lucide-react'
import { type Decimal, ONE } from '../../core/decimal'
import { ExchangeID } from '../../exchange/ExchangeTypes'
import { TradeEntity, TradeStatus } from '../../persistence/Entities'
import { Badge, Button, ConfirmDialog, EmptyState, IconButton, Section, Segmented, Spinner } from '../../ui/components'
import { useObservable } from '../../ui/Observable'
import { useStrings } from '../../ui/strings'
import { HowToButton } from '../../ui/tutorial/Tutorial'
import { LotCalcDraft } from '../Calculators'
import { useEnvironment } from '../EnvironmentContext'
import { TradeInsights } from '../TradeInsights'
import { TradePrompt } from '../TradePrompt'
import { formatDecimal, formatMoney, formatPrice, formatSignedMoney, parseDecimal } from '../Formatting'
import {
  JournalBoard, type PlanningColumn, PlanningBoard, type PlanningScope, PnLSimulation, TradeDirections, TradeFigures, TradeJournal,
  type TradeTotals,
} from '../TradeJournal'
import type { InstrumentDetail } from '../ViewModels'
import { ExchangeMenu, InstrumentIcon, profitTone, useFamilyDisplayName } from './Common'
import { FuturesPaths } from './FuturesCommon'
import { AiPromptDialog } from './AiPrompt'
import { PlanningInsights } from './PlanningInsights'
import { PnLDialog } from './PnLChart'
import { DepositField, DepositSwitch } from './Deposits'
import { JournalSummaryView } from './JournalSummary'
import { Deposits } from '../Deposits'
import { useRowContextMenu } from './RowContextMenu'
import { TradeEditorDialog, TradeStatusSwitch, formatRewardToRisk } from './TradeCommon'
import { JournalTutorial, PlanningTutorial } from './TradeTutorials'
import './Trades.css'

/*
 * The futures tab's per-exchange tools (product owner, 2026-11-21): the trade journal and trade
 * planning. Both sit in the right pane under the tool picker, beside the favorites; the exchange rides
 * in the query (`/futures/planning?exchange=moex`).
 */

/** The exchange of `?exchange=`, else the selected one; selecting it, so the favorites beside match. */
function useRouteExchange(): ExchangeID {
  const env = useEnvironment()
  const [params] = useSearchParams()
  const named = ExchangeID.fromRawValue(params.get('exchange') ?? '')
  const exchange = named && env.availableExchanges.includes(named) ? named : env.selectedExchange
  useEffect(() => {
    if (env.selectedExchange !== exchange) env.selectedExchange = exchange
  }, [env, exchange])
  return exchange
}

/** The page's top: its title, the exchange it shows (switchable) and the help. */
function ToolFrame({ exchange, tool, help, children }: {
  exchange: ExchangeID
  tool: 'journal' | 'planning'
  help?: ReactNode
  children: ReactNode
}) {
  const { t } = useStrings()
  const env = useEnvironment()
  const navigate = useNavigate()
  return (
    <div className="page trades-page">
      <header className="trades-title">
        <h1>{t(tool === 'journal' ? 'journal_title' : 'web_planning_title')}</h1>
        <ExchangeMenu
          selected={exchange}
          options={env.availableExchanges}
          onSelect={(it) => navigate(FuturesPaths.exchangeTool(tool, it), { replace: true })}
          testId={`${tool}.exchange`}
        />
        <DepositSwitch exchange={exchange} testId={`${tool}.depositSwitch`} />
        {help && <span className="trades-title__end">{help}</span>}
      </header>
      {children}
    </div>
  )
}

/** The tick a trade's prices show with: its snapshot. */
const tickOf = (trade: TradeEntity) => (trade.minStep.gt(0) ? trade.minStep : ONE)

/** Load the trade into the lot calculator's draft for its contract and open it there. */
function useOpenInCalculator(exchange: ExchangeID): (trade: TradeEntity) => void {
  const env = useEnvironment()
  const navigate = useNavigate()
  return (trade) => {
    const draft = LotCalcDraft({
      isLong: TradeDirections.of(trade) === 'LONG',
      entryText: trade.entryPrice.toString(),
      stopText: trade.stopPrice.toString(),
      riskPreset: null,
      customRiskText: trade.riskPercent.times(100).toString(),
      takeProfits: trade.takeProfits.map((it) => ({ priceText: it.price.toString(), lotsText: it.lots == null ? '' : String(it.lots) })),
    })
    const preset = ['1', '2', '3', '5'].find((it) => trade.riskPercent.times(100).eq(it))
    const payload = LotCalcDraft.encode(preset ? { ...draft, riskPreset: preset, customRiskText: '' } : draft)
    void env.calcDrafts
      .save({ exchangeIDRaw: trade.exchangeIDRaw, symbol: trade.symbol, kindRaw: 'lot', payload })
      .then(() => navigate(FuturesPaths.workspace({ exchange, family: trade.family, symbol: trade.symbol }, 'lot')))
  }
}

/** A trade's "more" menu: edit (not once completed), open in the calculator, delete (confirmed). */
function useTradeMenu(exchange: ExchangeID, onEdit: (trade: TradeEntity) => void) {
  const { t } = useStrings()
  const env = useEnvironment()
  const menu = useRowContextMenu()
  const openInCalculator = useOpenInCalculator(exchange)
  const [deleting, setDeleting] = useState<TradeEntity | null>(null)
  const open = (trade: TradeEntity) => menu.open([
    ...(TradeEntity.isActive(trade) ? [{ label: t('action_edit'), icon: <Pencil size={16} />, onSelect: () => onEdit(trade) }] : []),
    ...(TradeEntity.isOpen(trade) ? [{
      label: t(trade.stopAtBreakeven ? 'web_action_breakeven_undo' : 'web_action_breakeven'),
      icon: trade.stopAtBreakeven ? <ShieldOff size={16} /> : <ShieldCheck size={16} />,
      onSelect: () => void env.trades.setStopAtBreakeven(trade, !trade.stopAtBreakeven),
    }] : []),
    { label: t('web_action_open_in_calculator'), icon: <Calculator size={16} />, onSelect: () => openInCalculator(trade) },
    { label: t('action_delete'), icon: <Trash2 size={16} />, destructive: true, onSelect: () => setDeleting(trade) },
  ])
  const element = (
    <>
      {menu.element}
      <ConfirmDialog
        open={deleting != null}
        title={t('web_delete_trade_title')}
        confirmLabel={t('action_delete')}
        destructive
        onConfirm={() => { if (deleting) void env.trades.delete(deleting) }}
        onClose={() => setDeleting(null)}
      />
    </>
  )
  return { open, element }
}

/** The editor dialog's target: a new trade on a column's contract, or a trade to edit. */
interface EditorTarget {
  readonly detail: InstrumentDetail
  readonly trade: TradeEntity | null
}

const detailOf = (exchange: ExchangeID, column: Pick<PlanningColumn, 'family' | 'symbol' | 'expiration'>): InstrumentDetail =>
  ({ exchange, family: column.family, symbol: column.symbol, expiration: column.expiration, iconUrl: null })

// Planning

/** `/futures/planning?exchange=moex`: the trades not completed yet, a column per contract, and their sums. */
export function FuturesPlanningRoute() {
  const { t, plural } = useStrings()
  const env = useEnvironment()
  const navigate = useNavigate()
  const exchange = useRouteExchange()
  const raw = ExchangeID.info(exchange).rawValue
  const currency = ExchangeID.info(exchange).currencyCode
  useObservable(env)
  const allTrades = useLiveQuery(() => env.trades.trades(raw), [env, raw])
  const watchlist = useLiveQuery(() => env.watchlist.watchlist(raw), [env, raw])
  // The selected deposit's trades and balance (product owner, 2026-11-22: planning per deposit).
  const selectedDeposit = env.selectedDeposit(exchange)
  const trades = allTrades?.filter((it) => env.depositOwns(exchange, selectedDeposit.id, it))
  const depositText = selectedDeposit.balanceText
  const deposit = parseDecimal(depositText)
  const [scope, setScope] = useState(() => env.planningScope)
  const [thresholds, setThresholds] = useState(() => env.insightThresholds)
  const [chart, setChart] = useState(false)
  const [prompt, setPrompt] = useState(false)
  const familyName = useFamilyDisplayName()
  const [editor, setEditor] = useState<EditorTarget | null>(null)
  const [tutorial, setTutorial] = useState(false)
  const menu = useTradeMenu(exchange, (trade) => setEditor({ detail: detailOf(exchange, { ...trade, expiration: null }), trade }))

  const help = <HowToButton onClick={() => setTutorial(true)} compact />
  const frame = (content: ReactNode) => (
    <ToolFrame exchange={exchange} tool="planning" help={help}>
      {content}
      {tutorial && <PlanningTutorial onClose={() => setTutorial(false)} />}
    </ToolFrame>
  )
  if (trades === undefined || watchlist === undefined) return frame(<Spinner />)
  const board = PlanningBoard.build({ exchange, trades, watchlist, scope })
  const counted = PnLSimulation.trades(board, scope)
  const insights = TradeInsights.of({ exchange, board, scope, deposit, now: Temporal.Now.instant(), thresholds })
  const promptText = () => counted.length === 0
    ? null
    : TradePrompt.build({ strings: { t, plural }, exchange, currency, deposit, scope, trades: counted, familyName })

  return frame(
    <>
      <PlanningSummary
        totals={board.totals}
        hiddenCount={board.hiddenCount}
        onChart={() => setChart(true)}
        onPrompt={() => setPrompt(true)}
        scope={scope}
        onScope={(value) => {
          setScope(value)
          env.planningScope = value
        }}
        currency={currency}
        deposit={deposit}
        depositInput={
          <DepositField
            exchange={exchange}
            value={depositText}
            onChange={(text) => env.setDepositText(exchange, 'futures', text)}
            testId="planning.deposit"
            className="trades-deposit"
            switchable={false}
          />
        }
      />
      {counted.length > 0 && (
        <PlanningInsights
          insights={insights}
          currency={currency}
          thresholds={thresholds}
          onThresholds={(value) => {
            setThresholds(value)
            env.insightThresholds = value
          }}
        />
      )}
      {board.columns.length === 0
        ? (
          <EmptyState
            icon={<ClipboardList size={40} />}
            title={t('web_planning_empty_title')}
            description={t('web_planning_empty_description')}
            action={
              // The favorites live with the calculators: open them there, search focused.
              <Button variant="filled" icon={<Search size={18} />} onClick={() => navigate(FuturesPaths.exchange(exchange, { favorites: 'search' }))} data-testid="planning.empty.add">
                {t('action_add_to_watchlist')}
              </Button>
            }
          />
        )
        : (
          <div className="planning-board" data-testid="planning.board">
            {board.columns.map((column) => (
              <PlanningColumnView
                key={column.symbol}
                column={column}
                currency={currency}
                deposit={deposit}
                onAdd={() => setEditor({ detail: detailOf(exchange, column), trade: null })}
                onEdit={(trade) => setEditor({ detail: detailOf(exchange, column), trade })}
                onMore={menu.open}
              />
            ))}
          </div>
        )}
      <p className="section__footer muted">{t('web_planning_footer')}</p>
      {board.totals.withoutTakeProfit > 0 && board.totals.count > 0 && (
        <span className="muted trades-note">{plural('web_planning_without_take_profit', board.totals.withoutTakeProfit)}</span>
      )}
      {menu.element}
      {prompt && (
        <AiPromptDialog
          text={promptText()}
          onClose={() => setPrompt(false)}
        />
      )}
      {chart && (
        <PnLDialog
          open
          onClose={() => setChart(false)}
          trades={counted}
          deposit={deposit}
          currency={currency}
        />
      )}
      {editor && (
        <TradeEditorDialog
          key={editor.trade?.id ?? editor.detail.symbol}
          detail={editor.detail}
          trade={editor.trade}
          onClose={() => setEditor(null)}
        />
      )}
    </>,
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

/** [amount] as a share of [deposit] ("1,94 %"), or null without a deposit. */
function shareOf(amount: Decimal, deposit: Decimal | null): string | null {
  if (deposit == null || deposit.lte(0)) return null
  return `${formatDecimal(amount.times(100).div(deposit).toDecimalPlaces(2))} %`
}

/**
 * The sums of the trades that count (the scope's, hidden ones left out) on a card of their own above
 * the board: amounts large, shares of the typed deposit on a line below them.
 */
function PlanningSummary({ totals, hiddenCount, onChart, onPrompt, scope, onScope, currency, deposit, depositInput }: {
  totals: TradeTotals
  hiddenCount: number
  onChart: () => void
  onPrompt: () => void
  scope: PlanningScope
  onScope: (scope: PlanningScope) => void
  currency: string
  deposit: Decimal | null
  depositInput: ReactNode
}) {
  const { t, plural } = useStrings()
  const ofDeposit = (amount: Decimal) => {
    const share = shareOf(amount, deposit)
    return share && t('web_planning_share_of_deposit', share)
  }
  const noTakeProfit = totals.count === totals.withoutTakeProfit
  return (
    <section className="planning-summary" data-testid="planning.totals">
      <header className="planning-summary__head">
        <h2 className="planning-summary__title">{t('web_planning_totals')}</h2>
        <div className="planning-summary__actions">
          <Button variant="tonal" icon={<ChartLine size={18} />} onClick={onChart} data-testid="planning.pnl">{t('web_pnl_open')}</Button>
          <Button variant="tonal" icon={<Sparkles size={18} />} onClick={onPrompt} data-testid="planning.aiPrompt">{t('web_ai_open')}</Button>
        </div>
        <div className="planning-summary__scope">
          <span className="planning-summary__scope-label" aria-hidden>{t('web_planning_scope')}</span>
          <Segmented<PlanningScope>
            options={[
              { value: 'open', label: t('web_planning_scope_open') },
              { value: 'all', label: t('web_planning_scope_all') },
            ]}
            value={scope}
            onChange={onScope}
            label={t('web_planning_scope')}
            testIdPrefix="planning.scope."
          />
        </div>
      </header>
      <div className="trades-stats planning-summary__stats">
        {depositInput}
        <Stat
          label={t('web_planning_trades')}
          value={String(totals.count)}
          sub={[
            scope === 'all' ? t('web_planning_trades_value', totals.openCount, totals.plannedCount) : null,
            hiddenCount > 0 ? plural('web_planning_hidden_count', hiddenCount) : null,
          ].filter(Boolean).join('\n') || null}
          testId="planning.totals.count"
        />
        <Stat
          label={t('web_field_risk_at_stops')}
          value={formatMoney(totals.risk, currency)}
          sub={[
            ofDeposit(totals.risk),
            totals.breakevenCount > 0 ? plural('web_planning_breakeven_count', totals.breakevenCount) : null,
          ].filter(Boolean).join('\n') || null}
          testId="planning.totals.risk"
        />
        <Stat label={t('field_margin_short')} value={formatMoney(totals.margin, currency)} sub={ofDeposit(totals.margin)} testId="planning.totals.margin" />
        <Stat
          label={t('web_field_profit_at_take_profits')}
          value={noTakeProfit ? '—' : formatSignedMoney(totals.takeProfit, currency)}
          sub={noTakeProfit ? null : ofDeposit(totals.takeProfit)}
          tone={noTakeProfit ? undefined : profitTone(totals.takeProfit)}
          testId="planning.totals.profit"
        />
        <Stat label={t('web_field_reward_to_risk')} value={totals.rewardToRisk ? formatRewardToRisk(totals.rewardToRisk) : '—'} />
        <Stat label={t('web_field_positions_value')} value={formatMoney(totals.positionValue, currency)} />
      </div>
    </section>
  )
}

/** One contract: its header with "+", its sums, then its trades. */
function PlanningColumnView({ column, currency, deposit, onAdd, onEdit, onMore }: {
  column: PlanningColumn
  currency: string
  deposit: Decimal | null
  onAdd: () => void
  onEdit: (trade: TradeEntity) => void
  onMore: (trade: TradeEntity) => (event: MouseEvent) => void
}) {
  const { t } = useStrings()
  const familyName = useFamilyDisplayName()
  const totals = column.totals
  return (
    <section className="planning-column" data-testid="planning.column">
      <header className="planning-column__head">
        <InstrumentIcon family={column.family} size={32} />
        <span className="planning-column__titles">
          <span className="planning-column__name">{familyName(column.family)}</span>
          <span className="planning-column__symbol">
            {column.symbol}
            {!column.isFavorite && <Badge>{t('web_planning_not_favorite')}</Badge>}
          </span>
        </span>
        <IconButton label={`${t('web_planning_add_trade')}: ${column.symbol}`} className="planning-column__add" onClick={onAdd} data-testid="planning.add">
          <Plus size={20} />
        </IconButton>
      </header>
      <div className="planning-column__totals trade-cell__lines">
        <Line label={t('field_lots')} value={String(totals.lots)} />
        <Line label={t('field_risk')} value={formatMoney(totals.risk, currency)} />
        <Line label={t('web_planning_risk_share')} value={shareOf(totals.risk, deposit) ?? '—'} testId="planning.column.riskShare" />
        <Line label={t('field_margin_short')} value={formatMoney(totals.margin, currency)} />
        <Line
          label={t('web_take_profit')}
          value={totals.count === totals.withoutTakeProfit ? '—' : formatSignedMoney(totals.takeProfit, currency)}
          tone={totals.count === totals.withoutTakeProfit ? undefined : profitTone(totals.takeProfit)}
        />
      </div>
      <div className="planning-column__trades">
        {column.trades.length === 0 && (
          <button type="button" className="planning-column__empty" onClick={onAdd}>
            <Plus size={16} />
            {t('web_planning_add_trade')}
          </button>
        )}
        {column.trades.map((trade) => (
          <TradeCell key={trade.id} trade={trade} currency={currency} onEdit={() => onEdit(trade)} onMore={onMore(trade)} />
        ))}
      </div>
    </section>
  )
}

/** A label and its value on one line, the value right-aligned. */
function Line({ label, value, tone, testId }: { label: string; value: string; tone?: 'buy' | 'sell'; testId?: string }) {
  return (
    <span className="trade-line" data-testid={testId}>
      <span className="muted">{label}</span>
      <span className={tone}>{value}</span>
    </span>
  )
}

/** A trade on the board: direction, lots and status; prices; figures; hide/show, and more. */
function TradeCell({ trade, currency, onEdit, onMore }: {
  trade: TradeEntity
  currency: string
  onEdit: () => void
  onMore: (event: MouseEvent) => void
}) {
  const { t, plural } = useStrings()
  const env = useEnvironment()
  const figures = TradeFigures.of(trade)
  const tick = tickOf(trade)
  const isLong = TradeDirections.of(trade) === 'LONG'
  return (
    <article
      className={trade.isHidden ? 'trade-cell trade-cell--hidden' : 'trade-cell'}
      onContextMenu={onMore}
      data-testid="planning.trade"
    >
      <div className="trade-cell__top">
        <span className={isLong ? 'buy trade-cell__side' : 'sell trade-cell__side'}>
          {t(isLong ? 'trade_direction_buy' : 'trade_direction_sell')} · {plural('lots_count_format', figures.lots)}
        </span>
        <TradeStatusSwitch trade={trade} />
      </div>
      <RealizedLine trade={trade} currency={currency} />
      <button type="button" className="trade-cell__body" onClick={onEdit} aria-label={`${t('action_edit')}: ${trade.symbol}`}>
        <span className="trade-cell__lines">
          <Line label={t('field_entry_price')} value={formatPrice(trade.entryPrice, tick)} />
          {figures.atBreakeven
            ? <Line label={t('field_stop_loss_price')} value={`${t('web_trade_breakeven')} · ${formatPrice(trade.entryPrice, tick)}`} tone="buy" testId="planning.trade.stop" />
            : <Line label={t('field_stop_loss_price')} value={formatPrice(trade.stopPrice, tick)} testId="planning.trade.stop" />}
          {trade.takeProfits.length > 0 && (
            <Line
              label={t(trade.takeProfits.length > 1 ? 'web_take_profits' : 'web_take_profit')}
              value={trade.takeProfits.map((it) => formatPrice(it.price, tick)).join(' · ')}
            />
          )}
        </span>
        <span className="trade-cell__lines trade-cell__figures">
          <Line label={t('field_risk')} value={formatMoney(figures.risk, currency)} />
          <Line label={t('field_margin_short')} value={formatMoney(figures.margin, currency)} />
          {figures.takeProfit && (
            <Line label={t('web_take_profit')} value={formatSignedMoney(figures.takeProfit.totalProfit, currency)} tone={profitTone(figures.takeProfit.totalProfit)} />
          )}
          {figures.rewardToRisk && <Line label={t('web_field_reward_to_risk')} value={formatRewardToRisk(figures.rewardToRisk)} />}
        </span>
      </button>
      <div className="trade-cell__actions">
        <div className="trade-cell__toggles">
          <button
            type="button"
            className="trade-cell__hide"
            onClick={() => void env.trades.setHidden(trade, !trade.isHidden)}
            aria-pressed={trade.isHidden}
            data-testid="planning.trade.hide"
          >
            {trade.isHidden ? <Eye size={16} /> : <EyeOff size={16} />}
            {t(trade.isHidden ? 'web_action_show' : 'web_action_hide')}
          </button>
          {TradeEntity.isOpen(trade) && (
            <button
              type="button"
              className="trade-cell__hide"
              onClick={() => void env.trades.setStopAtBreakeven(trade, !trade.stopAtBreakeven)}
              aria-pressed={trade.stopAtBreakeven}
              data-testid="planning.trade.breakeven"
            >
              {trade.stopAtBreakeven ? <ShieldOff size={16} /> : <ShieldCheck size={16} />}
              {t(trade.stopAtBreakeven ? 'web_action_breakeven_undo' : 'web_action_breakeven')}
            </button>
          )}
        </div>
        <IconButton label={t('web_more_actions')} onClick={onMore} data-testid="planning.trade.more">
          <MoreHorizontal size={18} />
        </IconButton>
      </div>
    </article>
  )
}

/** An open trade closed in part: "3 of 10 closed" and what those parts booked. */
function RealizedLine({ trade, currency }: { trade: TradeEntity; currency: string }) {
  const { t } = useStrings()
  const realized = TradeJournal.realized(trade)
  if (realized == null) return null
  return (
    <span className="trade-realized" data-testid="trade.realized">
      <span className="muted">{t('web_trade_closed_part', realized.lots, trade.lots)}</span>
      {realized.profit && <span className={profitTone(realized.profit)}>{formatSignedMoney(realized.profit, currency)}</span>}
    </span>
  )
}

// Journal

/** `/futures/journal?exchange=moex`: the exchange's trades by status, and the completed ones' results. */
export function FuturesJournalRoute() {
  const { t } = useStrings()
  const env = useEnvironment()
  const exchange = useRouteExchange()
  const raw = ExchangeID.info(exchange).rawValue
  const currency = ExchangeID.info(exchange).currencyCode
  useObservable(env)
  const allTrades = useLiveQuery(() => env.trades.trades(raw), [env, raw])
  // The journal is per deposit (product owner, 2026-11-22): the selected one's trades.
  const selectedDeposit = env.selectedDeposit(exchange)
  const trades = allTrades?.filter((it) => env.depositOwns(exchange, selectedDeposit.id, it))
  const [editor, setEditor] = useState<EditorTarget | null>(null)
  const [tutorial, setTutorial] = useState(false)
  const menu = useTradeMenu(exchange, (trade) => setEditor({ detail: detailOf(exchange, { ...trade, expiration: null }), trade }))
  const help = <HowToButton onClick={() => setTutorial(true)} compact />
  const tutorialElement = tutorial && <JournalTutorial onClose={() => setTutorial(false)} />

  if (trades === undefined) return <ToolFrame exchange={exchange} tool="journal" help={help}><Spinner />{tutorialElement}</ToolFrame>
  const board = JournalBoard.build(trades)
  const sections: [string, readonly TradeEntity[]][] = [
    ['web_trade_section_open', board.open],
    ['web_trade_section_planned', board.planned],
    ['web_trade_section_closed', board.closed],
  ]
  return (
    <ToolFrame exchange={exchange} tool="journal" help={help}>
      {trades.length === 0
        ? <EmptyState icon={<BookOpen size={40} />} title={t('empty_journal_title')} description={t('web_journal_empty_planned')} />
        : (
          <>
            <JournalSummaryView trades={trades} deposit={Deposits.balance(selectedDeposit)} currency={currency} />
            {sections.filter(([, list]) => list.length > 0).map(([title, list]) => (
              <Section key={title} title={t(title)} testId={`journal.${title}`}>
                <div className="journal-list">
                  {list.map((trade) => <JournalRow key={trade.id} trade={trade} currency={currency} onMore={menu.open(trade)} />)}
                </div>
              </Section>
            ))}
          </>
        )}
      {menu.element}
      {editor && (
        <TradeEditorDialog key={editor.trade?.id ?? editor.detail.symbol} detail={editor.detail} trade={editor.trade} onClose={() => setEditor(null)} />
      )}
      {tutorialElement}
    </ToolFrame>
  )
}

/** A journal row: the contract and the plan; the status (switchable) and, once completed, the result. */
function JournalRow({ trade, currency, onMore }: { trade: TradeEntity; currency: string; onMore: (event: MouseEvent) => void }) {
  const { t, plural } = useStrings()
  const familyName = useFamilyDisplayName()
  const tick = tickOf(trade)
  const isLong = TradeDirections.of(trade) === 'LONG'
  const status = TradeEntity.status(trade)
  const r = JournalBoard.rMultiple(trade)
  return (
    <div className="journal-row" onContextMenu={onMore} data-testid="journal.trade">
      <InstrumentIcon family={trade.family} size={36} />
      <div className="journal-row__main">
        <div className="journal-row__title">
          <span>{familyName(trade.family)}</span>
          <span className="muted">{trade.symbol}</span>
        </div>
        <div className="journal-row__plan">
          <span className={isLong ? 'buy' : 'sell'}>{t(isLong ? 'trade_direction_buy' : 'trade_direction_sell')}</span>
          {' · '}{plural('lots_count_format', trade.lots)}
          {' · '}{formatPrice(trade.entryPrice, tick)} → {TradeEntity.atBreakeven(trade) ? t('web_trade_breakeven') : formatPrice(trade.stopPrice, tick)}
          {trade.takeProfits.length > 0 && <> · TP {trade.takeProfits.map((it) => formatPrice(it.price, tick)).join(' · ')}</>}
        </div>
        {(trade.exits.length > 1 || (trade.exits.length === 1 && status !== TradeStatus.CLOSED)) && (
          <div className="journal-row__exits muted" data-testid="journal.trade.exits">
            {t('web_trade_exits')}: {trade.exits.map((it) =>
              `${plural('lots_count_format', it.lots)} × ${it.price ? formatPrice(it.price, tick) : t('web_trade_exit_no_price')}`).join(' · ')}
          </div>
        )}
        {status !== TradeStatus.CLOSED && <RealizedLine trade={trade} currency={currency} />}
      </div>
      <div className="journal-row__end">
        {status === TradeStatus.CLOSED
          ? (
            <>
              <span className={trade.profit ? profitTone(trade.profit) : 'muted'}>
                {trade.profit ? formatSignedMoney(trade.profit, currency) : t('web_trade_no_result')}
              </span>
              <span className="muted journal-row__exit">
                {trade.exitPrice && formatPrice(trade.exitPrice, tick)}
                {r && ` · ${formatDecimal(r.toDecimalPlaces(2))} R`}
              </span>
            </>
          )
          : <TradeStatusSwitch trade={trade} />}
      </div>
      <IconButton label={t('web_more_actions')} onClick={onMore} data-testid="journal.trade.more">
        <MoreHorizontal size={18} />
      </IconButton>
    </div>
  )
}
