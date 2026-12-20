import { useEffect, useRef, useState, type DragEvent, type MouseEvent } from 'react'
import { Navigate, Outlet, useLocation, useNavigate, useSearchParams } from 'react-router'
import { useLiveQuery } from 'dexie-react-hooks'
import {
  ArrowDown, ArrowUp, ChevronDown, ChevronUp, CirclePlus, GripVertical, Search, SearchX, Star, Trash2, X,
} from 'lucide-react'
import { Temporal } from 'temporal-polyfill'
import { ExchangeID, type InstrumentSummary } from '../../exchange/ExchangeTypes'
import type { WatchlistEntity } from '../../persistence/Entities'
import { Banner, Button, EmptyState, IconButton, Spinner } from '../../ui/components'
import { useObservable } from '../../ui/Observable'
import { useStrings } from '../../ui/strings'
import { useEnvironment } from '../EnvironmentContext'
import { ExpirationPolicy } from '../Expiration'
import { formatDate } from '../Formatting'
import { FuturesCalc, FuturesMemory, InstrumentDetail, WatchlistViewModel } from '../ViewModels'
import { FuturesCalcScreen } from './Calculators'
import { ExchangeMenu, InstrumentIcon, useFamilyDisplayName, useResolve } from './Common'
import {
  ExpirationBadge, FuturesPagePicker, FuturesPages, FuturesPaths, ToolPicker, useGlobalKey, useIsWide, useRouteDetail, useToolNavigation,
} from './FuturesCommon'
import { HowToButton } from '../../ui/tutorial/Tutorial'
import { LotCalcTutorial } from './LotCalcTutorial'
import { AveragingTutorial } from './AveragingTutorial'
import { InstrumentInfoPanel } from './InstrumentInfo'
import { useRowContextMenu, type MenuItem } from './RowContextMenu'
import { SectionAbout, useSectionHead } from '../../seo/SectionAbout'
import './Futures.css'

/** How many contracts a search group shows before the user expands it. */
const COLLAPSED_LIMIT = 2

/** `?favorites` opens the favorites over the calculator on a phone; `=search` also focuses the search. */
const FAVORITES_PARAM = 'favorites'

/** The calculator the current URL shows, for keeping it when the contract changes. */
function useCurrentWorkspace(): { exchange: string; symbol: string; calc: FuturesCalc } | null {
  const { pathname } = useLocation()
  const [params] = useSearchParams()
  const calc = FuturesPaths.calcOf(pathname)
  const symbol = params.get('contract')
  return calc && symbol ? { exchange: params.get('exchange') ?? '', symbol, calc } : null
}

/** The current URL with the favorites flag set (`''` opens them, `'search'` also focuses the search) or removed. */
function withFavorites(pathname: string, search: string, value: string | null): string {
  const params = new URLSearchParams(search)
  if (value == null) params.delete(FAVORITES_PARAM)
  else params.set(FAVORITES_PARAM, value)
  const text = params.toString().replace(new RegExp(`${FAVORITES_PARAM}=(&|$)`), `${FAVORITES_PARAM}$1`)
  return text ? `${pathname}?${text}` : pathname
}

/**
 * The futures tab's frame. Calculators, wide: the favorites in the middle pane and the calculator
 * workspace (picker, calculator, the contract's info) on the right, never empty; phone: the workspace
 * is the screen and the favorites open over it (`?favorites`) from the contract header. The journal and
 * the planning have no favorites pane (product owner, 2026-11-21). A phone gets the page picker on top.
 */
export function FuturesLayout() {
  const [params] = useSearchParams()
  const { pathname } = useLocation()
  const page = FuturesPages.of(pathname)
  const listOpen = params.has(FAVORITES_PARAM)
  useSectionHead('futures')
  // The favorites belong to the calculators only: the journal and the planning take the whole pane.
  if (page !== 'calculators') {
    return (
      <div className="md md--single futures-layout">
        <div className="md__detail"><FuturesPagePicker page={page} /><Outlet /><SectionAbout section="futures" /></div>
      </div>
    )
  }
  return (
    <div className={listOpen ? 'md futures-layout futures-layout--list' : 'md futures-layout'}>
      <div className="md__master"><FavoritesMaster /></div>
      <div className="md__detail"><FuturesPagePicker page={page} /><Outlet /><SectionAbout section="futures" /></div>
    </div>
  )
}

/** Opens the favorites on a phone (a pushed entry, so back closes them); on a wide screen it only focuses search. */
export function useOpenFavorites(): (focusSearch?: boolean) => void {
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  return (focusSearch = false) => navigate(
    withFavorites(pathname, search, focusSearch ? 'search' : ''),
    { state: { favoritesPushed: true } },
  )
}

/** The favorites: exchange switcher, title, search to add contracts, the watchlist. */
function FavoritesMaster() {
  const { t } = useStrings()
  const resolve = useResolve()
  const env = useEnvironment()
  const navigate = useNavigate()
  const location = useLocation()
  const [params, setParams] = useSearchParams()
  const isWide = useIsWide()
  const [model] = useState(() => new WatchlistViewModel(env.watchlist, env.registry))
  useObservable(model)
  const [query, setQuery] = useState('')
  const [searchFocused, setSearchFocused] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const exchange = env.selectedExchange
  const isSearchActive = searchFocused || query !== ''
  const listOpen = params.has(FAVORITES_PARAM)
  const focusRequested = params.get(FAVORITES_PARAM) === 'search'

  useEffect(() => { void model.start() }, [model])
  // Other screens (the info panel's star) change the list too.
  const stored = useLiveQuery(() => env.watchlist.all(), [env])
  useEffect(() => { if (stored) void model.reload() }, [model, stored])
  useEffect(() => { void model.search(query, exchange) }, [model, query, exchange])

  // The empty state's "add" asks for the search field.
  useEffect(() => {
    if (!focusRequested) return
    searchRef.current?.focus()
    setParams((it) => {
      const next = new URLSearchParams(it)
      if (isWide) next.delete(FAVORITES_PARAM)
      else next.set(FAVORITES_PARAM, '')
      return next
    }, { replace: true, state: location.state })
  }, [focusRequested, isWide, setParams, location.state])

  useGlobalKey((event) => {
    if (event.key === '/') {
      event.preventDefault()
      searchRef.current?.focus()
    }
  }, [])

  const clearSearch = () => {
    setQuery('')
    searchRef.current?.blur()
  }

  const closeList = () => {
    if ((location.state as { favoritesPushed?: boolean } | null)?.favoritesPushed) navigate(-1)
    else navigate(withFavorites(location.pathname, location.search, null), { replace: true })
  }

  const selectExchange = (it: ExchangeID) => {
    env.selectedExchange = it
    navigate(FuturesPaths.exchange(it, { [FAVORITES_PARAM]: listOpen ? '' : null }), { replace: listOpen })
  }

  return (
    <div className="page futures-home">
      <header className="page-header futures-header">
        <ExchangeMenu
          selected={exchange}
          options={env.availableExchanges}
          onSelect={selectExchange}
          testId="futures.exchange"
        />
        <h1 className="page-header__title futures-header__title">{t('watchlist_title')}</h1>
        <IconButton label={t('action_close')} className="hide-wide" onClick={closeList} data-testid="futures.favorites.close">
          <X size={20} />
        </IconButton>
      </header>
      <div className="search-field">
        <Search size={18} />
        <input
          ref={searchRef}
          type="search"
          value={query}
          placeholder={t('search_futures_prompt')}
          aria-label={t('search_futures_prompt')}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => setSearchFocused(true)}
          onBlur={() => setSearchFocused(false)}
          onKeyDown={(e) => { if (e.key === 'Escape') clearSearch() }}
          data-testid="futures.search"
        />
        {isSearchActive && (
          <IconButton label={t('action_cancel')} onMouseDown={(e) => e.preventDefault()} onClick={clearSearch}>
            <X size={18} />
          </IconButton>
        )}
      </div>
      {isSearchActive
        ? <SearchResults model={model} query={query} exchange={exchange} onAdded={clearSearch} />
        : (
          <>
            {model.errorMessage && (
              <Banner onDismiss={() => model.setErrorMessage(null)}>{resolve(model.errorMessage)}</Banner>
            )}
            <WatchlistList model={model} exchange={exchange} listOpen={listOpen} />
          </>
        )}
    </div>
  )
}

/** The exchange's watchlist: drag a row (or use the menu) to reorder it, delete from the row or the menu. */
function WatchlistList({ model, exchange, listOpen }: { model: WatchlistViewModel; exchange: ExchangeID; listOpen: boolean }) {
  const { t } = useStrings()
  const env = useEnvironment()
  const navigate = useNavigate()
  const current = useCurrentWorkspace()
  const raw = ExchangeID.info(exchange).rawValue
  const stored = model.watchlist.filter((it) => it.exchangeIDRaw === raw)
  // The dragged order is local until the drop, when it's persisted.
  const [dragged, setDragged] = useState<WatchlistEntity[] | null>(null)
  const [dragID, setDragID] = useState<string | null>(null)
  const items = dragged ?? stored
  const menu = useRowContextMenu()
  const isWideScreen = useIsWide()

  if (items.length === 0) {
    // On a wide screen the calculator pane already explains the empty favorites with its add button.
    if (isWideScreen) return null
    return <EmptyState icon={<Star size={40} />} title={t('empty_watchlist_title')} description={t('empty_watchlist_description')} />
  }

  const calc = current?.calc ?? FuturesMemory.lastCalc(env.preferences)
  const isSelected = (entry: WatchlistEntity) =>
    current != null && current.exchange === entry.exchangeIDRaw && current.symbol === entry.activeSymbol
  // Tapping a contract makes it the current calculator's contract; on a phone it also closes the list.
  const select = (detail: InstrumentDetail) => navigate(FuturesPaths.workspace(detail, calc), { replace: listOpen })
  // Removing the open contract opens the next one the exchange resolves to.
  const remove = async (entry: WatchlistEntity) => {
    const wasSelected = isSelected(entry)
    await model.remove(entry)
    if (wasSelected) navigate(FuturesPaths.exchange(exchange, { [FAVORITES_PARAM]: listOpen ? '' : null }), { replace: true })
  }

  const move = (index: number, delta: number) => {
    const target = index + delta
    if (target < 0 || target >= items.length) return
    const next = [...items]
    next.splice(target, 0, ...next.splice(index, 1))
    void model.reorder(next)
  }

  const onDragOver = (event: DragEvent, overID: string) => {
    if (dragID == null) return
    event.preventDefault()
    const from = items.findIndex((it) => it.id === dragID)
    const to = items.findIndex((it) => it.id === overID)
    if (from < 0 || to < 0 || from === to) return
    const next = [...items]
    next.splice(to, 0, ...next.splice(from, 1))
    setDragged(next)
  }

  const endDrag = () => {
    const order = dragged
    setDragID(null)
    if (order) void model.reorder(order).then(() => setDragged(null))
  }

  return (
    <div className="section__body watchlist" data-testid="watchlist">
      {items.map((entry, index) => {
        const menuItems: MenuItem[] = [
          { label: t('web_move_up'), icon: <ArrowUp size={16} />, onSelect: () => move(index, -1) },
          { label: t('web_move_down'), icon: <ArrowDown size={16} />, onSelect: () => move(index, 1) },
          { label: t('action_delete'), icon: <Trash2 size={16} />, destructive: true, onSelect: () => void remove(entry) },
        ].filter((_, i) => !(i === 0 && index === 0) && !(i === 1 && index === items.length - 1))
        return (
          <div
            key={entry.id}
            className="watchlist__item"
            draggable
            onDragStart={(e) => {
              setDragID(entry.id)
              e.dataTransfer.effectAllowed = 'move'
            }}
            onDragOver={(e) => onDragOver(e, entry.id)}
            onDrop={(e) => e.preventDefault()}
            onDragEnd={endDrag}
            data-dragging={dragID === entry.id || undefined}
          >
            <WatchlistRow entry={entry} model={model} selected={isSelected(entry)} onSelect={select} onRemove={() => void remove(entry)} onContextMenu={menu.open(menuItems)} />
          </div>
        )
      })}
      {menu.element}
    </div>
  )
}

/** A watchlist row: selecting it makes the contract current; delete on hover, more in the context menu. */
function WatchlistRow({ entry, model, selected, onSelect, onRemove, onContextMenu }: {
  entry: WatchlistEntity
  model: WatchlistViewModel
  selected: boolean
  onSelect: (detail: InstrumentDetail) => void
  onRemove: () => void
  onContextMenu: (event: MouseEvent) => void
}) {
  const { t } = useStrings()
  const detail = InstrumentDetail.of(entry)
  if (!detail) return null
  const open = () => onSelect(detail)
  return (
    <div
      className={selected ? 'row row--clickable row--selected watchlist-row' : 'row row--clickable watchlist-row'}
      role="button"
      tabIndex={0}
      aria-current={selected || undefined}
      onClick={open}
      onKeyDown={(e) => {
        if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
          e.preventDefault()
          open()
        }
      }}
      onContextMenu={onContextMenu}
      data-testid="watchlistRow"
    >
      <span className="watchlist-row__grip" title={t('web_drag_to_reorder')} aria-hidden="true"><GripVertical size={16} /></span>
      <InstrumentIcon family={entry.family} />
      <div className="row__main">
        <div className="watchlist-row__name">{entry.displayName}</div>
        <div className="row__subtitle watchlist-row__sub">
          <span>{entry.activeSymbol}</span>
          <ExpirationBadge status={model.status(entry)} />
        </div>
      </div>
      <IconButton
        label={t('action_delete')}
        className="watchlist-row__delete"
        onClick={(e) => {
          e.stopPropagation()
          onRemove()
        }}
        data-testid="watchlistRow.delete"
      >
        <Trash2 size={18} />
      </IconButton>
    </div>
  )
}

/**
 * Search hits grouped by instrument, each group a header plus its contracts by expiration. The
 * contract already tracked is hidden; other contracts of its family stay. Clicking one adds it.
 */
function SearchResults({ model, query, exchange, onAdded }: {
  model: WatchlistViewModel
  query: string
  exchange: ExchangeID
  onAdded: () => void
}) {
  const { t } = useStrings()
  const resolve = useResolve()
  const familyName = useFamilyDisplayName()
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const raw = ExchangeID.info(exchange).rawValue
  const groups = new Map<string, InstrumentSummary[]>()
  for (const contract of model.searchResults) {
    if (model.watchlist.some((it) => it.exchangeIDRaw === raw && it.activeSymbol === contract.symbol)) continue
    groups.set(contract.family, [...(groups.get(contract.family) ?? []), contract])
  }
  const zone = ExchangeID.info(exchange).zone

  if (query.trim() === '') return <EmptyState icon={<Search size={36} />} title={t('search_empty_prompt')} />
  if (model.isSearching) return <Spinner />
  if (model.errorMessage) return <EmptyState icon={<SearchX size={36} />} title={resolve(model.errorMessage)} />
  if (groups.size === 0) return <EmptyState icon={<SearchX size={36} />} title={t('android_search_no_results', query)} />

  const add = async (contract: InstrumentSummary) => {
    if (await model.addContract(contract, exchange)) onAdded()
  }

  return (
    <div className="section__body search-results" onMouseDown={(e) => e.preventDefault()}>
      {[...groups.entries()].map(([family, contracts]) => {
        const isExpanded = expanded.has(family)
        const hidden = contracts.length - COLLAPSED_LIMIT
        const toggle = () => {
          const next = new Set(expanded)
          if (isExpanded) next.delete(family)
          else next.add(family)
          setExpanded(next)
        }
        return (
          <div key={family} className="search-group">
            <div className="search-group__header">
              <InstrumentIcon family={family} />
              <span className="search-group__title">
                {familyName(family)}
                {familyName(family) !== family && <span className="muted">{family}</span>}
              </span>
              {hidden > 0 && (
                <Button variant="text" onClick={toggle} icon={isExpanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}>
                  {isExpanded ? t('action_collapse') : t('action_show_more', hidden)}
                </Button>
              )}
            </div>
            {(isExpanded ? contracts : contracts.slice(0, COLLAPSED_LIMIT)).map((contract) => (
              <button
                key={contract.symbol}
                type="button"
                className="search-contract"
                onClick={() => void add(contract)}
                data-testid="search.contract"
              >
                <span className="search-contract__text">
                  <span>{contract.displayName}</span>
                  {contract.expiration && <span className="row__subtitle">{formatDate(contract.expiration, zone)}</span>}
                </span>
                <CirclePlus size={26} className="accent" aria-label={t('action_add')} />
              </button>
            ))}
          </div>
        )
      })}
    </div>
  )
}

/**
 * `/futures` and `/futures/<calculator>` without a `contract`: the exchange's (`?exchange=`, else the
 * last-used one) remembered contract with the calculator of the path (else the one used last); with
 * no favorites, the picker over an empty state.
 */
export function FuturesResolveRoute({ calc }: { calc?: FuturesCalc }) {
  const env = useEnvironment()
  const [params] = useSearchParams()
  const raw = params.get('exchange')
  const named = ExchangeID.fromRawValue(raw ?? '')
  const exchange = named && env.availableExchanges.includes(named) ? named : env.selectedExchange
  const entries = useLiveQuery(() => env.watchlist.all(), [env])

  useEffect(() => {
    if (env.selectedExchange !== exchange) env.selectedExchange = exchange
  }, [env, exchange])

  const favorites = params.has(FAVORITES_PARAM) ? params.get(FAVORITES_PARAM) ?? '' : null
  if (entries === undefined) return <Spinner />
  const start = FuturesMemory.resolve(env.preferences, exchange, entries)
  if (start) return <Navigate to={FuturesPaths.workspace(start.detail, calc ?? start.calc, { [FAVORITES_PARAM]: favorites })} replace />
  return <EmptyWorkspace exchange={exchange} initialCalc={calc} />
}

/** `/futures/<calculator>?exchange=…&family=…&contract=…`: the calculator for one contract. */
export function FuturesWorkspaceRoute({ calc }: { calc: FuturesCalc }) {
  const env = useEnvironment()
  const [params] = useSearchParams()
  const detail = useRouteDetail()
  const toTool = useToolNavigation(detail?.exchange ?? env.selectedExchange, detail)

  useEffect(() => {
    if (detail) FuturesMemory.remember(env.preferences, detail, calc)
  }, [env, detail?.exchange, detail?.family, detail?.symbol, calc]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!params.get('contract')) return <FuturesResolveRoute calc={calc} />
  if (detail === undefined) return <Spinner />
  if (detail === null) return <Navigate to={FuturesPaths.home} replace />
  return (
    <FuturesCalcScreen
      key={`${detail.exchange}-${detail.symbol}-${calc}`}
      detail={detail}
      calc={calc}
      chrome={{
        header: <ContractHeader detail={detail} />,
        picker: <ToolPicker value={calc} onChange={toTool} />,
        info: <InstrumentInfoPanel key={`${detail.exchange}-${detail.symbol}`} detail={detail} />,
        help: <CalcHelp calc={calc} />,
      }}
    />
  )
}

/** "How do I use this?" for the selected calculator, opening its interactive tutorial. */
function CalcHelp({ calc }: { calc: FuturesCalc }) {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  return (
    <>
      <HowToButton onClick={() => setOpen(true)} compact />
      {open && (calc === 'averaging' ? <AveragingTutorial onClose={close} /> : <LotCalcTutorial onClose={close} />)}
    </>
  )
}

/**
 * The current contract over the calculator. On a phone it is the way to the favorites (there is no
 * room for the list beside the calculator); on a wide screen the list is beside it, so it's a title.
 */
function ContractHeader({ detail }: { detail: InstrumentDetail }) {
  const { t } = useStrings()
  const familyName = useFamilyDisplayName()
  const isWide = useIsWide()
  const openFavorites = useOpenFavorites()
  const status = ExpirationPolicy.status(detail.expiration, Temporal.Now.instant(), undefined, ExchangeID.info(detail.exchange).zone)
  const content = (
    <>
      <InstrumentIcon family={detail.family} size={36} />
      <span className="contract-header__titles">
        <span className="contract-header__name">{familyName(detail.family)}</span>
        <span className="contract-header__symbol">
          <span>{detail.symbol}</span>
          <ExpirationBadge status={status} />
        </span>
      </span>
    </>
  )
  if (isWide) return <header className="contract-header" data-testid="futures.contract">{content}</header>
  return (
    <button
      type="button"
      className="contract-header contract-header--button"
      onClick={() => openFavorites()}
      aria-label={`${t('watchlist_title')}: ${familyName(detail.family)} ${detail.symbol}`}
      data-testid="futures.contract"
    >
      {content}
      <ChevronDown size={20} className="contract-header__chevron" />
    </button>
  )
}

/** No favorites on this exchange yet: the picker stays, and the pane points at the search. */
function EmptyWorkspace({ exchange, initialCalc }: { exchange: ExchangeID; initialCalc?: FuturesCalc }) {
  const { t } = useStrings()
  const env = useEnvironment()
  const isWide = useIsWide()
  const openFavorites = useOpenFavorites()
  const [calc, setCalc] = useState(() => initialCalc ?? FuturesMemory.lastCalc(env.preferences))
  return (
    <div className="page calc-page calc-page--empty">
      {/* Help in the top-right corner: beside the favorites button on a phone, the picker otherwise. */}
      {!isWide && (
        <div className="calc-topbar">
          <button type="button" className="contract-header contract-header--button" onClick={() => openFavorites()} data-testid="futures.contract">
            <span className="contract-header__titles">
              <span className="contract-header__name">{t('watchlist_title')}</span>
              <span className="contract-header__symbol">{ExchangeID.info(exchange).displayName}</span>
            </span>
            <ChevronDown size={20} className="contract-header__chevron" />
          </button>
          <CalcHelp calc={calc} />
        </div>
      )}
      <div className="calc-toolbar">
        <ToolPicker
          value={calc}
          onChange={(it) => {
            FuturesMemory.setLastCalc(env.preferences, it)
            setCalc(it)
          }}
        />
        {isWide && <span className="calc-toolbar__end"><CalcHelp calc={calc} /></span>}
      </div>
      <EmptyState
        icon={<Star size={40} />}
        title={t('empty_watchlist_title')}
        description={t('empty_watchlist_description')}
        action={
          <Button variant="filled" icon={<Search size={18} />} onClick={() => openFavorites(true)} data-testid="futures.empty.search">
            {t('action_add_to_watchlist')}
          </Button>
        }
      />
    </div>
  )
}
