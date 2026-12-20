import { useState, type MouseEvent } from 'react'
import { Check, ChevronDown, Pencil, Plus, Settings2, Trash2, Wallet } from 'lucide-react'
import { useLiveQuery } from 'dexie-react-hooks'
import { ExchangeID } from '../../exchange/ExchangeTypes'
import { Button, ConfirmDialog, Dialog, IconButton, TextField } from '../../ui/components'
import { useObservable } from '../../ui/Observable'
import { useStrings } from '../../ui/strings'
import { type Deposit, Deposits } from '../Deposits'
import { useEnvironment } from '../EnvironmentContext'
import { formatDecimal, formatMoney } from '../Formatting'
import { useRowContextMenu } from './RowContextMenu'

/*
 * Deposits on the futures tools (product owner, 2026-11-22): the switch on the journal and planning
 * pages and in the calculators' deposit field, and the dialog that adds, edits and deletes them.
 */

/** A deposit's name: as typed, or the default one for the deposit the typed amount became. */
export function useDepositName(): (deposit: Deposit) => string {
  const { t } = useStrings()
  return (deposit) => deposit.name.trim() || t('web_deposit_default_name')
}

/** Opens the deposit menu: every deposit (the selected one checked), then "Manage deposits". */
function useDepositMenu(exchange: ExchangeID, onSelect?: (id: string) => void) {
  const { t } = useStrings()
  const env = useEnvironment()
  useObservable(env)
  const name = useDepositName()
  const menu = useRowContextMenu()
  const [managing, setManaging] = useState(false)
  const selected = env.selectedDeposit(exchange)
  const select = (id: string) => (onSelect ? onSelect(id) : env.selectDeposit(exchange, id))
  const open = (event: MouseEvent) => menu.open([
    ...env.deposits(exchange).map((it) => ({
      label: name(it),
      icon: it.id === selected.id ? <Check size={16} /> : <span className="deposit-menu__spacer" />,
      onSelect: () => select(it.id),
    })),
    { label: t('web_deposits_manage'), icon: <Settings2 size={16} />, onSelect: () => setManaging(true) },
  ])(event)
  const element = (
    <>
      {menu.element}
      {managing && <DepositsDialog exchange={exchange} onSelect={select} onClose={() => setManaging(false)} />}
    </>
  )
  return { open, element, selected }
}

/** The journal's and the planning's deposit: a button with its name that opens the menu. */
export function DepositSwitch({ exchange, testId }: { exchange: ExchangeID; testId?: string }) {
  const { t } = useStrings()
  const name = useDepositName()
  const menu = useDepositMenu(exchange)
  return (
    <>
      <button
        type="button"
        className="deposit-switch"
        onClick={menu.open}
        aria-label={`${t('web_deposit')}: ${name(menu.selected)}`}
        aria-haspopup="menu"
        data-testid={testId ?? 'deposit.switch'}
      >
        <Wallet size={16} />
        <span>{name(menu.selected)}</span>
        <ChevronDown size={16} />
      </button>
      {menu.element}
    </>
  )
}

/**
 * The calculators' deposit field: its name (a button that switches it) over its balance, typed in
 * place. [onSelect] lets a calculator take the new deposit's default risk.
 */
export function DepositField({ exchange, value, onChange, onSelect, testId, className, switchable = true }: {
  exchange: ExchangeID
  value: string
  onChange: (text: string) => void
  onSelect?: (id: string) => void
  testId: string
  className?: string
  /** False where the page has its own switch: the caption then just says "Balance". */
  switchable?: boolean
}) {
  const { t } = useStrings()
  const name = useDepositName()
  const menu = useDepositMenu(exchange, onSelect)
  const currency = ExchangeID.info(exchange).currencyCode
  return (
    <div className={`calc-chip calc-chip--input deposit-field ${className ?? ''}`}>
      {!switchable && <span className="calc-chip__caption">{t('web_deposit_balance')}, {currency}</span>}
      {switchable && <button
        type="button"
        className="calc-chip__caption deposit-field__name"
        onClick={menu.open}
        aria-haspopup="menu"
        aria-label={`${t('web_deposit')}: ${name(menu.selected)}`}
        data-testid={`${testId}.switch`}
      >
        <span className="deposit-field__label">{name(menu.selected)}, {currency}</span>
        <ChevronDown size={14} />
      </button>}
      <input
        className="calc-chip__input"
        value={value}
        placeholder="0"
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        aria-label={`${t('section_deposit')}, ${currency}`}
        onChange={(e) => onChange(e.target.value)}
        data-testid={testId}
      />
      {menu.element}
    </div>
  )
}

/** What the deposits dialog shows: the list, or the form for a deposit (new when its id isn't listed). */
type Editing = { readonly deposit: Deposit; readonly isNew: boolean }

/**
 * The exchange's deposits: each with its balance and default risk, to edit or delete (with its trades,
 * confirmed; the last one stays), and "Add deposit". A new deposit becomes the selected one.
 */
export function DepositsDialog({ exchange, onSelect, onClose }: {
  exchange: ExchangeID
  onSelect: (id: string) => void
  onClose: () => void
}) {
  const { t, plural } = useStrings()
  const env = useEnvironment()
  useObservable(env)
  const name = useDepositName()
  const currency = ExchangeID.info(exchange).currencyCode
  const raw = ExchangeID.info(exchange).rawValue
  const deposits = env.deposits(exchange)
  const selected = env.selectedDeposit(exchange)
  const trades = useLiveQuery(() => env.trades.trades(raw), [env, raw]) ?? []
  const [editing, setEditing] = useState<Editing | null>(null)
  const [deleting, setDeleting] = useState<Deposit | null>(null)
  const tradeCount = (deposit: Deposit) => trades.filter((it) => Deposits.owns(deposits, deposit, it)).length

  if (editing) {
    return (
      <DepositForm
        editing={editing}
        currency={currency}
        onSave={(deposit) => {
          env.saveDeposit(exchange, deposit)
          if (editing.isNew) onSelect(deposit.id)
          setEditing(null)
        }}
        onClose={() => setEditing(null)}
      />
    )
  }
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('web_deposits_title')}
      actions={
        <>
          <Button variant="text" icon={<Plus size={18} />} onClick={() => setEditing({ deposit: Deposits.make(), isNew: true })} data-testid="deposits.add">
            {t('web_deposit_add')}
          </Button>
          <Button variant="filled" onClick={onClose} data-testid="deposits.done">{t('action_done')}</Button>
        </>
      }
    >
      <p className="deposits__note muted">{t('web_deposits_note')}</p>
      <ul className="deposits__list">
        {deposits.map((deposit) => {
          const balance = Deposits.balance(deposit)
          const risk = Deposits.riskPercent(deposit)
          return (
            <li key={deposit.id} className="deposits__row" data-testid="deposits.row">
              <button
                type="button"
                className="deposits__main"
                onClick={() => onSelect(deposit.id)}
                aria-pressed={deposit.id === selected.id}
              >
                <span className="deposits__check">{deposit.id === selected.id && <Check size={18} />}</span>
                <span className="deposits__text">
                  <span className="deposits__name">{name(deposit)}</span>
                  <span className="deposits__meta muted">
                    {balance ? formatMoney(balance, currency) : t('web_deposit_no_balance')}
                    {risk && ` · ${t('web_deposit_risk_value', `${formatDecimal(risk)} %`)}`}
                    {` · ${plural('web_deposit_trades', tradeCount(deposit))}`}
                  </span>
                </span>
              </button>
              <IconButton label={t('action_edit')} onClick={() => setEditing({ deposit, isNew: false })} data-testid="deposits.edit">
                <Pencil size={18} />
              </IconButton>
              {deposits.length > 1 && (
                <IconButton label={t('action_delete')} onClick={() => setDeleting(deposit)} data-testid="deposits.delete">
                  <Trash2 size={18} />
                </IconButton>
              )}
            </li>
          )
        })}
      </ul>
      <ConfirmDialog
        open={deleting != null}
        title={t('web_deposit_delete_title', deleting ? name(deleting) : '')}
        message={deleting && tradeCount(deleting) > 0 ? plural('web_deposit_delete_trades', tradeCount(deleting)) : t('web_deposit_delete_empty')}
        confirmLabel={t('action_delete')}
        destructive
        onConfirm={() => { if (deleting) void env.deleteDeposit(exchange, deleting.id) }}
        onClose={() => setDeleting(null)}
      />
    </Dialog>
  )
}

function DepositForm({ editing, currency, onSave, onClose }: {
  editing: Editing
  currency: string
  onSave: (deposit: Deposit) => void
  onClose: () => void
}) {
  const { t } = useStrings()
  const name = useDepositName()
  const [form, setForm] = useState(() => ({
    name: editing.isNew ? '' : name(editing.deposit),
    balanceText: editing.deposit.balanceText,
    riskText: editing.deposit.riskText,
  }))
  const [tried, setTried] = useState(false)
  const problems = Deposits.validate(form)
  const valid = Object.keys(problems).length === 0
  const save = () => {
    setTried(true)
    if (!valid) return
    onSave({ ...editing.deposit, name: form.name.trim(), balanceText: form.balanceText.trim(), riskText: form.riskText.trim() })
  }
  return (
    <Dialog
      open
      onClose={onClose}
      title={t(editing.isNew ? 'web_deposit_add' : 'web_deposit_edit')}
      actions={
        <>
          <Button variant="text" onClick={onClose}>{t('action_cancel')}</Button>
          <Button variant="filled" onClick={save} data-testid="depositForm.save">{t('action_save')}</Button>
        </>
      }
    >
      <TextField
        label={t('web_deposit_name')}
        value={form.name}
        onChange={(it) => setForm((f) => ({ ...f, name: it }))}
        autoFocus
        onEnter={save}
        error={tried && problems.name ? t('web_deposit_name_error') : null}
        testId="depositForm.name"
      />
      <TextField
        label={`${t('web_deposit_balance')}, ${currency}`}
        value={form.balanceText}
        onChange={(it) => setForm((f) => ({ ...f, balanceText: it }))}
        decimal
        onEnter={save}
        error={problems.balance ? t('web_deposit_balance_error') : null}
        testId="depositForm.balance"
      />
      <TextField
        label={t('web_deposit_risk')}
        value={form.riskText}
        onChange={(it) => setForm((f) => ({ ...f, riskText: it }))}
        decimal
        onEnter={save}
        hint={t('web_deposit_risk_hint')}
        error={problems.risk ? t('web_deposit_risk_error') : null}
        suffix={<span className="deposits__unit">%</span>}
        testId="depositForm.risk"
      />
    </Dialog>
  )
}
