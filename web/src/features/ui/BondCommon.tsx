/**
 * Shared pieces of the bonds tab (Android `ui/BondCommon.kt`): the generated bond icon, reliability
 * stars, warnings, steppers, the one-line text dialog, the info dialog, the context menu that replaces
 * long presses, routes' paths and money formatting.
 */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { Briefcase, Building2, Landmark, List as ListIcon, Minus, Plus, Star, TriangleAlert } from 'lucide-react'
import type { Decimal } from '../../core/decimal'
import type { BondCategory, BondSummary } from '../../exchange/Capabilities'
import { ExchangeID } from '../../exchange/ExchangeTypes'
import { Button, Dialog, IconButton, TextField } from '../../ui/components'
import { useStrings } from '../../ui/strings'
import { useEnvironment } from '../EnvironmentContext'
import { BondReliability, BondsRegionPolicy } from '../Bonds'
import { ExchangeAvailabilityPolicy } from '../Availability'
import { formatDate, formatDecimal, formatMoney, formatPercentOfFraction } from '../Formatting'
import './Bonds.css'

export const BONDS_EXCHANGE_KEY = 'bonds.exchange'

/**
 * The bonds tab's tools (product owner, 2026-11-18: the path names only the section and the tool, in
 * English; the selection rides in the query). `portfolio` (no `id`: the "no portfolio yet" screen),
 * `calendar`, `bond` (the card) and `strategies` (`portfolio` + `kind`: an editor; neither: create by
 * strategy); web 2026-12-06: `analytics` (`id`), `screener` and `compare` (`symbols=A,B,C`). Every screen carries `exchange`, so a reload or a shared link reopens it.
 */
export type BondsTool = 'portfolio' | 'calendar' | 'bond' | 'strategies' | 'analytics' | 'screener' | 'compare'

/** `/bonds[/<tool>]?exchange=<raw>&…`; empty values are left out. */
export function bondsPath(exchange: ExchangeID, tool?: BondsTool, params: Record<string, string | null | undefined> = {}): string {
  return `/bonds${tool ? `/${tool}` : ''}` + querySuffix({ exchange: ExchangeID.info(exchange).rawValue, ...params })
}

/**
 * `?list=1`: on a phone, the master list (search + portfolios / underlyings) open full screen over the
 * detail, which is otherwise the tab's main screen. A wide screen shows both panes and ignores it.
 */
export const LIST_PARAM = 'list'

/** The wide (sidebar, two-pane) layout, as state: the shell's breakpoint. */
export function useIsWide(): boolean {
  return useSyncExternalStore(
    (listener) => {
      const list = window.matchMedia(WIDE_QUERY)
      list.addEventListener('change', listener)
      return () => list.removeEventListener('change', listener)
    },
    () => window.matchMedia(WIDE_QUERY).matches,
    () => false,
  )
}
const WIDE_QUERY = '(min-width: 1024px)'

/** `?a=b` from [params] with the empty ones dropped, or '' when nothing is left. */
export function querySuffix(params: Record<string, string | null | undefined>): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) if (value) query.set(key, value)
  const text = query.toString()
  return text ? `?${text}` : ''
}

/** Phone only: the header control that opens the master list (search + portfolios) full screen. */
export function OpenListButton({ exchange, label }: { exchange: ExchangeID; label: string }) {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  return (
    <IconButton
      className="hide-wide"
      label={label}
      onClick={() => navigate(bondsPath(exchange, undefined, { q: params.get('q'), [LIST_PARAM]: '1' }))}
      data-testid="bonds.openList"
    >
      <ListIcon size={22} />
    </IconButton>
  )
}

/** Exchanges with a bond market, in the switcher's order. */
export function useBondExchanges(): ExchangeID[] {
  const env = useEnvironment()
  return env.availableExchanges.filter((id) => env.registry.bondProvider(id) != null)
}

/**
 * The tab's exchange on a visit without one in the URL: the saved one, else the environment's default
 * when it has bonds (the website's first-visit rule), else the apps' regional policy.
 */
export function useInitialBondsExchange(): ExchangeID | null {
  const env = useEnvironment()
  const exchanges = useBondExchanges()
  const saved = ExchangeID.fromRawValue(env.preferences.getString(BONDS_EXCHANGE_KEY) ?? '')
  if (saved && exchanges.includes(saved)) return saved
  if (exchanges.includes(env.defaultExchange)) return env.defaultExchange
  const regional = BondsRegionPolicy.defaultExchange(ExchangeAvailabilityPolicy.regionCode(navigator.language))
  return exchanges.includes(regional) ? regional : exchanges[0] ?? null
}

/** The exchange of the current URL (`?exchange=`), or null when it names none with bonds. */
export function useRouteBondsExchange(): ExchangeID | null {
  const [params] = useSearchParams()
  const raw = params.get('exchange')
  const exchanges = useBondExchanges()
  const exchange = ExchangeID.fromRawValue(raw ?? '')
  return exchange && exchanges.includes(exchange) ? exchange : null
}

export function useMoney(currency: string): (amount: Decimal) => string {
  return (amount) => formatMoney(amount, currency)
}

/** A yield fraction for display: 0.15386… -> "15,39 %". */
export const rate = (fraction: Decimal) => formatPercentOfFraction(fraction)

export const signedRate = (fraction: Decimal) => (fraction.gte(0) ? '+' : '−') + rate(fraction.abs())

/** A percent value as published: 7.1 -> "7,1 %". */
export const percent = (value: Decimal) => `${formatDecimal(value)} %`

/** Locally generated bond icon: no exchange publishes issuer artwork. */
export function BondIcon({ category, displayName, symbol, size = 40 }: {
  category: BondCategory | null | undefined
  displayName: string
  symbol: string
  size?: number
}) {
  // Rows without a category: ОФЗ are recognizable by name or SECID prefix.
  const resolved = category ?? (displayName.startsWith('ОФЗ') || symbol.startsWith('SU') ? 'GOVERNMENT' : null)
  const Icon = resolved === 'GOVERNMENT' ? Landmark : resolved === 'REGIONAL' ? Building2 : resolved === 'CORPORATE' ? Briefcase : null
  return (
    <span
      className={`bond-icon bond-icon--${resolved?.toLowerCase() ?? 'unknown'}`}
      style={{ width: size, height: size, borderRadius: size * 0.25 }}
      aria-hidden="true"
    >
      {Icon ? <Icon size={size * 0.55} strokeWidth={2.2} /> : <span style={{ fontSize: size * 0.42 }}>{displayName.slice(0, 1).toUpperCase()}</span>}
    </span>
  )
}

/** Three stars: [stars] are filled, the rest dimmed. */
export function ReliabilityStars({ stars, size = 12 }: { stars: number; size?: number }) {
  const { t } = useStrings()
  return (
    <span className="stars" role="img" aria-label={t('bond_reliability_accessibility', stars, BondReliability.MAX_STARS)}>
      {Array.from({ length: BondReliability.MAX_STARS }, (_, i) => (
        <Star key={i} size={size} className={i < stars ? 'stars__on' : 'stars__off'} fill="currentColor" strokeWidth={0} />
      ))}
    </span>
  )
}

export function WarningLabel({ children }: { children: ReactNode }) {
  return (
    <div className="warning-label">
      <TriangleAlert size={16} />
      <span>{children}</span>
    </div>
  )
}

/** A market bond's identity: name, ISIN and stars on the left, coupon and maturity on the right. */
export function BondSummaryText({ summary }: { summary: BondSummary }) {
  const { t } = useStrings()
  const stars = BondReliability.stars(summary.listingLevel)
  return (
    <div className="bond-summary">
      <div className="bond-summary__main">
        <div className="bond-summary__name">{summary.displayName}</div>
        <div className="bond-summary__meta">
          {summary.isin && <span>{summary.isin}</span>}
          {stars != null && <ReliabilityStars stars={stars} size={10} />}
        </div>
      </div>
      <div className="bond-summary__side">
        {summary.couponPercent && <div>{percent(summary.couponPercent)}</div>}
        {summary.maturityDate && <div className="muted bsmall">{t('bond_maturity_until', formatDate(summary.maturityDate))}</div>}
      </div>
    </div>
  )
}

/** A value with − and + around it, like iOS's Stepper. */
export function StepperRow({ title, value, min, max, step = 1, onChange }: {
  title: ReactNode
  value: number
  min: number
  max: number
  step?: number
  onChange: (value: number) => void
}) {
  const clamp = (v: number) => Math.min(Math.max(v, min), max)
  return (
    <div className="stepper-row">
      <span className="stepper-row__title">{title}</span>
      <IconButton label="−" disabled={value <= min} onClick={() => onChange(clamp(value - step))}><Minus size={18} /></IconButton>
      <IconButton label="+" disabled={value >= max} onClick={() => onChange(clamp(value + step))}><Plus size={18} /></IconButton>
    </div>
  )
}

/** Asks for one line of text, e.g. a portfolio's name. */
export function TextInputDialog(props: {
  open: boolean
  title: string
  initial: string
  placeholder: string
  confirm: string
  message?: string
  onClose: () => void
  onConfirm: (text: string) => void
}) {
  return (
    <Dialog open={props.open} onClose={props.onClose} title={props.title}>
      {props.open && <TextInputBody key={props.initial} {...props} />}
    </Dialog>
  )
}

function TextInputBody({ initial, placeholder, confirm, message, onClose, onConfirm }: {
  initial: string
  placeholder: string
  confirm: string
  message?: string
  onClose: () => void
  onConfirm: (text: string) => void
}) {
  const { t } = useStrings()
  const [text, setText] = useState(initial)
  const submit = () => { onConfirm(text); onClose() }
  return (
    <>
      {message && <p>{message}</p>}
      <TextField label={placeholder} value={text} onChange={setText} autoFocus onEnter={submit} testId="textInput.field" />
      <div className="dialog__actions">
        <Button variant="text" onClick={onClose}>{t('portfolio_alert_cancel')}</Button>
        <Button variant="filled" onClick={submit} data-testid="textInput.confirm">{confirm}</Button>
      </div>
    </>
  )
}

/** A strategy's description, which can run long. */
export function InfoDialog({ open, title, paragraphs, onClose }: {
  open: boolean
  title: string
  paragraphs: string[]
  onClose: () => void
}) {
  const { t } = useStrings()
  return (
    <Dialog open={open} onClose={onClose} title={title} actions={<Button variant="filled" onClick={onClose}>{t('action_done')}</Button>}>
      {paragraphs.map((p, i) => <p key={i} className="bpre">{p}</p>)}
    </Dialog>
  )
}

export interface MenuItem {
  label: string
  onSelect: () => void
  destructive?: boolean
  icon?: ReactNode
}

/**
 * A small popup menu at the pointer: the web's long press (right click) and the "⋮" overflow menu.
 * `open(event, items)` shows it at the event's position.
 */
export function useContextMenu(): [ReactNode, (event: MouseEvent, items: MenuItem[]) => void] {
  const [state, setState] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const menu = ref.current
    if (!state || !menu) return
    // Keep it on screen.
    const rect = menu.getBoundingClientRect()
    if (rect.right > window.innerWidth) menu.style.left = `${Math.max(8, window.innerWidth - rect.width - 8)}px`
    if (rect.bottom > window.innerHeight) menu.style.top = `${Math.max(8, window.innerHeight - rect.height - 8)}px`
    menu.querySelector<HTMLButtonElement>('button')?.focus()
  }, [state])
  useEffect(() => {
    if (!state) return
    const close = () => setState(null)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [state])
  const open = (event: MouseEvent, items: MenuItem[]) => {
    event.preventDefault()
    event.stopPropagation()
    const target = event.currentTarget as HTMLElement
    const fromKeyboard = event.clientX === 0 && event.clientY === 0
    const rect = target.getBoundingClientRect()
    setState({ x: fromKeyboard ? rect.left : event.clientX, y: fromKeyboard ? rect.bottom : event.clientY, items })
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') setState(null)
  }
  const element = state && (
    <div className="ctx-backdrop" onClick={() => setState(null)} onContextMenu={(e) => { e.preventDefault(); setState(null) }}>
      <div ref={ref} className="ctx-menu" role="menu" style={{ left: state.x, top: state.y }} onKeyDown={onKeyDown} onClick={(e) => e.stopPropagation()}>
        {state.items.map((item) => (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            className={item.destructive ? 'ctx-menu__item ctx-menu__item--danger' : 'ctx-menu__item'}
            onClick={() => { setState(null); item.onSelect() }}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
      </div>
    </div>
  )
  return [element, open]
}

/** A compact number input for table cells and seated-bond rows (a decimal comma is fine). */
export function InlineNumberInput({ value, onChange, label, suffix, width = 96, integer }: {
  value: string
  onChange: (value: string) => void
  label: string
  suffix?: string
  width?: number
  integer?: boolean
}) {
  return (
    <span className="inline-input" style={{ width }}>
      <input
        value={value}
        inputMode={integer ? 'numeric' : 'decimal'}
        aria-label={label}
        placeholder={label}
        autoComplete="off"
        onChange={(e) => onChange(e.target.value)}
      />
      {suffix && <span className="inline-input__suffix">{suffix}</span>}
    </span>
  )
}

/** Column sorting for the wide tables. */
export interface TableSort<K extends string> {
  readonly key: K
  readonly ascending: boolean
}

export function SortHeader<K extends string>({ label, column, sort, onSort, numeric }: {
  label: string
  column: K
  sort: TableSort<K> | null
  onSort: (sort: TableSort<K>) => void
  numeric?: boolean
}) {
  const active = sort?.key === column
  return (
    <th className={numeric ? 'num' : undefined} aria-sort={active ? (sort.ascending ? 'ascending' : 'descending') : undefined}>
      <button type="button" onClick={() => onSort({ key: column, ascending: active ? !sort.ascending : true })}>
        {label}{active ? (sort.ascending ? ' ↑' : ' ↓') : ''}
      </button>
    </th>
  )
}

/** Compare nullable values, nulls last in both directions. */
export function compareNullable<V>(a: V | null | undefined, b: V | null | undefined, ascending: boolean, compare: (l: V, r: V) => number): number {
  if (a != null && b != null) return ascending ? compare(a, b) : compare(b, a)
  if (a != null) return -1
  if (b != null) return 1
  return 0
}
