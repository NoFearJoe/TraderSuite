import { useEffect, useState, useSyncExternalStore } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { useLiveQuery } from 'dexie-react-hooks'
import { Temporal } from 'temporal-polyfill'
import { ExchangeID } from '../../exchange/ExchangeTypes'
import { Badge, Segmented } from '../../ui/components'
import { useStrings } from '../../ui/strings'
import { useEnvironment } from '../EnvironmentContext'
import type { ExpirationStatus } from '../Expiration'
import type { FuturesCalc, InstrumentDetail } from '../ViewModels'

/** The calculators' path segments, in English (product owner, 2026-11-18). */
const CALC_SLUGS: Record<FuturesCalc, string> = { lot: 'lot-calculator', averaging: 'averaging' }

/**
 * The futures tab's tools: the two calculators (per contract) and the journal and trade planning (per
 * exchange, product owner 2026-11-21), each a page of its own (see [FuturesPages]).
 */
export type FuturesTool = FuturesCalc | 'journal' | 'planning'
const EXCHANGE_TOOLS = ['journal', 'planning'] as const

/**
 * The futures tab's URLs: ONE page, `/futures`, whose last path segment only switches the calculator
 * (`/futures/lot-calculator`, `/futures/averaging`); the exchange and the contract ride in the query
 * (`?exchange=moex&family=Si&contract=SiZ6`), so a reload or a shared link reopens it.
 */
export const FuturesPaths = {
  home: '/futures',
  slug(calc: FuturesCalc): string {
    return CALC_SLUGS[calc]
  },
  /** The calculator a pathname shows, if any. */
  calcOf(pathname: string): FuturesCalc | null {
    const slug = pathname.replace(/^\/futures\/?/, '').replace(/\/$/, '')
    return (Object.keys(CALC_SLUGS) as FuturesCalc[]).find((calc) => CALC_SLUGS[calc] === slug) ?? null
  },
  /** The tool a pathname shows, if any. */
  toolOf(pathname: string): FuturesTool | null {
    const slug = pathname.replace(/^\/futures\/?/, '').replace(/\/$/, '')
    return FuturesPaths.calcOf(pathname) ?? EXCHANGE_TOOLS.find((it) => it === slug) ?? null
  },
  /** The journal or the planning screen of an exchange. */
  exchangeTool(tool: 'journal' | 'planning', exchange: ExchangeID, extra: Record<string, string | null | undefined> = {}): string {
    return `/futures/${tool}` + query({ exchange: ExchangeID.info(exchange).rawValue, ...extra })
  },
  /** A calculator on the exchange's remembered contract (it resolves like `/futures`). */
  calcOnExchange(calc: FuturesCalc, exchange: ExchangeID, extra: Record<string, string | null | undefined> = {}): string {
    return `/futures/${CALC_SLUGS[calc]}` + query({ exchange: ExchangeID.info(exchange).rawValue, ...extra })
  },
  /** Resolves to the exchange's remembered (or first) contract, or its empty state. */
  exchange(exchange: ExchangeID, extra: Record<string, string | null | undefined> = {}): string {
    return '/futures' + query({ exchange: ExchangeID.info(exchange).rawValue, ...extra })
  },
  workspace(detail: Pick<InstrumentDetail, 'exchange' | 'family' | 'symbol'>, calc: FuturesCalc, extra: Record<string, string | null | undefined> = {}): string {
    return `/futures/${CALC_SLUGS[calc]}` + query({
      exchange: ExchangeID.info(detail.exchange).rawValue, family: detail.family, contract: detail.symbol, ...extra,
    })
  },
}

/** `?a=1&b=2`; empty values are left out. A present key with an empty value (`favorites`) is kept as `key`. */
function query(params: Record<string, string | null | undefined>): string {
  const parts = Object.entries(params)
    .filter(([, value]) => value != null)
    .map(([key, value]) => (value === '' ? encodeURIComponent(key) : `${encodeURIComponent(key)}=${encodeURIComponent(value!)}`))
  return parts.length ? `?${parts.join('&')}` : ''
}

/**
 * The instrument a detail route names. The expiration comes from the watchlist row when the contract
 * is tracked, else from the exchange's list (a bookmark of an untracked contract). Opening a contract
 * of another exchange switches the tab to it, so the list beside it matches.
 */
export function useRouteDetail(): InstrumentDetail | null | undefined {
  const env = useEnvironment()
  const [params] = useSearchParams()
  const exchange = ExchangeID.fromRawValue(params.get('exchange') ?? '')
  const family = params.get('family') ?? ''
  const symbol = params.get('contract') ?? ''
  const entry = useLiveQuery(
    async () => (exchange ? ((await env.watchlist.bySymbol(symbol, ExchangeID.info(exchange).rawValue)) ?? null) : null),
    [env, exchange, symbol],
  )
  const [listed, setListed] = useState<{ symbol: string; expiration: Temporal.Instant | null } | null>(null)

  useEffect(() => {
    if (exchange && env.selectedExchange !== exchange && env.availableExchanges.includes(exchange)) {
      env.selectedExchange = exchange
    }
  }, [env, exchange])

  useEffect(() => {
    if (!exchange || entry !== null) return
    let live = true
    env.registry.adapter(exchange)?.fetchInstruments()
      .then((list) => {
        const found = list.find((it) => it.symbol === symbol)
        if (live && found) setListed({ symbol, expiration: found.expiration })
      })
      .catch(() => undefined)
    return () => { live = false }
  }, [env, exchange, symbol, entry])

  if (!exchange || !symbol) return null
  if (entry === undefined) return undefined // still reading the store
  const expiration = entry?.activeExpiration ?? (listed?.symbol === symbol ? listed.expiration : null)
  return { exchange, family, symbol, expiration, iconUrl: entry?.iconUrl ?? null }
}

/** A media query as state (wide = the sidebar layout). */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      const list = window.matchMedia(query)
      list.addEventListener('change', listener)
      return () => list.removeEventListener('change', listener)
    },
    () => window.matchMedia(query).matches,
    () => false,
  )
}

export const useIsWide = () => useMediaQuery('(min-width: 1024px)')

/** The watchlist's expiration mark: only when it matters (soon or past). */
export function ExpirationBadge({ status }: { status: ExpirationStatus }) {
  const { t, plural } = useStrings()
  switch (status.kind) {
    case 'expired':
      return <Badge tone="sell">{t('web_status_expired')}</Badge>
    case 'expiringSoon':
      return (
        <Badge tone="warning">
          {status.daysLeft === 0 ? t('web_status_last_day') : plural('web_status_days_left', status.daysLeft)}
        </Badge>
      )
    default:
      return null
  }
}

/** A key handler for page-level shortcuts that must not fire while typing. */
export function useGlobalKey(handler: (event: KeyboardEvent) => void, deps: readonly unknown[]): void {
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return
      if (document.querySelector('dialog[open]')) return
      handler(event)
    }
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
}

/** On top of the calculators' pane: lot sizing | averaging. */
export function ToolPicker({ value, onChange }: { value: FuturesCalc; onChange: (calc: FuturesCalc) => void }) {
  const { t } = useStrings()
  return (
    <div className="tool-picker">
      <Segmented<FuturesCalc>
        value={value}
        onChange={onChange}
        label={t('web_tool')}
        options={[
          { value: 'lot', label: t('action_position_sizing_short') },
          { value: 'averaging', label: t('averaging_title') },
        ]}
        testIdPrefix="calc.picker."
      />
    </div>
  )
}

/**
 * The futures tab's pages (product owner, 2026-11-21): the calculators (with the favorites beside
 * them), the journal and the planning. The sidebar lists them under "Futures"; a phone has
 * [FuturesPagePicker] on top instead.
 */
export type FuturesPage = 'calculators' | 'journal' | 'planning'

export const FuturesPages = {
  all: ['calculators', 'journal', 'planning'] as const,
  of(pathname: string): FuturesPage {
    const tool = FuturesPaths.toolOf(pathname)
    return tool === 'journal' || tool === 'planning' ? tool : 'calculators'
  },
  /** The calculators resolve to the exchange's remembered contract and calculator. */
  path(page: FuturesPage, exchange: ExchangeID): string {
    return page === 'calculators' ? FuturesPaths.exchange(exchange) : FuturesPaths.exchangeTool(page, exchange)
  },
  titleKey: { calculators: 'web_futures_calculators', journal: 'web_tool_journal', planning: 'web_tool_planning' } as const,
}

/** A phone's way between the futures pages (the sidebar's list on a wide screen). */
export function FuturesPagePicker({ page }: { page: FuturesPage }) {
  const { t } = useStrings()
  const env = useEnvironment()
  const navigate = useNavigate()
  return (
    <div className="futures-pages tool-picker">
      <Segmented<FuturesPage>
        value={page}
        onChange={(it) => navigate(FuturesPages.path(it, env.selectedExchange))}
        label={t('tab_futures')}
        options={FuturesPages.all.map((it) => ({ value: it, label: t(FuturesPages.titleKey[it]) }))}
        testIdPrefix="futures.page."
      />
    </div>
  )
}

/** Where the calculator picker goes: [detail]'s contract when there is one, else the exchange's remembered contract. */
export function useToolNavigation(exchange: ExchangeID, detail?: InstrumentDetail | null): (calc: FuturesCalc) => void {
  const navigate = useNavigate()
  return (calc) => {
    if (detail) navigate(FuturesPaths.workspace(detail, calc), { replace: true })
    else navigate(FuturesPaths.calcOnExchange(calc, exchange), { replace: true })
  }
}
