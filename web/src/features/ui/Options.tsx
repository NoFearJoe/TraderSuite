/**
 * The options tab (Android `ui/Options.kt`): the board of underlyings with the strategies segment, and
 * one underlying's chain. The board is the master list; the detail pane ALWAYS shows something: the
 * selected underlying's chain (the last one of the exchange, else the board's first), or an option's
 * card / a strategy with Back to the chain. On a phone the detail is the main screen and
 * the board opens full screen through `?list=1` (a header control on the chain).
 */
import { useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { Navigate, useLocation, useNavigate, useSearchParams } from 'react-router'
import { useLiveQuery } from 'dexie-react-hooks'
import { Layers, List as ListIcon, Plus, ScatterChart, SearchX, Trash2, WifiOff } from 'lucide-react'
import { type Decimal, ZERO } from '../../core/decimal'
import type { OptionSummary } from '../../exchange/Capabilities'
import { ExchangeID } from '../../exchange/ExchangeTypes'
import type { OptionStrategyEntity } from '../../persistence/Entities'
import {
  Button, ConfirmDialog, Dialog, EmptyState, IconButton, List, ListRow, Page, PageHeader, Segmented, SelectChip,
  Spinner, TextField,
} from '../../ui/components'
import { useObservable } from '../../ui/Observable'
import { MasterDetail } from '../../ui/shell'
import { useStrings } from '../../ui/strings'
import type { AppEnvironment } from '../AppEnvironment'
import { useEnvironment } from '../EnvironmentContext'
import { formatDate, formatDecimal, formatMoney, formatStrike, parseDecimal } from '../Formatting'
import {
  OptionChainViewModel, OptionStrategyListViewModel, OptionsViewModel, displayCode, initialOptionsExchange,
  initialOptionsFamily, lastFamilyKey, type StrikeRow,
} from '../Options'
import { LIST_PARAM, querySuffix, useIsWide } from './BondCommon'
import { SectionAbout, useSectionHead } from '../../seo/SectionAbout'
import { ExchangeMenu, InstrumentIcon, useFamilyDisplayName, useResolve } from './Common'
import { OptionsHelp } from './OptionTutorials'
import './Options.css'

const EXCHANGE_KEY = 'options.exchange'
const SEGMENT_KEY = 'options.segment'
type Segment = 'board' | 'strategies'

// Shared state of the tab

/** The board and its chain cache live as long as the page: a chain can be 13 MB to refetch. */
const boards = new WeakMap<AppEnvironment, OptionsViewModel>()

export function useOptionsBoard(): OptionsViewModel {
  const env = useEnvironment()
  let board = boards.get(env)
  if (!board) {
    board = new OptionsViewModel(env.registry)
    boards.set(env, board)
  }
  return useObservable(board)
}

/** Exchanges whose adapter lists options, in the switcher's order. */
export function optionExchanges(env: AppEnvironment): ExchangeID[] {
  return env.availableExchanges.filter((it) => env.registry.optionChainProvider(it) != null)
}

/** The exchange in the URL (`?exchange=`), when it is one that has options. */
export function useOptionsExchange(): ExchangeID | null {
  const env = useEnvironment()
  const [params] = useSearchParams()
  const id = ExchangeID.fromRawValue(params.get('exchange') ?? '')
  return id && optionExchanges(env).includes(id) ? id : null
}

/**
 * The options tab's tools (product owner, 2026-11-18: the path names only the section and the tool, in
 * English; the selection rides in the query): `chain` (`underlying`), `option` (the card: `underlying`
 * + `symbol`, `f` the price typed on the chain) and `strategy` (`id`). Every screen carries `exchange`.
 */
export type OptionsTool = 'chain' | 'option' | 'strategy'

/** `/options[/<tool>]?exchange=<raw>&…`; empty values are left out. */
export function optionsPath(exchange: ExchangeID, tool?: OptionsTool, params: Record<string, string | null | undefined> = {}): string {
  return `/options${tool ? `/${tool}` : ''}` + querySuffix({ exchange: ExchangeID.info(exchange).rawValue, ...params })
}

/** The underlying the URL names (the chain's, or the card's). */
function useRouteFamily(): string | null {
  const { pathname } = useLocation()
  const [params] = useSearchParams()
  return pathname === '/options/chain' || pathname === '/options/option' ? params.get('underlying') : null
}

/** A price field's text moved by [steps] ticks (↑/↓ on a desktop keyboard); never below zero. */
export function steppedText(text: string, tick: Decimal, steps: number): string {
  const next = (parseDecimal(text) ?? ZERO).plus(tick.times(steps))
  return (next.lt(0) ? ZERO : next).toFixed()
}

/**
 * Centers [element] in its nearest scrolling ancestor only. `scrollIntoView` would also scroll the
 * shell's overflow-hidden frame and shift the whole layout.
 */
export function centerInScroller(element: HTMLElement | null): void {
  if (!element) return
  let parent = element.parentElement
  while (parent && !(/(auto|scroll)/.test(getComputedStyle(parent).overflowY) && parent.scrollHeight > parent.clientHeight)) {
    parent = parent.parentElement
  }
  // Never scroll the page itself (the shell's main column): that would push the screen's header,
  // with its back and list buttons, off screen. Only the chain's own scroller moves.
  if (!parent || parent.classList.contains('shell__main') || parent.classList.contains('md__detail') || parent === document.documentElement || parent === document.body) return
  const rect = element.getBoundingClientRect()
  const box = parent.getBoundingClientRect()
  parent.scrollTop += rect.top - box.top - (parent.clientHeight - rect.height) / 2
}

/** The underlying's name: the friendly one when the app knows it, else the feed's. */
export function useUnderlyingTitle(): (family: string, feedName?: string) => string {
  const friendly = useFamilyDisplayName()
  return (family, feedName) => {
    const name = friendly(family)
    return name !== family ? name : (feedName ?? displayCode(family))
  }
}

/** A native select dressed as a button: a menu of actions, accessible and keyboard-friendly. */
export function ActionMenu({ label, icon, options, onSelect, variant = 'tonal', testId }: {
  label: string
  icon?: ReactNode
  options: { value: string; label: string }[]
  onSelect: (value: string) => void
  variant?: 'tonal' | 'text' | 'outlined'
  testId?: string
}) {
  return (
    <label className={`btn btn--${variant} action-menu`}>
      {icon}
      <span>{label}</span>
      <select
        value=""
        aria-label={label}
        data-testid={testId}
        onChange={(e) => {
          const value = e.target.value
          e.target.value = ''
          if (value) onSelect(value)
        }}
      >
        <option value="" disabled>{label}</option>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  )
}

// Routes' screens

/**
 * `/options[/<tool>]`: the board next to (or, on a phone with `?list=1`, instead of) the detail. Without
 * `?exchange=` it adds the remembered exchange (else the site's default when it has options), keeping
 * the tool and the rest of the query.
 */
export function OptionsHome() {
  useSectionHead('options')
  const env = useEnvironment()
  const { t } = useStrings()
  const exchange = useOptionsExchange()
  const [params] = useSearchParams()
  const { pathname } = useLocation()
  const listOpen = params.has(LIST_PARAM)
  useEffect(() => {
    if (exchange) env.preferences.putString(EXCHANGE_KEY, ExchangeID.info(exchange).rawValue)
  }, [env, exchange])
  if (!exchange) {
    const initial = initialOptionsExchange({
      saved: env.preferences.getString(EXCHANGE_KEY),
      defaultExchange: env.defaultExchange,
      exchanges: optionExchanges(env),
    })
    if (!initial) return <Page><EmptyState title={t('options_error_title')} description={t('options_error_unsupported')} /></Page>
    const next = new URLSearchParams(params)
    next.set('exchange', ExchangeID.info(initial).rawValue)
    return <Navigate to={`${pathname}?${next.toString()}`} replace />
  }
  return (
    <MasterDetail
      basePath="/options"
      footer={<SectionAbout section="options" />}
      master={<OptionsMaster exchange={exchange} listOpen={listOpen} />}
      placeholder={<OptionsDefaultDetail key={exchange} exchange={exchange} listOpen={listOpen} />}
    />
  )
}

/**
 * `/options` itself has no screen: it opens the remembered underlying's chain at once, else
 * the board's first once the board is in. Only a phone's open board (`?list=1`) stays here.
 */
function OptionsDefaultDetail({ exchange, listOpen }: { exchange: ExchangeID; listOpen: boolean }) {
  const env = useEnvironment()
  const { t } = useStrings()
  const resolve = useResolve()
  const board = useOptionsBoard()
  const wide = useIsWide()
  if (listOpen && !wide) return null
  const loaded = board.exchange === exchange && board.underlyings.length > 0
  const family = initialOptionsFamily(
    env.preferences.getString(lastFamilyKey(exchange)),
    loaded ? board.underlyings.map((it) => it.family) : null,
  )
  if (family) return <Navigate to={optionsPath(exchange, 'chain', { underlying: family })} replace />
  if (board.isLoading || (board.exchange !== exchange && !board.errorMessage)) {
    return <div className="opt-loading"><Spinner label={t('options_loading')} /><span>{t('options_loading')}</span></div>
  }
  return (
    <Page>
      <EmptyState
        icon={board.errorMessage ? <WifiOff size={40} /> : <ScatterChart size={40} />}
        title={t(board.errorMessage ? 'options_error_title' : 'options_empty_title')}
        description={board.errorMessage ? resolve(board.errorMessage) : t('options_empty_description')}
      />
    </Page>
  )
}

/** Phone only: the chain header's control that opens the board (underlyings, strategies) full screen. */
function OpenBoardButton({ exchange }: { exchange: ExchangeID }) {
  const { t } = useStrings()
  const navigate = useNavigate()
  return (
    <IconButton
      className="hide-wide"
      label={t('options_segment_board')}
      onClick={() => navigate(optionsPath(exchange, undefined, { [LIST_PARAM]: '1' }))}
      data-testid="options.openList"
    >
      <ListIcon size={22} />
    </IconButton>
  )
}

/**
 * The tab's root. "Board": the market's underlyings -> chain -> card, first since strategies start
 * empty for a newcomer. "Strategies": saved multi-leg constructions. While searching, the board
 * results show regardless of the segment.
 */
function OptionsMaster({ exchange, listOpen }: { exchange: ExchangeID; listOpen: boolean }) {
  const env = useEnvironment()
  const { t } = useStrings()
  const navigate = useNavigate()
  const board = useOptionsBoard()
  const raw = ExchangeID.info(exchange).rawValue
  const [segment, setSegmentState] = useState<Segment>(() =>
    env.preferences.getString(SEGMENT_KEY) === 'strategies' ? 'strategies' : 'board')
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(false)
  const lists = useMemo(() => new OptionStrategyListViewModel(env.optionStrategies, exchange), [env, exchange])
  const isSearchActive = query.trim() !== ''
  const searchRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    board.load(exchange)
  }, [board, exchange])

  // `/` focuses search, as on the other tabs.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (event.key !== '/' || target?.closest('input, textarea, select, [contenteditable]')) return
      event.preventDefault()
      searchRef.current?.querySelector('input')?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const setSegment = (value: Segment) => {
    setSegmentState(value)
    env.preferences.putString(SEGMENT_KEY, value)
  }

  const exchanges = optionExchanges(env)
  return (
    <div className="opt-master">
      <PageHeader
        // Phone, board open: back to the chain it was opened from.
        back={listOpen ? optionsPath(exchange) : undefined}
        title={t('tab_options')}
        leading={exchanges.length > 1 && (
          <ExchangeMenu
            selected={exchange}
            options={exchanges}
            onSelect={(it) => navigate(optionsPath(it, undefined, { [LIST_PARAM]: listOpen ? '1' : null }))}
            testId="options.exchange"
          />
        )}
        actions={segment === 'strategies' && (
          <IconButton label={t('option_strategy_create')} onClick={() => setCreating(true)}>
            <Plus size={22} />
          </IconButton>
        )}
      />
      <div ref={searchRef}>
        <TextField label={t('options_search_prompt')} value={query} onChange={setQuery} type="search" />
      </div>
      {!isSearchActive && (
        <Segmented<Segment>
          options={[
            { value: 'board', label: t('options_segment_board') },
            { value: 'strategies', label: t('options_segment_strategies') },
          ]}
          value={segment}
          onChange={setSegment}
          testIdPrefix="options.segment."
        />
      )}
      {isSearchActive || segment === 'board'
        ? <BoardList exchange={exchange} query={query} />
        : <StrategiesList exchange={exchange} exchangeRaw={raw} model={lists} onCreate={() => setCreating(true)} />}
      {creating && <StrategyCreateDialog
        onClose={() => setCreating(false)}
        onCreate={async (name, family, fallback) => {
          setCreating(false)
          const created = await lists.create(name, family, fallback)
          navigate(optionsPath(exchange, 'strategy', { id: created.id }))
        }}
      />}
    </div>
  )
}

function BoardList({ exchange, query }: { exchange: ExchangeID; query: string }) {
  const { t } = useStrings()
  const resolve = useResolve()
  const navigate = useNavigate()
  const board = useOptionsBoard()
  const friendly = useFamilyDisplayName()
  const title = useUnderlyingTitle()
  const selected = useRouteFamily()
  const zone = ExchangeID.info(exchange).zone
  const families = board.families(query, friendly)

  if (board.isLoading && board.underlyings.length === 0) {
    return <div className="opt-loading"><Spinner label={t('options_loading')} /><span>{t('options_loading')}</span></div>
  }
  if (board.errorMessage && board.underlyings.length === 0) {
    return (
      <EmptyState
        icon={<WifiOff size={40} />}
        title={t('options_error_title')}
        description={resolve(board.errorMessage)}
        action={<Button variant="filled" onClick={() => board.load(exchange, true)}>{t('action_retry')}</Button>}
      />
    )
  }
  if (families.length === 0 && query.trim() === '') {
    return <EmptyState icon={<ScatterChart size={40} />} title={t('options_empty_title')} description={t('options_empty_description')} />
  }
  if (families.length === 0) return <EmptyState icon={<SearchX size={40} />} title={t('android_search_no_results', query.trim())} />
  return (
    <>
      <List>
        {families.map((underlying) => {
          const code = displayCode(underlying.family)
          return (
            <ListRow
              key={underlying.family}
              testId={`optionFamily.${underlying.family}`}
              selected={selected === underlying.family}
              leading={<InstrumentIcon family={code} />}
              title={title(underlying.family, underlying.displayName)}
              subtitle={underlying.expirationCount != null ? t('option_family_subtitle', code, underlying.expirationCount) : code}
              trailing={underlying.nearestExpiration && (
                <div className="opt-nearest">
                  {formatDate(underlying.nearestExpiration, zone)}
                  <small>{t('option_family_nearest')}</small>
                </div>
              )}
              onClick={() => navigate(optionsPath(exchange, 'chain', { underlying: underlying.family }))}
            />
          )
        })}
      </List>
      <p className="opt-footer">{t(exchange === ExchangeID.MOEX ? 'options_board_footer' : 'options_board_footer_cboe')}</p>
    </>
  )
}

function StrategiesList({ exchange, exchangeRaw, model, onCreate }: {
  exchange: ExchangeID
  exchangeRaw: string
  model: OptionStrategyListViewModel
  onCreate: () => void
}) {
  const env = useEnvironment()
  const { t } = useStrings()
  const navigate = useNavigate()
  const strategies = useLiveQuery(() => env.optionStrategies.all(exchangeRaw), [env, exchangeRaw])
  const { pathname } = useLocation()
  const [params] = useSearchParams()
  const selected = pathname === '/options/strategy' ? params.get('id') : null
  const [deleting, setDeleting] = useState<OptionStrategyEntity | null>(null)

  if (!strategies) return null
  if (strategies.length === 0) {
    return (
      <EmptyState
        icon={<Layers size={40} />}
        title={t('option_strategies_empty_title')}
        description={t('option_strategies_empty_description')}
        action={<Button variant="filled" icon={<Plus size={18} />} onClick={onCreate}>{t('option_strategy_create')}</Button>}
      />
    )
  }
  return (
    <>
      <List>
        {strategies.map((strategy) => {
          const code = displayCode(strategy.underlyingFamily)
          return (
            <ListRow
              key={strategy.id}
              testId={`strategyRow.${strategy.id}`}
              selected={selected === strategy.id}
              leading={<InstrumentIcon family={code} />}
              title={strategy.name}
              subtitle={t('option_strategy_row_subtitle', code, model.legCount(strategy))}
              onClick={() => navigate(optionsPath(exchange, 'strategy', { id: strategy.id }))}
              onContextMenu={(event) => { event.preventDefault(); setDeleting(strategy) }}
              actions={
                <IconButton label={t('action_delete')} onClick={() => setDeleting(strategy)}>
                  <Trash2 size={18} />
                </IconButton>
              }
            />
          )
        })}
      </List>
      <ConfirmDialog
        open={deleting != null}
        title={deleting?.name ?? ''}
        confirmLabel={t('action_delete')}
        destructive
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          const strategy = deleting
          if (!strategy) return
          model.delete(strategy)
          if (selected === strategy.id) navigate(optionsPath(exchange), { replace: true })
        }}
      />
    </>
  )
}

/** An optional name plus the underlying, picked from the board. Creating opens the editor. */
function StrategyCreateDialog({ onClose, onCreate }: {
  onClose: () => void
  onCreate: (name: string, family: string, fallbackName: string) => void
}) {
  const { t } = useStrings()
  const board = useOptionsBoard()
  const friendly = useFamilyDisplayName()
  const title = useUnderlyingTitle()
  const [name, setName] = useState('')
  const [filter, setFilter] = useState('')
  const families = board.families(filter, friendly)
  return (
    <Dialog open onClose={onClose} title={t('option_strategy_create')}
      actions={<Button variant="text" onClick={onClose}>{t('action_cancel')}</Button>}>
      <TextField label={t('option_strategy_name_placeholder')} value={name} onChange={setName} hint={t('option_strategy_name_footer')} autoFocus />
      <h3>{t('option_strategy_pick_family')}</h3>
      <TextField label={t('options_search_prompt')} value={filter} onChange={setFilter} type="search" />
      {board.underlyings.length === 0 && board.isLoading && <div className="opt-loading"><Spinner /></div>}
      {board.underlyings.length === 0 && !board.isLoading && <p className="opt-note">{t('options_error_load')}</p>}
      {board.underlyings.length > 0 && (
        <div className="opt-picker">
          <List>
            {families.map((underlying) => {
              const code = displayCode(underlying.family)
              const name0 = title(underlying.family, underlying.displayName)
              return (
                <ListRow
                  key={underlying.family}
                  leading={<InstrumentIcon family={code} size={32} />}
                  title={name0}
                  trailing={<span className="faint">{code}</span>}
                  onClick={() => onCreate(name, underlying.family, name0)}
                />
              )
            })}
          </List>
        </div>
      )}
    </Dialog>
  )
}

// The chain

/** Loads one underlying's chain through the board's cache: shared by the chain, card and editor. */
export function useChain(exchange: ExchangeID, family: string): OptionSummary[] | null {
  const board = useOptionsBoard()
  const [loaded, setLoaded] = useState<{ key: string; chain: OptionSummary[] } | null>(null)
  const key = `${exchange}/${family}`
  const cached = board.cachedChain(family)
  useEffect(() => {
    if (cached && board.exchange === exchange) return
    let live = true
    board.loadChain(family, exchange).then((chain) => { if (live) setLoaded({ key, chain }) })
    return () => { live = false }
  }, [board, exchange, family, key, cached])
  if (cached && board.exchange === exchange) return cached
  return loaded?.key === key ? loaded.chain : null
}

/**
 * One underlying's chain: series picker, the price that centers it, and the strike table. Loads on
 * demand (Cboe serves one heavy document per underlying; MOEX slices its cached board).
 */
export function OptionChainScreen() {
  const exchange = useOptionsExchange()
  const [params] = useSearchParams()
  const family = params.get('underlying') ?? ''
  if (!exchange) return null
  return <ChainLoader key={`${exchange}/${family}`} exchange={exchange} family={family} />
}

function ChainLoader({ exchange, family }: { exchange: ExchangeID; family: string }) {
  const { t } = useStrings()
  const board = useOptionsBoard()
  const title = useUnderlyingTitle()
  const chain = useChain(exchange, family)
  const env = useEnvironment()
  const feedName = board.underlyings.find((it) => it.family === family)?.displayName
  // The tab reopens on this underlying (per exchange) once it proved to have a chain.
  const hasChain = (chain?.length ?? 0) > 0
  useEffect(() => {
    if (hasChain) env.preferences.putString(lastFamilyKey(exchange), family)
  }, [env, exchange, family, hasChain])
  return (
    <Page className="opt-detail">
      <PageHeader title={title(family, feedName)} leading={<OpenBoardButton exchange={exchange} />} actions={<OptionsHelp tool="chain" />} />
      {chain == null
        ? <div className="opt-loading"><Spinner label={t('options_loading')} /><span>{t('options_loading')}</span></div>
        : <ChainContent exchange={exchange} family={family} chain={chain} />}
    </Page>
  )
}

function ChainContent({ exchange, family, chain }: { exchange: ExchangeID; family: string; chain: OptionSummary[] }) {
  const env = useEnvironment()
  const { t } = useStrings()
  const navigate = useNavigate()
  const [search, setSearch] = useSearchParams()
  const [model] = useState(() => {
    const created = new OptionChainViewModel({ family, exchange, chain })
    // A shared link or a reload keeps its series.
    const series = Number(search.get('series'))
    const match = created.expirations.find((it) => it.epochMilliseconds === series)
    if (match) created.selectExpiration(match)
    return created
  })
  useObservable(model)
  const zone = ExchangeID.info(exchange).zone

  // Another series may sit on another contract: refill, if still empty.
  useEffect(() => {
    const provider = env.registry.optionChainProvider(exchange)
    if (provider) model.autoFillFuturesPrice(provider)
  }, [env, exchange, model, model.selectedExpiration])

  const rows = model.rows
  const atm = model.atmStrike
  const margined = rows.some((row) => row.call?.marginBuy != null || row.put?.marginBuy != null)

  // Center the table on the ATM strike once per series, when it first becomes known.
  const centered = useRef<number | null>(null)
  const atmRow = useRef<HTMLTableRowElement>(null)
  const seriesKey = model.selectedExpiration?.epochMilliseconds ?? null
  useEffect(() => {
    if (atm == null || centered.current === seriesKey) return
    centered.current = seriesKey
    centerInScroller(atmRow.current)
  }, [atm, seriesKey])

  const open = (option: OptionSummary) => {
    const typed = model.typedFuturesPriceText.trim()
    navigate(optionsPath(exchange, 'option', { underlying: family, symbol: option.symbol, f: typed || null }))
  }

  return (
    <>
      <div className="opt-controls">
        <SelectChip
          label={t('option_chain_series')}
          value={String(seriesKey ?? '')}
          options={model.expirations.map((it) => ({ value: String(it.epochMilliseconds), label: formatDate(it, zone) }))}
          onChange={(value) => {
            model.selectExpiration(model.expirations.find((it) => String(it.epochMilliseconds) === value) ?? null)
            setSearch((params) => { params.set('series', value); return params }, { replace: true })
          }}
        />
        <TextField
          label={t('option_chain_futures_price')}
          value={model.futuresPriceText}
          onChange={(value) => model.setFuturesPriceText(value)}
          decimal
          hint={model.underlyingSymbol ? t('option_chain_underlying_format', displayCode(model.underlyingSymbol)) : undefined}
          testId="chain.futures"
        />
      </div>
      <p className="opt-note">{t('option_chain_futures_footer')}</p>
      {rows.length === 0
        ? <p className="opt-note">{t('option_chain_empty')}</p>
        : (
          <div className="chain-wrap">
            <table className="chain">
              <thead>
                <tr className="chain__sides">
                  {margined && <th className="chain__wide">{t('field_margin_sell')}</th>}
                  <th>{t('option_chain_call')}</th>
                  <th>{t('option_chain_strike')}</th>
                  <th>{t('option_chain_put')}</th>
                  {margined && <th className="chain__wide">{t('field_margin_sell')}</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const isAtm = atm != null && row.strike.eq(atm)
                  return (
                    <ChainRow
                      key={row.strike.toString()}
                      row={row}
                      isAtm={isAtm}
                      rowRef={isAtm ? atmRow : undefined}
                      exchange={exchange}
                      margined={margined}
                      onOpen={open}
                    />
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      <p className="opt-footer">{t(exchange === ExchangeID.MOEX ? 'option_chain_margin_footer' : 'option_chain_premium_footer')}</p>
    </>
  )
}

/** call | strike | put. MOEX cells show the buyer's margin (the seller's beside it when wide), Cboe cells the delayed premium. */
function ChainRow({ row, isAtm, rowRef, exchange, margined, onOpen }: {
  row: StrikeRow
  isAtm: boolean
  rowRef?: Ref<HTMLTableRowElement>
  exchange: ExchangeID
  margined: boolean
  onOpen: (option: OptionSummary) => void
}) {
  const currency = ExchangeID.info(exchange).currencyCode
  const aux = (option: OptionSummary | null) => (
    <td className="chain__wide chain__aux">{option?.marginSell != null ? formatMoney(option.marginSell, currency) : '—'}</td>
  )
  return (
    <tr ref={rowRef} className={isAtm ? 'chain__atm' : undefined} aria-current={isAtm ? 'true' : undefined} data-strike={row.strike.toFixed()}>
      {margined && aux(row.call)}
      <td><SideCell option={row.call} side="call" currency={currency} onOpen={onOpen} /></td>
      <td className="chain__strike">{formatStrike(row.strike)}</td>
      <td><SideCell option={row.put} side="put" currency={currency} onOpen={onOpen} /></td>
      {margined && aux(row.put)}
    </tr>
  )
}

function SideCell({ option, side, currency, onOpen }: {
  option: OptionSummary | null
  side: 'call' | 'put'
  currency: string
  onOpen: (option: OptionSummary) => void
}) {
  if (!option) return <span className="faint">—</span>
  const label = option.marginBuy != null
    ? formatMoney(option.marginBuy, currency)
    : option.referencePremium != null ? formatDecimal(option.referencePremium) : '—'
  return (
    <button
      type="button"
      className={`chain__cell chain__cell--${side}`}
      data-testid={`optionCell.${option.symbol}`}
      title={option.displayName}
      onClick={() => onOpen(option)}
    >
      {label}
    </button>
  )
}
