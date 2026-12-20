/**
 * The site's building blocks. Screens compose these instead of styling raw elements, so the look
 * stays one system (tokens in `index.css`, styles in `components.css`).
 */
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  type ButtonHTMLAttributes,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { ChevronLeft, ChevronRight, CircleAlert, Info, X } from 'lucide-react'
import { useNavigate } from 'react-router'
import { useStrings } from './strings'
import './components.css'

const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(' ')

// Buttons

type ButtonVariant = 'filled' | 'tonal' | 'outlined' | 'text' | 'danger'

export function Button({
  variant = 'tonal',
  icon,
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; icon?: ReactNode }) {
  return (
    <button type="button" className={cx('btn', `btn--${variant}`, className)} {...rest}>
      {icon}
      {children != null && <span>{children}</span>}
    </button>
  )
}

export function IconButton({
  label,
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" className={cx('icon-btn', className)} aria-label={label} title={label} {...rest}>
      {children}
    </button>
  )
}

// Page chrome

/**
 * A screen's header: back (when it is a pushed screen), title + subtitle, trailing actions. On a wide
 * screen a detail pane's back button is hidden: the master list stays visible next to it.
 */
export function PageHeader({
  title,
  subtitle,
  back,
  leading,
  actions,
  backAlways = false,
}: {
  title?: ReactNode
  subtitle?: ReactNode
  /** Where back goes; `true` = browser history. */
  back?: string | true
  leading?: ReactNode
  actions?: ReactNode
  /** Keep the back button on wide screens too (a screen pushed from a detail pane). */
  backAlways?: boolean
}) {
  const navigate = useNavigate()
  const { t } = useStrings()
  return (
    <header className="page-header">
      {back && (
        <IconButton
          label={t('action_back')}
          className={cx('page-header__back', !backAlways && 'hide-wide')}
          onClick={() => (back === true ? navigate(-1) : navigate(back))}
        >
          <ChevronLeft size={22} />
        </IconButton>
      )}
      {leading}
      <div className="page-header__titles">
        {title != null && <h1 className="page-header__title">{title}</h1>}
        {subtitle != null && <div className="page-header__subtitle">{subtitle}</div>}
      </div>
      {actions && <div className="page-header__actions">{actions}</div>}
    </header>
  )
}

export function Page({ children, className, narrow }: { children: ReactNode; className?: string; narrow?: boolean }) {
  return <div className={cx('page', narrow && 'page--narrow', className)}>{children}</div>
}

/** A titled block; [plain] drops the card (background and border) for content that has its own tiles. */
export function Section({ title, footer, children, actions, testId, plain }: {
  title?: ReactNode
  footer?: ReactNode
  actions?: ReactNode
  children: ReactNode
  testId?: string
  plain?: boolean
}) {
  return (
    <section className={cx('section', plain && 'section--plain')} data-testid={testId}>
      {(title != null || actions) && (
        <div className="section__head">
          {title != null && <h2 className="section__title">{title}</h2>}
          {actions}
        </div>
      )}
      <div className="section__body">{children}</div>
      {footer != null && <p className="section__footer">{footer}</p>}
    </section>
  )
}

// Lists

/**
 * One row of a list. A row with [onClick] is a button; [actions] show on hover/focus on a wide
 * screen and always on a phone (they replace the apps' swipe actions); [onContextMenu] mirrors a
 * long press.
 */
export function ListRow({
  leading,
  title,
  subtitle,
  trailing,
  actions,
  onClick,
  onContextMenu,
  selected,
  chevron,
  className,
  testId,
}: {
  leading?: ReactNode
  title: ReactNode
  subtitle?: ReactNode
  trailing?: ReactNode
  actions?: ReactNode
  onClick?: () => void
  onContextMenu?: (event: MouseEvent) => void
  selected?: boolean
  chevron?: boolean
  className?: string
  testId?: string
}) {
  const onKeyDown = (event: KeyboardEvent) => {
    if (onClick && (event.key === 'Enter' || event.key === ' ') && event.target === event.currentTarget) {
      event.preventDefault()
      onClick()
    }
  }
  return (
    <div
      className={cx('row', onClick && 'row--clickable', selected && 'row--selected', className)}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      aria-current={selected ? 'true' : undefined}
      onClick={onClick}
      onKeyDown={onKeyDown}
      onContextMenu={onContextMenu}
      data-testid={testId}
    >
      {leading && <div className="row__leading">{leading}</div>}
      <div className="row__main">
        <div className="row__title">{title}</div>
        {subtitle != null && <div className="row__subtitle">{subtitle}</div>}
      </div>
      {trailing != null && <div className="row__trailing">{trailing}</div>}
      {actions && (
        <div className="row__actions" onClick={(e) => e.stopPropagation()}>
          {actions}
        </div>
      )}
      {chevron && <ChevronRight className="row__chevron" size={18} />}
    </div>
  )
}

export function List({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('list', className)}>{children}</div>
}

/** A label/value pair, as the apps' `ResultRow`. */
export function ResultRow({ label, value, tone }: { label: ReactNode; value: ReactNode; tone?: 'buy' | 'sell' | 'muted' }) {
  return (
    <div className="result-row">
      <span className="result-row__label">{label}</span>
      <span className={cx('result-row__value', tone)}>{value}</span>
    </div>
  )
}

export function EmptyState({ icon, title, description, action }: {
  icon?: ReactNode
  title: ReactNode
  description?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="empty">
      {icon && <div className="empty__icon">{icon}</div>}
      <h2>{title}</h2>
      {description && <p className="muted">{description}</p>}
      {action}
    </div>
  )
}

export function Banner({ tone = 'error', children, onDismiss }: {
  tone?: 'error' | 'info'
  children: ReactNode
  onDismiss?: () => void
}) {
  const { t } = useStrings()
  return (
    <div className={cx('banner', `banner--${tone}`)} role={tone === 'error' ? 'alert' : 'status'}>
      {tone === 'error' ? <CircleAlert size={18} /> : <Info size={18} />}
      <div className="banner__text">{children}</div>
      {onDismiss && (
        <IconButton label={t('action_close')} onClick={onDismiss}>
          <X size={16} />
        </IconButton>
      )}
    </div>
  )
}

export function Spinner({ label }: { label?: string }) {
  return <div className="spinner" role="progressbar" aria-label={label} />
}

export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'accent' | 'warning' | 'buy' | 'sell' }) {
  return <span className={cx('badge', `badge--${tone}`)}>{children}</span>
}

// Inputs

/**
 * A text field with a floating label. Decimal fields (`decimal`) open the numeric keyboard on a
 * phone; ↑/↓ call [onStep] with ±1 (Shift: ±10), which price fields map to ticks.
 */
export function TextField({
  label,
  value,
  onChange,
  decimal,
  error,
  hint,
  suffix,
  onStep,
  autoFocus,
  placeholder,
  testId,
  onEnter,
  type = 'text',
}: {
  label: string
  value: string
  onChange: (value: string) => void
  decimal?: boolean
  error?: string | null
  hint?: ReactNode
  suffix?: ReactNode
  onStep?: (steps: number) => void
  autoFocus?: boolean
  placeholder?: string
  testId?: string
  onEnter?: () => void
  type?: 'text' | 'search' | 'email'
}) {
  const id = useId()
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (onStep && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault()
      onStep((event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 10 : 1))
    } else if (onEnter && event.key === 'Enter') {
      onEnter()
    }
  }
  return (
    <div className={cx('field', error && 'field--error')}>
      <div className="field__box">
        <input
          id={id}
          className="field__input"
          type={type}
          value={value}
          placeholder={placeholder ?? ' '}
          inputMode={decimal ? 'decimal' : undefined}
          autoComplete="off"
          spellCheck={false}
          autoFocus={autoFocus}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
          aria-invalid={error ? true : undefined}
          data-testid={testId}
        />
        <label htmlFor={id} className="field__label">{label}</label>
        {suffix && <span className="field__suffix">{suffix}</span>}
      </div>
      {(error || hint) && <div className={cx('field__hint', error && 'field__hint--error')}>{error || hint}</div>}
    </div>
  )
}

export interface Option<T extends string> {
  value: T
  label: ReactNode
  /** Plain-text label for the native select when [label] is not a string. */
  text?: string
}

/** Pick one of a few options shown side by side (the apps' segmented buttons). */
export function Segmented<T extends string>({ options, value, onChange, label, testIdPrefix }: {
  options: Option<T>[]
  value: T
  onChange: (value: T) => void
  label?: string
  testIdPrefix?: string
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          className={cx('segmented__item', option.value === value && 'segmented__item--on')}
          onClick={() => onChange(option.value)}
          data-testid={testIdPrefix ? `${testIdPrefix}${option.value}` : undefined}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

/** A labelled native select styled as a chip (the apps' menu chips). */
export function SelectChip<T extends string>({ label, options, value, onChange, tone }: {
  label: string
  options: Option<T>[]
  value: T
  onChange: (value: T) => void
  tone?: 'buy' | 'sell'
}) {
  const current = options.find((o) => o.value === value)
  return (
    <label className="chip chip--select">
      <span className="chip__label">{label}</span>
      <span className={cx('chip__value', tone)}>{current?.label ?? '—'}</span>
      <select value={value} onChange={(e) => onChange(e.target.value as T)} aria-label={label}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.text ?? (typeof o.label === 'string' ? o.label : o.value)}
          </option>
        ))}
      </select>
    </label>
  )
}

/** A chip that acts on tap (e.g. the trade-type toggle). */
export function ActionChip({ label, value, onClick, tone, icon }: {
  label: string
  value: ReactNode
  onClick: () => void
  tone?: 'buy' | 'sell'
  icon?: ReactNode
}) {
  return (
    <button type="button" className="chip" onClick={onClick}>
      <span className="chip__label">{label}</span>
      <span className={cx('chip__value', tone)}>{value}{icon}</span>
    </button>
  )
}

export function Toggle({ label, checked, onChange, description }: {
  label: ReactNode
  checked: boolean
  onChange: (checked: boolean) => void
  description?: ReactNode
}) {
  return (
    <label className="toggle">
      <span className="toggle__text">
        <span>{label}</span>
        {description && <span className="toggle__description">{description}</span>}
      </span>
      <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  )
}

// Dialogs

/**
 * A modal dialog over the native `<dialog>` (focus trap, Esc, backdrop). Replaces the apps' alerts
 * and bottom sheets; on a phone it docks to the bottom like a sheet.
 */
/**
 * True inside a tutorial's stage: dialogs open NON-modally there, so the tutorial's coach mark stays
 * on top and clickable (a modal dialog would sit in the top layer and make the rest of the page inert).
 */
export const InlineDialogsContext = createContext(false)

export function Dialog({ open, onClose, title, children, actions, wide }: {
  open: boolean
  onClose: () => void
  title?: ReactNode
  children?: ReactNode
  actions?: ReactNode
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const inline = useContext(InlineDialogsContext)
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) {
      if (inline) dialog.show()
      else dialog.showModal()
    }
    if (!open && dialog.open) dialog.close()
  }, [open, inline])
  return (
    <dialog
      ref={ref}
      className={cx('dialog', wide && 'dialog--wide', inline && 'dialog--inline')}
      onClose={onClose}
      onCancel={(e) => { e.preventDefault(); onClose() }}
      onClick={(e) => { if (e.target === ref.current) onClose() }}
    >
      {open && (
        <div className="dialog__content">
          {title != null && <h2 className="dialog__title">{title}</h2>}
          {children != null && <div className="dialog__body">{children}</div>}
          {actions && <div className="dialog__actions">{actions}</div>}
        </div>
      )}
    </dialog>
  )
}

/** A yes/no confirmation. */
export function ConfirmDialog({ open, title, message, confirmLabel, destructive, onConfirm, onClose }: {
  open: boolean
  title: ReactNode
  message?: ReactNode
  confirmLabel: string
  destructive?: boolean
  onConfirm: () => void
  onClose: () => void
}) {
  const { t } = useStrings()
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      actions={
        <>
          <Button variant="text" onClick={onClose}>{t('action_cancel')}</Button>
          <Button variant={destructive ? 'danger' : 'filled'} onClick={() => { onConfirm(); onClose() }}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {message}
    </Dialog>
  )
}

