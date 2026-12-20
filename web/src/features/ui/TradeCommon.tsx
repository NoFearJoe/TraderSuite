import { useEffect, useState, type ReactNode } from 'react'
import { ChevronsUpDown, Plus } from 'lucide-react'
import { type Decimal, ONE } from '../../core/decimal'
import { TradeEntity, TradeStatus } from '../../persistence/Entities'
import { Badge, Button, Dialog, ResultRow, TextField } from '../../ui/components'
import { useObservable } from '../../ui/Observable'
import { useStrings } from '../../ui/strings'
import type { TakeProfitDisplay, TakeProfitInput, TakeProfitPreview } from '../Calculators'
import { useEnvironment } from '../EnvironmentContext'
import { formatDecimal, formatMoney, formatPrice, formatSignedMoney, parseDecimal } from '../Formatting'
import { TradeDirections, TradeJournal } from '../TradeJournal'
import { TradePerformance } from '../../core/TradePerformance'
import { type InstrumentDetail, TradeEditorViewModel } from '../ViewModels'
import { profitTone, useResolve } from './Common'
import { useDepositName } from './Deposits'
import { useRowContextMenu } from './RowContextMenu'

/*
 * What the calculators, the journal and the planning screen share for trades: the status badge and
 * its switcher (closing asks for the exit price), the take-profit levels' chips, dialog and result
 * rows, and the dialog that adds or edits a trade.
 */

const STATUS_KEYS: Record<TradeStatus, string> = {
  planned: 'web_trade_status_planned',
  open: 'web_trade_status_open',
  closed: 'web_trade_status_closed',
}

const STATUS_TONES: Record<TradeStatus, 'neutral' | 'accent' | 'warning'> = {
  planned: 'neutral',
  open: 'accent',
  closed: 'neutral',
}

export function useStatusLabel(): (status: TradeStatus) => string {
  const { t } = useStrings()
  return (status) => t(STATUS_KEYS[status])
}

export function StatusBadge({ status }: { status: TradeStatus }) {
  const label = useStatusLabel()
  return <Badge tone={STATUS_TONES[status]}>{label(status)}</Badge>
}

/** "1 : 2,4": reward per unit of risk. */
export function formatRewardToRisk(ratio: Decimal): string {
  return `1 : ${formatDecimal(ratio.toDecimalPlaces(2))}`
}

/**
 * The status of a saved trade as a button: it lists the statuses the trade may move to and, for an open
 * trade with more than one lot left, closing a part of it. Completing asks for the exit price (and the
 * lots) first. A completed trade's status is final: a plain badge.
 */
export function TradeStatusSwitch({ trade, testId }: { trade: TradeEntity; testId?: string }) {
  const { t } = useStrings()
  const env = useEnvironment()
  const label = useStatusLabel()
  const menu = useRowContextMenu()
  const [closing, setClosing] = useState<'all' | 'part' | null>(null)
  const status = TradeEntity.status(trade)
  const next = TradeStatus.next(status)
  if (next.length === 0) return <StatusBadge status={status} />

  const move = (to: TradeStatus) => {
    if (to === TradeStatus.CLOSED) setClosing('all')
    else void TradeJournal.changeStatus(env.trades, trade, to)
  }
  const partial = status === TradeStatus.OPEN && TradeEntity.remainingLots(trade) > 1
  return (
    <>
      <button
        type="button"
        className={`trade-status trade-status--${status}`}
        aria-label={`${t('web_trade_status')}: ${label(status)}`}
        onClick={menu.open([
          ...next.map((it) => ({ label: label(it), onSelect: () => move(it) })),
          ...(partial ? [{ label: t('web_action_close_part'), onSelect: () => setClosing('part') }] : []),
        ])}
        data-testid={testId ?? 'trade.status'}
      >
        {label(status)}
        <ChevronsUpDown size={14} />
      </button>
      {menu.element}
      <CloseTradeDialog trade={closing ? trade : null} part={closing === 'part'} onClose={() => setClosing(null)} />
    </>
  )
}

/**
 * Completing a trade, whole or in part (product owner, 2026-11-22). An open trade asks how many lots
 * close: fewer than it holds closes that part and keeps the trade open; all of them completes it. The
 * exit price books the part's result, shown as it is typed; left blank, the part closes without one.
 * A planned trade closes whole. [part] starts the lots blank instead of at everything left.
 */
export function CloseTradeDialog({ trade, part = false, onClose }: { trade: TradeEntity | null; part?: boolean; onClose: () => void }) {
  const { t, plural } = useStrings()
  const env = useEnvironment()
  const [text, setText] = useState('')
  const [lotsText, setLotsText] = useState('')
  const remaining = trade ? TradeEntity.remainingLots(trade) : 0
  const splittable = trade != null && TradeEntity.status(trade) === TradeStatus.OPEN && remaining > 1
  useEffect(() => {
    if (!trade) return
    setText('')
    setLotsText(part ? '' : String(TradeEntity.remainingLots(trade)))
  }, [trade, part])
  const exit = parseDecimal(text)
  const invalidPrice = text.trim() !== '' && (exit == null || exit.lte(0))
  const typedLots = parseDecimal(lotsText)
  const lots = splittable ? (typedLots != null && typedLots.isInteger() ? typedLots.toNumber() : null) : remaining
  const invalidLots = splittable && lotsText.trim() !== '' && (lots == null || lots <= 0 || lots > remaining)
  const ready = !invalidPrice && lots != null && lots > 0 && lots <= remaining
  const done = () => {
    if (!trade || !ready) return
    void TradeJournal.exit(env.trades, trade, lots, exit)
    onClose()
  }
  const preview = trade && ready && exit != null
    ? TradePerformance.profit({
      direction: TradeDirections.of(trade),
      entry: trade.entryPrice,
      exit,
      lots,
      minStep: trade.minStep,
      stepPrice: trade.stepPrice,
      commissionRoundTripPerLot: trade.commissionRoundTripPerLot,
    })
    : null
  const whole = lots == null || lots >= remaining
  const currency = trade?.currencyCode || ''
  return (
    <Dialog
      open={trade != null}
      onClose={onClose}
      title={t(splittable && !whole ? 'web_close_part_title' : 'close_trade_title')}
      actions={
        <>
          <Button variant="text" onClick={onClose}>{t('action_cancel')}</Button>
          <Button variant="filled" disabled={!ready} onClick={done} data-testid="trade.close.done">
            {whole ? t('web_action_complete_trade') : plural('web_action_close_lots', lots as number)}
          </Button>
        </>
      }
    >
      {splittable && (
        <TextField
          label={t('field_lots')}
          value={lotsText}
          onChange={setLotsText}
          decimal
          autoFocus={part}
          onEnter={done}
          hint={trade && trade.exits.length > 0
            ? t('web_close_lots_hint_partial', remaining, trade.lots)
            : t('web_close_lots_hint', remaining)}
          error={invalidLots ? t('web_close_lots_error', remaining) : null}
          testId="trade.close.lots"
          suffix={(
            <button
              type="button"
              className={lotsText.trim() === String(remaining) ? 'tp-all tp-all--on' : 'tp-all'}
              onClick={() => setLotsText(String(remaining))}
              data-testid="trade.close.allLots"
            >
              {t('web_take_profit_all_lots', remaining)}
            </button>
          )}
        />
      )}
      <TextField
        label={t('field_exit_price')}
        value={text}
        onChange={setText}
        decimal
        autoFocus={!part}
        onEnter={done}
        hint={t(whole ? 'web_close_trade_hint' : 'web_close_part_hint')}
        error={invalidPrice ? t('error_enter_exit_price') : null}
        testId="trade.close.exit"
      />
      {preview && (
        <div data-testid="trade.close.preview">
          <ResultRow
            label={`${t('web_close_result')} · ${plural('lots_count_format', lots as number)}`}
            value={formatSignedMoney(preview, currency)}
            tone={profitTone(preview)}
          />
        </div>
      )}
    </Dialog>
  )
}

/** What the take-profit dialog is editing: a level, or a new one when the id is null. */
export interface TakeProfitEditor {
  readonly id: string | null
  readonly price: string
  readonly lots: string
}

/** The take-profit levels as one row of "price × lots" chips ("price" alone for an even share), plus an add chip. */
export function TakeProfitRow({ levels, onEdit, hint }: {
  levels: readonly TakeProfitInput[]
  onEdit: (editor: TakeProfitEditor) => void
  hint?: string
}) {
  const { t } = useStrings()
  return (
    <div className="calc-legs" data-testid="calc.takeProfits">
      <span className="calc-chip__caption">{t(levels.length > 1 ? 'web_take_profits' : 'web_take_profit')}</span>
      <div className="calc-legs__row">
        {levels.map((level) => (
          <button
            key={level.id}
            type="button"
            className="calc-leg"
            onClick={() => onEdit({ id: level.id, price: level.priceText, lots: level.lotsText })}
            data-testid="calc.takeProfit"
          >
            {level.lotsText.trim() ? `${level.priceText || '—'} × ${level.lotsText.trim()}` : level.priceText || '—'}
          </button>
        ))}
        <button type="button" className="calc-leg" onClick={() => onEdit({ id: null, price: '', lots: '' })} data-testid="calc.addTakeProfit">
          <Plus size={16} />
          {t('web_action_add_take_profit')}
        </button>
      </div>
      {hint && levels.length > 0 && <span className="calc-legs__hint muted">{hint}</span>}
    </div>
  )
}

export function TakeProfitDialog({ editor, onCommit, onRemove, onClose, onStep, preview, currency }: {
  editor: TakeProfitEditor | null
  onCommit: (id: string | null, price: string, lots: string) => void
  onRemove: (id: string) => void
  onClose: () => void
  /** ↑/↓ in the price field: the text stepped by ticks, or null. */
  onStep?: ((text: string, steps: number) => string | null) | null
  /** The level's profit and free lots as typed (the calculator's `takeProfitPreview`). */
  preview: (id: string | null, price: string, lots: string) => TakeProfitPreview
  currency: string
}) {
  const { t, plural } = useStrings()
  const [price, setPrice] = useState('')
  const [lots, setLots] = useState('')
  useEffect(() => {
    setPrice(editor?.price ?? '')
    setLots(editor?.lots ?? '')
  }, [editor])
  const done = () => {
    if (editor) onCommit(editor.id, price, lots)
    onClose()
  }
  const shown = editor ? preview(editor.id, price, lots) : null
  const freeLots = shown?.freeLots ?? null
  const allLots = freeLots != null && freeLots > 0 ? String(freeLots) : null
  return (
    <Dialog
      open={editor != null}
      onClose={onClose}
      title={t('web_take_profit')}
      actions={
        <>
          {editor?.id != null && (
            <Button variant="danger" onClick={() => { onRemove(editor.id as string); onClose() }}>{t('action_delete')}</Button>
          )}
          <Button variant="text" onClick={onClose}>{t('action_cancel')}</Button>
          <Button variant="filled" onClick={done} data-testid="takeProfit.done">{t('action_done')}</Button>
        </>
      }
    >
      <TextField
        label={t('web_take_profit_price')}
        value={price}
        onChange={setPrice}
        decimal
        autoFocus
        onEnter={done}
        onStep={onStep ? ((steps) => {
          const next = onStep(price, steps)
          if (next) setPrice(next)
        }) : undefined}
        testId="takeProfit.price"
      />
      <TextField
        label={t('field_lots')}
        value={lots}
        onChange={setLots}
        decimal
        onEnter={done}
        hint={t('web_take_profit_lots_hint')}
        testId="takeProfit.lots"
        suffix={allLots && (
          <button
            type="button"
            className={lots.trim() === allLots ? 'tp-all tp-all--on' : 'tp-all'}
            onClick={() => setLots(allLots)}
            data-testid="takeProfit.allLots"
          >
            {t('web_take_profit_all_lots', freeLots as number)}
          </button>
        )}
      />
      {shown && <TakeProfitPreviewView preview={shown} currency={currency} plural={plural} t={t} />}
    </Dialog>
  )
}

/** The dialog's live result: this level's profit and lots, and every level's total when there are more. */
function TakeProfitPreviewView({ preview, currency, t, plural }: {
  preview: TakeProfitPreview
  currency: string
  t: ReturnType<typeof useStrings>['t']
  plural: ReturnType<typeof useStrings>['plural']
}) {
  const { display, index } = preview
  if (preview.positionLots == null) return <div className="calc-status muted calc-tp-note">{t('web_take_profit_preview_waiting')}</div>
  if (display.kind === 'none' || display.kind === 'incomplete') return null
  if (display.kind === 'invalid') return <div className="calc-status sell calc-tp-note" role="alert">{t(display.message, ...display.args)}</div>
  const leg = display.plan.legs[index]
  if (leg == null) return null
  return (
    <div className="calc-details calc-tp calc-tp--wrap" data-testid="takeProfit.preview">
      <DetailRow
        label={`${t('web_field_profit_at_take_profit')} · ${plural('lots_count_format', leg.lots)}`}
        value={formatSignedMoney(leg.profit, currency)}
        tone={profitTone(leg.profit)}
      />
      {display.plan.legs.length > 1 && (
        <DetailRow label={t('web_field_profit_at_take_profits')} value={formatSignedMoney(display.plan.totalProfit, currency)} tone={profitTone(display.plan.totalProfit)} />
      )}
      {display.rewardToRisk && <DetailRow label={t('web_field_reward_to_risk')} value={formatRewardToRisk(display.rewardToRisk)} />}
    </div>
  )
}

function DetailRow({ label, value, tone }: { label: ReactNode; value: string; tone?: 'buy' | 'sell' }) {
  return (
    <div className="calc-detail">
      <span className="muted">{label}</span>
      <span className={tone ? `calc-detail__value ${tone}` : 'calc-detail__value'}>{value}</span>
    </div>
  )
}

/**
 * The take-profit part of a result: one row per level ("Take profit 2 · 3 lots"), the total and the
 * reward to risk when there is more than one level, lots no level closes, or what's wrong.
 */
export function TakeProfitResult({ display, currency, tick }: { display: TakeProfitDisplay | null; currency: string; tick: Decimal | null }) {
  const { t, plural } = useStrings()
  if (display == null || display.kind === 'none') return null
  if (display.kind === 'incomplete') return <div className="calc-status muted calc-tp-note">{t('web_take_profit_incomplete')}</div>
  if (display.kind === 'invalid') return <div className="calc-status sell calc-tp-note" role="alert">{t(display.message, ...display.args)}</div>
  const { plan, rewardToRisk } = display
  const single = plan.legs.length === 1
  return (
    <div className="calc-details calc-tp" data-testid="calc.takeProfitResult">
      {plan.legs.map((leg, index) => (
        <DetailRow
          key={index}
          label={single
            ? `${t('web_field_profit_at_take_profit')} · ${plural('lots_count_format', leg.lots)}`
            : `${t('web_take_profit_short', index + 1)} ${formatPrice(leg.price, tick ?? ONE)} · ${plural('lots_count_format', leg.lots)}`}
          value={formatSignedMoney(leg.profit, currency)}
          tone={profitTone(leg.profit)}
        />
      ))}
      {!single && (
        <DetailRow label={t('web_field_profit_at_take_profits')} value={formatSignedMoney(plan.totalProfit, currency)} tone={profitTone(plan.totalProfit)} />
      )}
      {plan.unassignedLots > 0 && <DetailRow label={t('web_take_profit_unassigned')} value={plural('lots_count_format', plan.unassignedLots)} />}
      {rewardToRisk && <DetailRow label={t('web_field_reward_to_risk')} value={formatRewardToRisk(rewardToRisk)} />}
    </div>
  )
}

/**
 * The planning screen's trade dialog for one contract: the lot calculator's inputs (deposit and risk
 * shared with it), the sized lots, take-profits, and the status of a new trade. On a trade it edits it.
 */
export function TradeEditorDialog({ detail, trade, onClose }: {
  detail: InstrumentDetail
  trade: TradeEntity | null
  onClose: () => void
}) {
  const { t, plural } = useStrings()
  const env = useEnvironment()
  const label = useStatusLabel()
  const [model] = useState(() => new TradeEditorViewModel(detail, env, trade))
  useObservable(model)
  useObservable(model.session)
  useObservable(useEnvironment())
  const depositName = useDepositName()
  const [editor, setEditor] = useState<TakeProfitEditor | null>(null)
  useEffect(() => { void model.load() }, [model])
  const inputs = model.inputs
  const session = model.session
  const outcome = model.outcome
  const result = model.result
  const tick = session.spec?.minStep ?? null
  // A trade closed in part: the figures count only the lots still held, as the planning board does.
  const held = model.heldFigures
  const takeProfit: TakeProfitDisplay | null = held && result?.takeProfit.kind === 'plan'
    ? (held.takeProfit ? { kind: 'plan', plan: held.takeProfit, rewardToRisk: held.rewardToRisk } : { kind: 'none' })
    : result?.takeProfit ?? null
  const resolve = useResolve()
  const error = session.specError ?? (outcome.kind === 'invalid' ? { key: outcome.message } : null) ?? model.saveError
  const save = async () => {
    if (await model.save()) onClose()
  }

  return (
    <>
      <Dialog
        open
        onClose={onClose}
        title={`${t(trade ? 'web_trade_dialog_edit' : 'web_trade_dialog_add')} · ${detail.symbol}`}
        actions={
          <>
            <Button variant="text" onClick={onClose}>{t('action_cancel')}</Button>
            <Button variant="filled" disabled={model.plan == null || model.isSaving} onClick={() => void save()} data-testid="tradeEditor.save">
              {t('action_save')}
            </Button>
          </>
        }
      >
        <div className="trade-editor">
          <div className="trade-editor__row">
            <button
              type="button"
              className={`trade-editor__direction ${inputs.direction === 'LONG' ? 'buy' : 'sell'}`}
              onClick={() => void model.edit((it) => { it.direction = it.direction === 'LONG' ? 'SHORT' : 'LONG' })}
              data-testid="tradeEditor.direction"
            >
              {t(inputs.direction === 'LONG' ? 'trade_direction_buy' : 'trade_direction_sell')}
              <ChevronsUpDown size={14} />
            </button>
            {trade == null && (
              <select
                className="trade-editor__status"
                value={model.status}
                aria-label={t('web_trade_status')}
                onChange={(e) => model.setStatus(e.target.value as TradeStatus)}
                data-testid="tradeEditor.status"
              >
                {TradeStatus.active.map((it) => <option key={it} value={it}>{label(it)}</option>)}
              </select>
            )}
          </div>
          <div className="trade-editor__fields">
            <TextField label={t('field_entry_price')} value={inputs.entryText} onChange={(v) => void model.edit((it) => { it.entryText = v })} decimal autoFocus testId="tradeEditor.entry" />
            <TextField label={t('field_stop_loss_price')} value={inputs.stopText} onChange={(v) => void model.edit((it) => { it.stopText = v })} decimal testId="tradeEditor.stop" />
            <TextField
              label={`${depositName(session.deposit)}, ${session.currency}`}
              value={session.depositText}
              onChange={(v) => session.setDepositText(v)}
              decimal
              testId="tradeEditor.deposit"
            />
            <TextField
              label={t('field_risk_percent')}
              value={inputs.riskChoice.kind === 'preset' ? inputs.riskChoice.percent.toString() : inputs.customRiskText}
              onChange={(v) => void model.edit((it) => {
                it.riskChoice = { kind: 'custom' }
                it.customRiskText = v
              })}
              decimal
              suffix="%"
              testId="tradeEditor.risk"
            />
          </div>
          <TakeProfitRow levels={inputs.takeProfits} onEdit={setEditor} />
          <div className="trade-editor__result">
            {error
              ? <div className="calc-status sell" role="alert">{resolve(error)}</div>
              : (
                held && result
                  ? (
                    <div className="calc-details" data-testid="tradeEditor.held">
                      <DetailRow label={t('field_lots')} value={t('web_trade_held_lots', held.lots, result.lots)} />
                      <DetailRow label={t('field_loss_at_stop')} value={formatMoney(held.risk, session.currency)} />
                      <DetailRow label={t('field_margin_short')} value={formatMoney(held.margin, session.currency)} />
                    </div>
                  )
                  : (
                    <div className="calc-details">
                      <DetailRow label={t('field_lots')} value={result ? plural('lots_count_format', result.lots) : '—'} />
                      <DetailRow label={t('field_loss_at_stop')} value={result ? formatMoney(result.lossAtStop, session.currency) : '—'} />
                      <DetailRow label={t('field_margin_short')} value={result ? formatMoney(result.margin, session.currency) : '—'} />
                    </div>
                  )
              )}
            <TakeProfitResult display={takeProfit} currency={session.currency} tick={tick} />
            {held && <span className="muted trade-editor__note">{t('web_trade_dialog_held_note')}</span>}
            <span className="muted trade-editor__note">{t('web_trade_dialog_lots_note')}</span>
          </div>
        </div>
      </Dialog>
      <TakeProfitDialog
        editor={editor}
        onCommit={(id, price, lots) => void model.edit((it) => it.commitTakeProfit(id, price, lots))}
        onRemove={(id) => void model.edit((it) => it.removeTakeProfit(id))}
        onClose={() => setEditor(null)}
        preview={(id, price, lots) => model.takeProfitPreview(id, price, lots)}
        currency={session.currency}
      />
    </>
  )
}
