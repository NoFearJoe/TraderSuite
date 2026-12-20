import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import {
  ArrowRightLeft, BookmarkPlus, Check, ChevronsUpDown, CircleAlert, Eraser, Info, Plus, Trash2, TriangleAlert,
} from 'lucide-react'
import type { TradeDirection } from '../../core/TradeDirection'
import { type Decimal, ONE } from '../../core/decimal'
import { Button, Dialog, IconButton, Segmented, TextField } from '../../ui/components'
import { useObservable } from '../../ui/Observable'
import { useStrings } from '../../ui/strings'
import {
  type AveragingLeg, AveragingLeg as Leg, AveragingCalcDraft, LOT_CALC_MODES, type LotCalcMode, LotCalcDraft, type LotCalcResult, RiskChoice,
} from '../Calculators'
import { useEnvironment } from '../EnvironmentContext'
import { formatDecimal, formatMoney, formatPrice, parseDecimal } from '../Formatting'
import { TradeEntity } from '../../persistence/Entities'
import { TradeJournal, TradePlan } from '../TradeJournal'
import { type TakeProfitEditor, TakeProfitDialog, TakeProfitResult, TakeProfitRow, TradeStatusSwitch } from './TradeCommon'
import { AveragingViewModel, type CalcSession, type FuturesCalc, type InstrumentDetail, LotCalcViewModel } from '../ViewModels'
import { type UiText, useResolve } from './Common'
import { useGlobalKey } from './FuturesCommon'
import { DepositField } from './Deposits'
import { useRowContextMenu } from './RowContextMenu'
import './Futures.css'

/*
 * The calculators share one layout (Android `ui/Calculators.kt`, iOS "V2"): a big result with its
 * details ("—" until there is a result); the status line, the inputs and a row of compact chips showing
 * only the selected option. On a phone the result sits on top and the inputs at the bottom, as in the
 * apps; where the pane is wide enough the inputs go left, the result right. The futures workspace puts
 * the calculator picker above it and the contract's info to its right (below it on a narrow pane).
 */

/** What the workspace wraps around a calculator: the contract header, the picker and the info panel. */
export interface CalcChrome {
  readonly header: ReactNode
  readonly picker: ReactNode
  readonly info: ReactNode
  /** The tool's "How do I use this?" button, when it has a tutorial. */
  readonly help?: ReactNode
}

/** The selected calculator for one contract. Keyed by the caller, so a switch loads that draft. */
export function FuturesCalcScreen({ detail, calc, chrome }: { detail: InstrumentDetail; calc: FuturesCalc; chrome: CalcChrome }) {
  return calc === 'averaging'
    ? <AveragingScreen detail={detail} chrome={chrome} />
    : <LotCalcScreen detail={detail} chrome={chrome} />
}

function CalcFrame({ chrome, canClear, onClear, mode, result, inputs }: {
  chrome: CalcChrome
  canClear: boolean
  onClear: () => void
  /** What the calculator solves for, over the result and the inputs. */
  mode?: ReactNode
  result: ReactNode
  inputs: ReactNode
}) {
  const { t } = useStrings()
  // A grid on the page's own width: where there is room the info is a column from the top of the
  // page, under the help button in the top-right corner; otherwise it follows the calculator.
  return (
    <div className="page calc-page">
      <div className="calc-grid">
        <div className="calc-grid__head">{chrome.header}</div>
        <div className="calc-grid__help">{chrome.help}</div>
        <div className="calc-toolbar calc-grid__tools">
          {chrome.picker}
          <IconButton label={t('action_clear_fields')} disabled={!canClear} onClick={onClear} data-testid="calc.clear">
            <Eraser size={20} />
          </IconButton>
        </div>
        <div className="calc calc-grid__calc">
          <div className="calc__body">
            <div className="calc__side">
              {mode && <div className="calc__mode">{mode}</div>}
              <div className="calc__result">{result}</div>
            </div>
            <div className="calc__inputs">{inputs}</div>
          </div>
        </div>
        <div className="calc-grid__info">{chrome.info}</div>
      </div>
    </div>
  )
}

function ResultReadout({ caption, value }: { caption: string; value: number | string }) {
  // A long price (FX ticks reach seven decimals) must fit a phone's width.
  const long = String(value).length > 7
  return (
    <div className="calc-readout" data-testid="calc.result">
      <span className="calc-readout__caption">{caption}</span>
      <span className={long ? 'calc-readout__value calc-readout__value--long' : 'calc-readout__value'} key={value}>{value}</span>
    </div>
  )
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="calc-detail">
      <span className="muted">{label}</span>
      <span className="calc-detail__value">{value}</span>
    </div>
  )
}

function WarningRow({ text }: { text: string }) {
  return <div className="calc-warning"><TriangleAlert size={16} />{text}</div>
}

/** "9 612 RUB · 1,92 %": the amount plus its share of the typed deposit, when there is one. */
function moneyWithShare(amount: Decimal, session: CalcSession): string {
  const money = formatMoney(amount, session.currency)
  const balance = session.depositBalance
  if (balance == null || balance.lte(0)) return money
  return `${money} · ${formatDecimal(amount.times(100).div(balance))} %`
}

/** Right above the inputs: the spinner, the problem, or the fill-in prompt. */
function StatusRow({ session, invalid, hasResult, prompt }: {
  session: CalcSession
  invalid: UiText | null
  hasResult: boolean
  prompt: string
}) {
  const resolve = useResolve()
  const message = session.specError ?? invalid
  if (session.isLoadingSpec) return <div className="calc-status"><span className="spinner spinner--inline" /></div>
  if (message) return <div className="calc-status sell" role="alert"><CircleAlert size={16} />{resolve(message)}</div>
  if (!hasResult) return <div className="calc-status muted"><Info size={16} />{prompt}</div>
  return <div className="calc-status" />
}

/**
 * The digits a stepped price keeps: the tick's decimals, or the typed ones when finer. Keeps the
 * user's decimal comma.
 */
function stepped(text: string, steps: number, tick: Decimal, fallback?: string): string | null {
  const base = parseDecimal(text) ?? (fallback == null ? null : parseDecimal(fallback))
  if (base == null) return null
  const next = base.plus(tick.times(steps))
  if (next.lte(0)) return null
  const scale = Math.max(tick.decimalPlaces(), base.decimalPlaces())
  const plain = next.toFixed(scale)
  return text.includes(',') ? plain.replace('.', ',') : plain
}

/** A labelled price/quantity input card: caption on top, a big field beneath; ↑/↓ step by the tick. */
function CalcField({ label, value, onChange, testId, onStep, inputRef, integer }: {
  label: string
  value: string
  onChange: (value: string) => void
  testId: string
  onStep?: ((steps: number) => void) | null
  inputRef?: Ref<HTMLInputElement>
  integer?: boolean
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (onStep && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault()
      onStep((event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 10 : 1))
    }
  }
  return (
    <label className="calc-field">
      <span className="calc-field__label">{label}</span>
      <input
        ref={inputRef}
        className="calc-field__input"
        value={value}
        placeholder="0"
        inputMode={integer ? 'numeric' : 'decimal'}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        data-testid={testId}
      />
    </label>
  )
}

/** A control's collapsed face: caption + the SELECTED value only. */
function ChipFace({ caption, value, testId, icon, tone, onClick }: {
  caption: string
  value: string
  testId: string
  icon?: ReactNode
  tone?: 'buy' | 'sell'
  onClick: (event: MouseEvent) => void
}) {
  return (
    <button type="button" className="calc-chip" onClick={onClick} data-testid={testId}>
      <span className="calc-chip__caption">{caption}</span>
      <span className="calc-chip__value">
        <span className={tone}>{value}</span>
        {icon ?? <ChevronsUpDown size={14} />}
      </span>
    </button>
  )
}

/** The deposit in the chips' row: the selected deposit (switchable) and its balance, typed in place. */
function DepositChip({ session, onSelect }: { session: CalcSession; onSelect: (id: string) => void }) {
  return (
    <DepositField
      exchange={session.detail.exchange}
      value={session.depositText}
      onChange={(text) => session.setDepositText(text)}
      onSelect={onSelect}
      testId="calc.deposit"
    />
  )
}

/** The compact deposit / risk / trade-type row shared by both calculators. */
function ControlsRow({ session, onSelectDeposit, showRisk = true, riskCaption, riskChoice, riskWholePercent, customRiskText, direction, onRisk, onCustomRiskText, onDirection }: {
  session: CalcSession
  /** False where the risk is the result, not an input. */
  showRisk?: boolean
  onSelectDeposit: (id: string) => void
  riskCaption: string
  riskChoice: RiskChoice
  riskWholePercent: Decimal | null
  customRiskText: string
  direction: TradeDirection
  onRisk: (choice: RiskChoice) => void
  onCustomRiskText: (text: string) => void
  onDirection: (direction: TradeDirection) => void
}) {
  const { t } = useStrings()
  return (
    <div className={showRisk ? 'calc-chips' : 'calc-chips calc-chips--2'}>
      <DepositChip session={session} onSelect={onSelectDeposit} />
      {showRisk && (
        <RiskPicker
          variant="chip"
          caption={riskCaption}
          choice={riskChoice}
          wholePercent={riskWholePercent}
          customText={customRiskText}
          onRisk={onRisk}
          onCustomText={onCustomRiskText}
        />
      )}
      <ChipFace
        caption={t('field_trade_type')}
        value={t(direction === 'LONG' ? 'trade_direction_buy' : 'trade_direction_sell')}
        testId="calc.direction"
        tone={direction === 'LONG' ? 'buy' : 'sell'}
        icon={<ArrowRightLeft size={14} />}
        onClick={() => onDirection(direction === 'LONG' ? 'SHORT' : 'LONG')}
      />
    </div>
  )
}

/**
 * The risk per trade: a menu of the presets plus a custom value. A chip in the controls row
 * (averaging), or a field among the price fields (the position calculator, where it is one of the three
 * values the modes solve for).
 */
function RiskPicker({ variant, caption, choice, wholePercent, customText, onRisk, onCustomText }: {
  variant: 'chip' | 'field'
  caption: string
  choice: RiskChoice
  wholePercent: Decimal | null
  customText: string
  onRisk: (choice: RiskChoice) => void
  onCustomText: (text: string) => void
}) {
  const { t } = useStrings()
  const menu = useRowContextMenu()
  const [customRisk, setCustomRisk] = useState(false)
  const check = (on: boolean) => (on ? <Check size={16} /> : <span className="context-menu__spacer" />)
  const value = wholePercent ? `${formatDecimal(wholePercent)} %` : t('risk_custom')
  const open = menu.open([
    ...RiskChoice.PRESETS.map((percent) => ({
      label: `${percent.toString()} %`,
      icon: check(RiskChoice.equals(choice, RiskChoice.Preset(percent))),
      onSelect: () => onRisk(RiskChoice.Preset(percent)),
    })),
    { label: t('risk_custom'), icon: check(choice.kind === 'custom'), onSelect: () => setCustomRisk(true) },
  ])
  return (
    <>
      {variant === 'chip'
        ? <ChipFace caption={caption} value={value} testId="calc.risk" onClick={open} />
        : (
          <button type="button" className="calc-field calc-field--menu" onClick={open} data-testid="calc.risk">
            <span className="calc-field__label">{caption}</span>
            <span className="calc-field__input calc-field__menu-value">{value}<ChevronsUpDown size={14} /></span>
          </button>
        )}
      {menu.element}
      <CustomRiskDialog
        open={customRisk}
        initial={customText}
        onClose={() => setCustomRisk(false)}
        onDone={(text) => {
          onCustomText(text)
          onRisk(RiskChoice.Custom)
          setCustomRisk(false)
        }}
      />
    </>
  )
}

function CustomRiskDialog({ open, initial, onClose, onDone }: {
  open: boolean
  initial: string
  onClose: () => void
  onDone: (text: string) => void
}) {
  const { t } = useStrings()
  const [text, setText] = useState(initial)
  useEffect(() => { if (open) setText(initial) }, [open, initial])
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('field_risk_percent')}
      actions={
        <>
          <Button variant="text" onClick={onClose}>{t('action_cancel')}</Button>
          <Button variant="filled" onClick={() => onDone(text)} data-testid="risk.custom.done">{t('action_done')}</Button>
        </>
      }
    >
      <TextField label={t('field_risk_percent')} value={text} onChange={setText} decimal autoFocus suffix="%" onEnter={() => onDone(text)} testId="risk.custom" />
    </Dialog>
  )
}

/** `B` buys, `S` sells, as in the trading terminals. */
function useDirectionKeys(onDirection: (direction: TradeDirection) => void) {
  useGlobalKey((event) => {
    const key = event.key.toLowerCase()
    if (key === 'b') onDirection('LONG')
    else if (key === 's') onDirection('SHORT')
  }, [onDirection])
}

const MODE_LABELS: Record<LotCalcMode, string> = { lots: 'field_lots', risk: 'field_risk', stop: 'field_stop_loss' }
const MODE_PROMPTS: Record<LotCalcMode, string> = {
  lots: 'empty_lot_calc_prompt', risk: 'web_empty_risk_calc_prompt', stop: 'web_empty_stop_calc_prompt',
}

/** "4,43 · 443 ticks"; just the ticks where a tick is one point and the price would repeat them. */
function stopDistance(ticks: Decimal, tick: Decimal, ticksText: string): string {
  return tick.eq(1) ? ticksText : `${formatPrice(ticks.times(tick), tick)} · ${ticksText}`
}

/** The lot calculator's big number: what the [mode] solves for. */
function LotReadout({ mode, result, tick }: { mode: LotCalcMode; result: LotCalcResult | null; tick: Decimal | null }) {
  const { t } = useStrings()
  switch (mode) {
    case 'lots':
      return <ResultReadout caption={t('field_lots_count')} value={result?.lots ?? 0} />
    case 'risk':
      return <ResultReadout caption={t('web_field_risk_share')} value={result ? `${formatDecimal(result.riskShare.times(100))} %` : '—'} />
    case 'stop':
      return <ResultReadout caption={t('field_stop_loss')} value={result ? formatPrice(result.stop, tick ?? ONE) : '—'} />
  }
}

/** The lot-sizing calculator; it also finds the risk of given lots, or the stop for them. */
function LotCalcScreen({ detail, chrome }: { detail: InstrumentDetail; chrome: CalcChrome }) {
  const { t, plural } = useStrings()
  const env = useEnvironment()
  const [model] = useState(() => new LotCalcViewModel(detail, env))
  useObservable(model)
  // The deposit may change in its dialog: its balance is the calculator's input.
  useObservable(useEnvironment())
  const inputs = model.inputs
  const session = model.session
  const outcome = model.outcome
  const result = model.result
  const entryRef = useRef<HTMLInputElement>(null)
  const tick = session.spec?.minStep ?? null
  const [tpEditor, setTpEditor] = useState<TakeProfitEditor | null>(null)

  useEffect(() => {
    void model.load()
    entryRef.current?.focus()
  }, [model])
  const setDirection = (direction: TradeDirection) => void model.edit((it) => { it.direction = direction })
  useDirectionKeys(setDirection)

  const invalid = outcome.kind === 'invalid' ? { key: outcome.message } : null
  const mode = inputs.mode
  const stopField = (
    <CalcField
      label={t('field_stop_loss_price')}
      value={inputs.stopText}
      testId="calc.stop"
      onChange={(text) => void model.edit((it) => { it.stopText = text })}
      onStep={tick && ((steps) => {
        const next = stepped(inputs.stopText, steps, tick, inputs.entryText)
        if (next) void model.edit((it) => { it.stopText = next })
      })}
    />
  )
  const lotsField = (
    <CalcField
      label={t('field_lots')}
      value={inputs.lotsText}
      testId="calc.lots"
      integer
      onChange={(text) => void model.edit((it) => { it.lotsText = text })}
      onStep={(steps) => {
        const next = Math.max(1, (Number.parseInt(inputs.lotsText.trim(), 10) || 0) + steps)
        void model.edit((it) => { it.lotsText = String(next) })
      }}
    />
  )
  return (
    <>
    <CalcFrame
      chrome={chrome}
      canClear={!LotCalcDraft.isEmpty(inputs.draft)}
      onClear={() => {
        void model.edit((it) => it.clear())
        entryRef.current?.focus()
      }}
      mode={
        <>
          <span className="calc__mode-label" aria-hidden>{t('web_calc_mode')}</span>
          <Segmented<LotCalcMode>
            label={t('web_calc_mode')}
            options={LOT_CALC_MODES.map((it) => ({ value: it, label: t(MODE_LABELS[it]) }))}
            value={mode}
            onChange={(next) => void model.setMode(next)}
            testIdPrefix="calc.mode."
          />
        </>
      }
      result={
        <>
          <LotReadout mode={mode} result={result} tick={tick} />
          <div className="calc-details">
            <DetailRow label={t('field_position_value')} value={result ? formatMoney(result.positionValue, session.currency) : '—'} />
            {mode === 'stop' && (
              <DetailRow
                label={t('web_field_stop_distance')}
                value={result && tick ? stopDistance(result.adverseTicks, tick, plural('web_ticks_count', result.adverseTicks.toNumber())) : '—'}
              />
            )}
            <DetailRow label={t('field_loss_at_stop')} value={result ? moneyWithShare(result.lossAtStop, session) : '—'} />
            <DetailRow label={t('field_margin_short')} value={result ? moneyWithShare(result.margin, session) : '—'} />
            {result?.limitedByMargin && <WarningRow text={t('warning_margin_limited')} />}
            {result?.exceedsMargin && <WarningRow text={t('web_warning_margin_exceeds_deposit')} />}
            {mode === 'risk' && result?.setRisk?.relation === 'roundedDown' && (
              <div className="calc-note muted" data-testid="calc.riskRounded">
                <Info size={16} />{t('web_risk_rounded_down', formatDecimal(result.setRisk.percent))}
              </div>
            )}
            {mode === 'risk' && result?.setRisk?.relation === 'over' && (
              <WarningRow text={t('web_warning_risk_over_set', formatDecimal(result.setRisk.percent))} />
            )}
          </div>
          <TakeProfitResult display={result?.takeProfit ?? null} currency={session.currency} tick={tick} />
          <JournalBar plan={model.plan} />
        </>
      }
      inputs={
        <>
          <StatusRow session={session} invalid={invalid} hasResult={result != null} prompt={t(MODE_PROMPTS[mode])} />
          {/* One row: the entry, then the two values the mode takes (stop, risk, lots in that order, less
              the one it solves for). */}
          <div className="calc-fields calc-fields--3">
            <CalcField
              label={t('field_entry_price')}
              value={inputs.entryText}
              testId="calc.entry"
              inputRef={entryRef}
              onChange={(text) => void model.edit((it) => { it.entryText = text })}
              onStep={tick && ((steps) => {
                const next = stepped(inputs.entryText, steps, tick)
                if (next) void model.edit((it) => { it.entryText = next })
              })}
            />
            {mode !== 'stop' && stopField}
            {mode !== 'risk' && (
              <RiskPicker
                variant="field"
                caption={t('field_risk')}
                choice={inputs.riskChoice}
                wholePercent={inputs.riskWholePercent}
                customText={inputs.customRiskText}
                onRisk={(choice) => void model.edit((it) => { it.riskChoice = choice })}
                onCustomText={(text) => void model.edit((it) => { it.customRiskText = text })}
              />
            )}
            {mode !== 'lots' && lotsField}
          </div>
          <ControlsRow
            session={session}
            onSelectDeposit={(id) => void model.selectDeposit(id)}
            showRisk={false}
            riskCaption={t('field_risk')}
            riskChoice={inputs.riskChoice}
            riskWholePercent={inputs.riskWholePercent}
            customRiskText={inputs.customRiskText}
            direction={inputs.direction}
            onRisk={(choice) => void model.edit((it) => { it.riskChoice = choice })}
            onCustomRiskText={(text) => void model.edit((it) => { it.customRiskText = text })}
            onDirection={setDirection}
          />
          <TakeProfitRow levels={inputs.takeProfits} onEdit={setTpEditor} />
        </>
      }
    />
    <TakeProfitDialog
      editor={tpEditor}
      onCommit={(id, price, lots) => void model.edit((it) => it.commitTakeProfit(id, price, lots))}
      onRemove={(id) => void model.edit((it) => it.removeTakeProfit(id))}
      onClose={() => setTpEditor(null)}
      onStep={tick && ((text, steps) => stepped(text, steps, tick, inputs.entryText))}
      preview={(id, price, lots) => model.takeProfitPreview(id, price, lots)}
      currency={session.currency}
    />
    </>
  )
}

/** What the leg dialog is editing: an existing leg, or a new one when the id is null. */
interface LegEditor {
  readonly id: string | null
  readonly entry: string
  readonly lots: string
}

/** The position-averaging calculator. */
function AveragingScreen({ detail, chrome }: { detail: InstrumentDetail; chrome: CalcChrome }) {
  const { t } = useStrings()
  const env = useEnvironment()
  const [model] = useState(() => new AveragingViewModel(detail, env))
  useObservable(model)
  // The deposit may change in its dialog: its balance is the calculator's input.
  useObservable(useEnvironment())
  const inputs = model.inputs
  const session = model.session
  const outcome = model.outcome
  const result = model.result
  const [editor, setEditor] = useState<LegEditor | null>(null)
  const [tpEditor, setTpEditor] = useState<TakeProfitEditor | null>(null)
  const tick = session.spec?.minStep ?? null

  useEffect(() => { void model.load() }, [model])
  const setDirection = (direction: TradeDirection) => void model.edit((it) => { it.direction = direction })
  useDirectionKeys(setDirection)

  const isEmpty = AveragingCalcDraft.isEmpty(inputs.draft)
  const invalid = outcome.kind === 'invalid' ? { key: outcome.message } : null
  const lastEntry = inputs.legs.length > 0 ? inputs.legs[inputs.legs.length - 1].entryText : ''

  return (
    <>
    <CalcFrame
      chrome={chrome}
      canClear={!isEmpty}
      onClear={() => void model.edit((it) => it.clear())}
      result={
        <>
          <ResultReadout caption={t('field_add_lots')} value={result?.newLots ?? 0} />
          <div className="calc-details">
            <DetailRow label={t('field_total_lots')} value={result ? String(result.totalLots) : '—'} />
            <DetailRow label={t('field_average_price')} value={result ? formatPrice(result.averagePrice, session.spec?.minStep ?? ONE) : '—'} />
            <DetailRow label={t('field_loss_at_stop')} value={result ? moneyWithShare(result.lossAtStop, session) : '—'} />
            <DetailRow label={t('field_margin_short')} value={result ? moneyWithShare(result.margin, session) : '—'} />
            {result && !result.canAdd && <WarningRow text={t('warning_risk_budget_exhausted')} />}
            {result && result.canAdd && result.limitedByMargin && <WarningRow text={t('warning_margin_limited')} />}
          </div>
          <TakeProfitResult display={result?.takeProfit ?? null} currency={session.currency} tick={tick} />
          <JournalBar plan={model.plan} hint={t('web_save_trade_averaging_hint')} />
        </>
      }
      inputs={
        <>
          <StatusRow session={session} invalid={invalid} hasResult={result != null} prompt={t('empty_averaging_prompt')} />
          <LegsRow legs={inputs.legs} onEdit={setEditor} />
          <div className="calc-fields">
            <CalcField
              label={t('new_position_label')}
              value={inputs.newEntryText}
              testId="averaging.newEntry"
              onChange={(text) => void model.edit((it) => { it.newEntryText = text })}
              onStep={tick && ((steps) => {
                const next = stepped(inputs.newEntryText, steps, tick, lastEntry)
                if (next) void model.edit((it) => { it.newEntryText = next })
              })}
            />
            <CalcField
              label={t('field_common_stop')}
              value={inputs.stopText}
              testId="averaging.stop"
              onChange={(text) => void model.edit((it) => { it.stopText = text })}
              onStep={tick && ((steps) => {
                const next = stepped(inputs.stopText, steps, tick, inputs.newEntryText || lastEntry)
                if (next) void model.edit((it) => { it.stopText = next })
              })}
            />
          </div>
          <ControlsRow
            session={session}
            onSelectDeposit={(id) => void model.selectDeposit(id)}
            riskCaption={t('field_risk_per_position')}
            riskChoice={inputs.riskChoice}
            riskWholePercent={inputs.riskWholePercent}
            customRiskText={inputs.customRiskText}
            direction={inputs.direction}
            onRisk={(choice) => void model.edit((it) => { it.riskChoice = choice })}
            onCustomRiskText={(text) => void model.edit((it) => { it.customRiskText = text })}
            onDirection={setDirection}
          />
          <TakeProfitRow levels={inputs.takeProfits} onEdit={setTpEditor} hint={t('web_take_profit_averaging_hint')} />
        </>
      }
    />
    <LegEditorDialog
      editor={editor}
      onCommit={(id, entry, lots) => void model.edit((it) => it.commitLeg(id, entry, lots))}
      onRemove={(id) => void model.edit((it) => it.removeLeg(id))}
      onClose={() => setEditor(null)}
    />
    <TakeProfitDialog
      editor={tpEditor}
      onCommit={(id, price, lots) => void model.edit((it) => it.commitTakeProfit(id, price, lots))}
      onRemove={(id) => void model.edit((it) => it.removeTakeProfit(id))}
      onClose={() => setTpEditor(null)}
      onStep={tick && ((text, steps) => stepped(text, steps, tick, inputs.newEntryText || lastEntry))}
      preview={(id, price, lots) => model.takeProfitPreview(id, price, lots)}
      currency={session.currency}
    />
    </>
  )
}

/**
 * The current plan in the journal: "Save to journal" (as planned) while it isn't there; once it is, its
 * status (switchable here), "Update" when the calculator now shows other lots, risk or take-profits, and
 * delete. Matched by contract, direction, entry and stop among the trades not completed yet.
 */
function JournalBar({ plan, hint }: { plan: TradePlan | null; hint?: string }) {
  const { t } = useStrings()
  const env = useEnvironment()
  const key = plan ? TradePlan.key(plan) : null
  const keyText = key ? `${key.exchangeIDRaw}|${TradeEntity.planKey(key)}` : ''
  // The plan's trade in the deposit the calculator sizes from: another deposit's trade is its own.
  const depositID = plan?.depositID ?? null
  const trade = useLiveQuery(
    async () => {
      if (!key || !plan) return null
      const found = await env.trades.activeTrades(key)
      return found.find((it) => depositID == null || env.depositOwns(plan.exchange, depositID, it)) ?? null
    },
    [env, keyText, depositID],
  )
  if (!plan || trade === undefined) return null
  if (trade === null) {
    return (
      <div className="calc-journal">
        <Button variant="tonal" icon={<BookmarkPlus size={18} />} onClick={() => void TradeJournal.save(env.trades, plan)} data-testid="calc.saveTrade">
          {t('action_save_trade')}
        </Button>
        {hint && <span className="calc-journal__hint muted">{hint}</span>}
      </div>
    )
  }
  const differs = TradePlan.differs(trade, plan)
  return (
    <div className="calc-journal" data-testid="calc.journal">
      <div className="calc-journal__row">
        <span className="muted">{t('web_in_journal')}</span>
        <TradeStatusSwitch trade={trade} />
        {differs && (
          <Button variant="text" onClick={() => void TradeJournal.update(env.trades, trade, plan)} data-testid="calc.updateTrade">
            {t('web_action_update_trade')}
          </Button>
        )}
        <IconButton label={t('action_remove_from_journal')} className="calc-journal__delete" onClick={() => void env.trades.delete(trade)} data-testid="calc.deleteTrade">
          <Trash2 size={18} />
        </IconButton>
      </div>
      {differs && <span className="calc-journal__hint muted">{t('web_trade_differs_hint')}</span>}
    </div>
  )
}

/** The open legs as ONE scrollable row of "entry × lots" chips, plus a trailing add chip. */
function LegsRow({ legs, onEdit }: { legs: readonly AveragingLeg[]; onEdit: (editor: LegEditor) => void }) {
  const { t } = useStrings()
  return (
    <div className="calc-legs">
      <span className="calc-chip__caption">{t('section_open_positions')}</span>
      <div className="calc-legs__row">
        {legs.map((leg) => (
          <button
            key={leg.id}
            type="button"
            className={Leg.isFilled(leg) ? 'calc-leg' : 'calc-leg muted'}
            onClick={() => onEdit({ id: leg.id, entry: leg.entryText, lots: leg.lotsText })}
            data-testid="averaging.leg"
          >
            {`${leg.entryText.trim() || '—'} × ${leg.lotsText.trim() || '—'}`}
          </button>
        ))}
        <button type="button" className="calc-leg" onClick={() => onEdit({ id: null, entry: '', lots: '' })} data-testid="averaging.addLeg">
          <Plus size={16} />
          {t('action_add_position')}
        </button>
      </div>
    </div>
  )
}

export function LegEditorDialog({ editor, onCommit, onRemove, onClose }: {
  editor: LegEditor | null
  onCommit: (id: string | null, entry: string, lots: string) => void
  onRemove: (id: string) => void
  onClose: () => void
}) {
  const { t } = useStrings()
  const [entry, setEntry] = useState('')
  const [lots, setLots] = useState('')
  useEffect(() => {
    setEntry(editor?.entry ?? '')
    setLots(editor?.lots ?? '')
  }, [editor])
  const done = () => {
    if (editor) onCommit(editor.id, entry, lots)
    onClose()
  }
  return (
    <Dialog
      open={editor != null}
      onClose={onClose}
      title={t(editor?.id == null ? 'action_add_position' : 'averaging_position_alert_title')}
      actions={
        <>
          {editor?.id != null && (
            <Button variant="danger" onClick={() => { onRemove(editor.id as string); onClose() }}>{t('action_delete')}</Button>
          )}
          <Button variant="text" onClick={onClose}>{t('action_cancel')}</Button>
          <Button variant="filled" onClick={done} data-testid="averaging.leg.done">{t('action_done')}</Button>
        </>
      }
    >
      <TextField label={t('field_entry_price')} value={entry} onChange={setEntry} decimal autoFocus onEnter={done} testId="averaging.leg.entry" />
      <TextField label={t('field_lots')} value={lots} onChange={setLots} decimal onEnter={done} testId="averaging.leg.lots" />
    </Dialog>
  )
}

