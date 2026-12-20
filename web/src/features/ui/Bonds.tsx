/**
 * The bonds tab (Android `ui/Bonds.kt`), a PORTFOLIO BUILDER: the master list holds the market search
 * and the portfolios, and the detail pane ALWAYS shows a portfolio (the last opened one of the
 * exchange, else the first; with none, the "new portfolio" screen). A bond card opened from search
 * takes the detail pane for a while, with Back to the portfolio (`?portfolio=<id>`). The web has no
 * bond favorites (product owner, 2026-11-07).
 *
 * On a phone the detail is the main screen; the master opens full screen through `?list=1` (a header
 * control on the portfolio), and picking from it returns to the detail.
 */
import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { Navigate, useLocation, useNavigate, useSearchParams } from 'react-router'
import { useLiveQuery } from 'dexie-react-hooks'
import { ArrowDown, ArrowUp, Briefcase, Columns3, Copy, Filter, Layers, Plus, Search, SearchX, Trash2 } from 'lucide-react'
import { ExchangeID } from '../../exchange/ExchangeTypes'
import type { BondPortfolioEntity } from '../../persistence/Entities'
import {
  Badge, Button, ConfirmDialog, Dialog, EmptyState, IconButton, ListRow, Page, PageHeader, Spinner, TextField,
} from '../../ui/components'
import { MasterDetail } from '../../ui/shell'
import { useObservable } from '../../ui/Observable'
import { useStrings } from '../../ui/strings'
import { BOND_SORT_FIELDS, BondsViewModel, type BondSortField } from '../Bonds'
import { PortfolioListViewModel, initialPortfolioID, lastPortfolioKey } from '../BondPortfolios'
import { useEnvironment } from '../EnvironmentContext'
import { formatMoney } from '../Formatting'
import { ExchangeMenu, useResolve } from './Common'
import {
  BONDS_EXCHANGE_KEY, BondSummaryText, type BondsTool, LIST_PARAM, OpenListButton, TextInputDialog, bondsPath, useBondExchanges,
  useContextMenu, useInitialBondsExchange, useIsWide, useRouteBondsExchange,
} from './BondCommon'
import { BondHelp } from './BondHelp'
import { SectionAbout, useSectionHead } from '../../seo/SectionAbout'

/**
 * `/bonds[/<tool>]`, the list + detail frame of the tab. Without `?exchange=` (or with one that has no
 * bonds) it adds the saved (or first-visit default) exchange, keeping the tool and the rest of the query.
 */
export function BondsHome() {
  useSectionHead('bonds')
  const exchange = useRouteBondsExchange()
  const initial = useInitialBondsExchange()
  const env = useEnvironment()
  const { t } = useStrings()
  const { pathname, search } = useLocation()
  // The first visit's market sticks; a switch persists too.
  useEffect(() => {
    if (exchange) env.preferences.putString(BONDS_EXCHANGE_KEY, ExchangeID.info(exchange).rawValue)
  }, [exchange, env])
  if (!exchange) {
    if (!initial) return <Page><EmptyState title={t('error_bonds_unavailable')} /></Page>
    const query = new URLSearchParams(search)
    query.set('exchange', ExchangeID.info(initial).rawValue)
    return <Navigate to={`${pathname}?${query.toString()}`} replace />
  }
  return <BondsMasterDetail key={exchange} exchange={exchange} />
}

/** The portfolio the detail pane shows (also under its calendar and its strategy editors). */
function useRoutePortfolio(): string | null {
  const { pathname } = useLocation()
  const [params] = useSearchParams()
  if (pathname === '/bonds/portfolio' || pathname === '/bonds/calendar' || pathname === '/bonds/analytics') return params.get('id')
  if (pathname === '/bonds/strategies') return params.get('portfolio')
  return null
}

function BondsMasterDetail({ exchange }: { exchange: ExchangeID }) {
  const env = useEnvironment()
  const { t } = useStrings()
  const navigate = useNavigate()
  const exchanges = useBondExchanges()
  const [params, setParams] = useSearchParams()
  const query = params.get('q') ?? ''
  const listOpen = params.has(LIST_PARAM)
  const searchRef = useRef<HTMLDivElement>(null)
  const { pathname } = useLocation()

  const model = useObservable(useState(() => new BondsViewModel(env.registry))[0])
  const portfolios = useObservable(useMemo(
    () => new PortfolioListViewModel(env.portfolios, exchange, env.ladders, env.bondStrategies),
    [env, exchange],
  ))

  // Live: the detail pane's edits (positions, renames) show here at once.
  useLiveQuery(() => portfolios.reload(), [portfolios])
  useEffect(() => { void model.search(query, exchange) }, [model, query, exchange])

  // The open portfolio (also under its calendar / strategies), or the one a bond card returns to.
  const routePortfolio = useRoutePortfolio()
  const currentPortfolio = routePortfolio ?? params.get('portfolio')
  useEffect(() => {
    if (routePortfolio) env.preferences.putString(lastPortfolioKey(exchange), routePortfolio)
  }, [env, exchange, routePortfolio])
  const defaultPortfolio = initialPortfolioID(
    env.preferences.getString(lastPortfolioKey(exchange)),
    portfolios.portfolios.map((p) => p.id),
  )

  // `/` focuses the search, as on the futures tab.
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

  const setQuery = (value: string) => {
    const next = new URLSearchParams(params)
    if (value) next.set('q', value)
    else next.delete('q')
    setParams(next, { replace: true })
  }
  /** Opens a detail screen, keeping the master's search; it closes the phone's full-screen list. */
  const open = (tool: BondsTool, extra: Record<string, string | null> = {}) =>
    navigate(bondsPath(exchange, tool, { ...extra, q: query }))
  const openPortfolio = (id: string) => open('portfolio', { id })
  const openBond = (symbol: string) => open('bond', { symbol, portfolio: currentPortfolio ?? defaultPortfolio })

  const [showCreateChoice, setShowCreateChoice] = useState(false)
  const [showCreateManual, setShowCreateManual] = useState(false)
  const [duplicateSource, setDuplicateSource] = useState<BondPortfolioEntity | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<BondPortfolioEntity | null>(null)
  const [menu, openMenu] = useContextMenu()

  const switchExchange = (next: ExchangeID) => {
    env.preferences.putString(BONDS_EXCHANGE_KEY, ExchangeID.info(next).rawValue)
    navigate(bondsPath(next, undefined, { [LIST_PARAM]: listOpen ? '1' : null }))
  }

  const master = (
    <Page className="bonds-home">
      <PageHeader
        // Phone, list open: back to the detail it was opened from.
        back={listOpen ? bondsPath(exchange, undefined, { q: query }) : undefined}
        title={t('tab_bonds')}
        leading={exchanges.length > 1 ? <ExchangeMenu selected={exchange} options={exchanges} onSelect={switchExchange} testId="bonds.exchange" /> : undefined}
        actions={!query
          ? <IconButton label={t('portfolios_create_title')} onClick={() => setShowCreateChoice(true)} data-testid="portfolios.create"><Plus size={22} /></IconButton>
          : undefined}
      />
      <div ref={searchRef}>
        <TextField label={t('bonds_search_prompt')} value={query} onChange={setQuery} type="search" testId="bonds.search" />
      </div>
      {query.trim() ? (
        <SearchResults model={model} query={query} onOpen={openBond} />
      ) : (
        <>
        <div className="list-card" data-testid="bonds.tools">
          <ListRow
            leading={<Filter size={20} className="b-accent" />}
            title={t('web_screener_title')}
            subtitle={t('web_screener_subtitle')}
            chevron
            selected={pathname === '/bonds/screener'}
            onClick={() => open('screener')}
            testId="bonds.screener"
          />
          <ListRow
            leading={<Columns3 size={20} className="b-accent" />}
            title={t('web_compare_title')}
            subtitle={t('web_compare_subtitle')}
            chevron
            selected={pathname === '/bonds/compare'}
            onClick={() => open('compare')}
            testId="bonds.compare"
          />
        </div>
        <PortfolioList
          model={portfolios}
          exchange={exchange}
          selectedID={routePortfolio}
          onOpen={openPortfolio}
          onMenu={(event, portfolio) => openMenu(event, [
            { label: t('portfolios_duplicate'), icon: <Copy size={16} />, onSelect: () => setDuplicateSource(portfolio) },
            { label: t('portfolio_delete'), icon: <Trash2 size={16} />, destructive: true, onSelect: () => setDeleteTarget(portfolio) },
          ])}
          onDuplicate={setDuplicateSource}
          onDelete={setDeleteTarget}
        />
        </>
      )}
      {menu}
      <CreateChoiceDialog
        open={showCreateChoice}
        onClose={() => setShowCreateChoice(false)}
        onManual={() => setShowCreateManual(true)}
        onStrategy={() => open('strategies')}
      />
      <TextInputDialog
        open={showCreateManual}
        title={t('portfolios_create_title')}
        initial=""
        placeholder={t('portfolios_name_placeholder')}
        confirm={t('ladder_setup_create')}
        onClose={() => setShowCreateManual(false)}
        onConfirm={async (name) => {
          const created = await portfolios.create(name, t('portfolio_default_name'))
          openPortfolio(created.id)
        }}
      />
      <TextInputDialog
        open={duplicateSource != null}
        title={t('portfolios_duplicate')}
        initial={duplicateSource ? t('portfolios_copy_name', duplicateSource.name) : ''}
        placeholder={t('portfolios_name_placeholder')}
        confirm={t('ladder_setup_create')}
        message={duplicateSource ? t('portfolios_duplicate_message', duplicateSource.name) : undefined}
        onClose={() => setDuplicateSource(null)}
        onConfirm={(name) => {
          if (duplicateSource) void portfolios.duplicate(duplicateSource, name, t('portfolios_copy_name', duplicateSource.name))
        }}
      />
      <ConfirmDialog
        open={deleteTarget != null}
        title={t('portfolio_delete_confirm_title')}
        message={t('portfolio_delete_confirm_message')}
        confirmLabel={t('portfolio_delete')}
        destructive
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => {
          const target = deleteTarget
          if (!target) return
          void portfolios.delete(target).then(() => {
            // The pane showed it (or a card returning to it): reopen on another one.
            if (currentPortfolio === target.id) navigate(bondsPath(exchange, undefined, { q: query }))
          })
        }}
      />
    </Page>
  )

  return (
    <MasterDetail
      master={master}
      placeholder={<BondsDefaultDetail exchange={exchange} listOpen={listOpen} loaded={portfolios.isLoaded} portfolioID={defaultPortfolio} query={query} />}
      basePath="/bonds"
      footer={<SectionAbout section="bonds" />}
    />
  )
}

/**
 * `/bonds` itself has no screen of its own: it opens the default portfolio, or the "no portfolio yet"
 * screen when there is none. Only a phone's open list (`?list=1`) stays here.
 */
function BondsDefaultDetail({ exchange, listOpen, loaded, portfolioID, query }: {
  exchange: ExchangeID
  listOpen: boolean
  loaded: boolean
  portfolioID: string | null
  query: string
}) {
  const wide = useIsWide()
  if (listOpen && !wide) return null
  if (!loaded) return <Page><Spinner /></Page>
  return <Navigate to={bondsPath(exchange, 'portfolio', { id: portfolioID, q: query })} replace />
}

/** Manual or by strategy: the two kinds of portfolio. */
function CreateChoiceDialog({ open, onClose, onManual, onStrategy }: {
  open: boolean
  onClose: () => void
  onManual: () => void
  onStrategy: () => void
}) {
  const { t } = useStrings()
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('portfolios_create_title')}
      actions={<Button variant="text" onClick={onClose}>{t('portfolio_alert_cancel')}</Button>}
    >
      <div className="list-card">
        <ListRow
          leading={<Briefcase size={20} />}
          title={t('portfolios_create_manual')}
          chevron
          onClick={() => { onClose(); onManual() }}
          testId="portfolios.createManual"
        />
        <ListRow
          leading={<Layers size={20} />}
          title={t('portfolios_create_by_strategy')}
          chevron
          onClick={() => { onClose(); onStrategy() }}
          testId="portfolios.createByStrategy"
        />
      </div>
    </Dialog>
  )
}

/** `/bonds/portfolio` without an `id`: the detail pane with no portfolio yet, offering both kinds. */
export function NewPortfolioRoute() {
  const exchange = useRouteBondsExchange()
  return exchange ? <NewPortfolioScreen key={exchange} exchange={exchange} /> : null
}

function NewPortfolioScreen({ exchange }: { exchange: ExchangeID }) {
  const env = useEnvironment()
  const { t } = useStrings()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const list = useMemo(() => new PortfolioListViewModel(env.portfolios, exchange, env.ladders, env.bondStrategies), [env, exchange])
  const [naming, setNaming] = useState(false)
  const q = params.get('q')
  return (
    <Page>
      <PageHeader
        leading={<OpenListButton exchange={exchange} label={t('bonds_segment_portfolios')} />}
        title={t('bonds_segment_portfolios')}
        actions={<BondHelp kind="portfolio" />}
      />
      <EmptyState
        icon={<Briefcase size={40} />}
        title={t('portfolios_empty_title')}
        description={t('portfolios_empty_description')}
        action={
          <div className="bonds-new-actions">
            <Button variant="filled" icon={<Briefcase size={18} />} onClick={() => setNaming(true)} data-testid="portfolios.createManual">
              {t('portfolios_create_manual')}
            </Button>
            <Button
              variant="tonal"
              icon={<Layers size={18} />}
              onClick={() => navigate(bondsPath(exchange, 'strategies', { q }))}
              data-testid="portfolios.createByStrategy"
            >
              {t('portfolios_create_by_strategy')}
            </Button>
          </div>
        }
      />
      <TextInputDialog
        open={naming}
        title={t('portfolios_create_title')}
        initial=""
        placeholder={t('portfolios_name_placeholder')}
        confirm={t('ladder_setup_create')}
        onClose={() => setNaming(false)}
        onConfirm={async (name) => {
          const created = await list.create(name, t('portfolio_default_name'))
          navigate(bondsPath(exchange, 'portfolio', { id: created.id, q }), { replace: true })
        }}
      />
    </Page>
  )
}

function PortfolioList({ model, exchange, selectedID, onOpen, onMenu, onDuplicate, onDelete }: {
  model: PortfolioListViewModel
  exchange: ExchangeID
  selectedID: string | null
  onOpen: (id: string) => void
  onMenu: (event: MouseEvent, portfolio: BondPortfolioEntity) => void
  onDuplicate: (portfolio: BondPortfolioEntity) => void
  onDelete: (portfolio: BondPortfolioEntity) => void
}) {
  const { t } = useStrings()
  const resolve = useResolve()
  const currency = ExchangeID.info(exchange).currencyCode
  if (!model.isLoaded) return null
  // The detail pane offers the creation; here a short line (and the header's +) is enough.
  if (model.rows.length === 0) return <p className="muted bonds-empty-hint">{t('portfolios_empty_title')}</p>
  return (
    <div className="list-card">
      {model.errorMessage && <p className="bpad">{resolve(model.errorMessage)}</p>}
      {model.rows.map(({ portfolio, positionCount, totalCost, strategyName }) => (
        <ListRow
          key={portfolio.id}
          testId={`portfolios.row.${portfolio.id}`}
          selected={selectedID === portfolio.id}
          leading={portfolio.isStrategyManaged ? <Layers size={20} className="b-accent" /> : <Briefcase size={20} />}
          title={portfolio.name}
          subtitle={
            <>
              {strategyName && <span className="b-accent">{strategyName} · </span>}
              {t('portfolios_positions_format', positionCount)}
            </>
          }
          trailing={totalCost.gt(0) ? formatMoney(totalCost, currency) : undefined}
          className="bonds-overlay"
          onClick={() => onOpen(portfolio.id)}
          onContextMenu={(event) => onMenu(event, portfolio)}
          actions={
            <>
              <IconButton className="bonds-wide-action" label={t('portfolios_duplicate')} onClick={() => onDuplicate(portfolio)}><Copy size={18} /></IconButton>
              <IconButton label={t('portfolio_delete')} onClick={() => onDelete(portfolio)}><Trash2 size={18} /></IconButton>
            </>
          }
        />
      ))}
    </div>
  )
}

const SORT_TITLES: Record<BondSortField, string> = {
  NAME: 'bonds_sort_name',
  COUPON: 'bonds_sort_coupon',
  MATURITY: 'bonds_sort_maturity',
}

/** Search hits: a row opens the card in the detail pane, Back returns to the portfolio. */
function SearchResults({ model, query, onOpen }: {
  model: BondsViewModel
  query: string
  onOpen: (symbol: string) => void
}) {
  const { t } = useStrings()
  const resolve = useResolve()
  const { pathname } = useLocation()
  const [params] = useSearchParams()
  const openSymbol = pathname === '/bonds/bond' ? params.get('symbol') : null
  if (model.isSearching) return <Spinner label={t('bonds_search_prompt')} />
  if (model.errorMessage) return <EmptyState icon={<SearchX size={40} />} title={resolve(model.errorMessage)} />
  if (model.searchResults.length === 0) {
    return <EmptyState icon={<Search size={40} />} title={t('android_search_no_results', query.trim())} />
  }
  const order = model.sortOrder
  const shown = model.searchResults.slice(0, 200)
  return (
    <>
      <div className="bonds-sortbar" role="toolbar" aria-label={t('bonds_sort_title')}>
        {BOND_SORT_FIELDS.map((field) => (
          <Button
            key={field}
            variant="text"
            aria-pressed={order.field === field}
            onClick={() => model.selectSortField(field)}
            icon={order.field === field ? (order.ascending ? <ArrowUp size={14} /> : <ArrowDown size={14} />) : undefined}
          >
            {t(SORT_TITLES[field])}
          </Button>
        ))}
      </div>
      <div className="list-card">
        {shown.map((summary) => (
          <ListRow
            key={summary.symbol}
            testId={`bonds.result.${summary.symbol}`}
            selected={openSymbol === summary.symbol}
            title={<BondSummaryText summary={summary} />}
            onClick={() => onOpen(summary.symbol)}
          />
        ))}
      </div>
      {model.searchResults.length > shown.length && (
        <Badge>{t('action_show_more', model.searchResults.length - shown.length)}</Badge>
      )}
    </>
  )
}
