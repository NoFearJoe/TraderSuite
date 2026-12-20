/**
 * The bond screener and the compare screen (web, product owner 2026-12-06).
 * Screener: the exchange's whole market list filtered by issuer type, coupon type, currency,
 * amortization, offer, years to redemption, quoted yield and duration, listing tier; sortable; up to
 * three rows go to the compare screen. Compare: up to three bonds side by side, figures computed from
 * each bond's schedule at the market price. Both open a bond's card with Back to themselves.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { Columns3, ExternalLink, Filter, Plus, RotateCcw, Search, X } from 'lucide-react'
import { BOND_CATEGORIES, type BondCategory, type BondSummary } from '../../exchange/Capabilities'
import { ExchangeID } from '../../exchange/ExchangeTypes'
import { Banner, Button, EmptyState, IconButton, ListRow, Page, PageHeader, Section, Spinner, TextField } from '../../ui/components'
import { useObservable } from '../../ui/Observable'
import { useStrings } from '../../ui/strings'
import {
  BondCompareViewModel, BondScreener, BondScreenerViewModel, MAX_COMPARED, SCREENER_COUPON_TYPES, SCREENER_SORTS, TRI_STATES,
  compareSymbols, type CompareColumn, type ScreenerCouponType, type ScreenerSort, type TriState, ScreenerFilters,
} from '../BondScreener'
import { shortIssuerName } from '../AnalyticsPositions'
import { useEnvironment } from '../EnvironmentContext'
import { formatDate, formatDecimal, formatMoney } from '../Formatting'
import { useResolve } from './Common'
import { BondIcon, OpenListButton, bondsPath, percent, useRouteBondsExchange } from './BondCommon'
import { BondHelp } from './BondHelp'
import { pct, years } from './analyticsFormat'
import './BondAnalytics.css'

/** Rows rendered at once: the MOEX list has ~3k bonds. */
const SHOWN = 300

const CATEGORY_KEYS: Record<BondCategory, string> = {
  GOVERNMENT: 'web_analytics_category_government',
  REGIONAL: 'web_analytics_category_regional',
  CORPORATE: 'web_analytics_category_corporate',
}
const COUPON_KEYS: Record<ScreenerCouponType, string> = {
  FIXED: 'web_analytics_coupon_fixed',
  FLOATING: 'web_analytics_coupon_floating',
  INDEXED: 'web_screener_coupon_indexed',
  UNKNOWN: 'web_screener_coupon_unknown',
}
const SORT_KEYS: Record<ScreenerSort, string> = {
  YIELD: 'web_screener_sort_yield',
  SPREAD: 'web_screener_sort_spread',
  DURATION: 'web_screener_sort_duration',
  MATURITY: 'web_screener_sort_maturity',
  COUPON: 'web_screener_sort_coupon',
  NAME: 'web_screener_sort_name',
}
const TRI_KEYS: Record<TriState, string> = {
  ANY: 'web_screener_any',
  EXCLUDE: 'web_screener_exclude',
  ONLY: 'web_screener_only',
}

const yieldText = (bond: BondSummary) =>
  bond.yieldPercent != null ? `${formatDecimal(bond.yieldPercent)} %` : '—'
const durationYears = (bond: BondSummary) => (bond.durationDays != null ? years(bond.durationDays / 365) : '—')
const spreadText = (bond: BondSummary) =>
  bond.spreadBp != null ? `${bond.spreadBp > 0 ? '+' : bond.spreadBp < 0 ? '−' : ''}${Math.abs(bond.spreadBp)}` : '—'

/** `/bonds/screener?exchange=…` */
export function ScreenerRoute() {
  const exchange = useRouteBondsExchange()
  return exchange ? <ScreenerScreen key={exchange} exchange={exchange} /> : null
}

function ScreenerScreen({ exchange }: { exchange: ExchangeID }) {
  const env = useEnvironment()
  const { t } = useStrings()
  const resolve = useResolve()
  const navigate = useNavigate()
  const model = useObservable(useState(() => new BondScreenerViewModel(env.registry, env.preferences, exchange))[0])
  const [selected, setSelected] = useState<string[]>([])
  const [filtersOpen, setFiltersOpen] = useState(() => window.matchMedia('(min-width: 720px)').matches)
  useEffect(() => { void model.load() }, [model])

  const quoted = BondScreener.hasQuotedYields(model.list)
  const currencies = useMemo(() => BondScreener.currencies(model.list), [model.list])
  const active = ScreenerFilters.activeCount(model.filters)
  const toggle = (symbol: string) =>
    setSelected((current) => current.includes(symbol) ? current.filter((s) => s !== symbol) : current.length >= MAX_COMPARED ? current : [...current, symbol])
  const openCard = (symbol: string) => navigate(bondsPath(exchange, 'bond', { symbol, from: 'screener' }))
  const compare = () => navigate(bondsPath(exchange, 'compare', { symbols: selected.join(',') }))
  const shown = model.results.slice(0, SHOWN)
  const home = ExchangeID.info(exchange).currencyCode

  return (
    <Page className="analytics">
      <PageHeader
        leading={<OpenListButton exchange={exchange} label={t('bonds_segment_portfolios')} />}
        title={t('web_screener_title')}
        actions={<BondHelp kind="screener" />}
      />
      {model.errorMessage && <Banner>{resolve(model.errorMessage)}</Banner>}
      <Section
        title={t('web_screener_filters')}
        testId="screener.filters"
        actions={
          <div className="screener__actions">
            {active > 0 && (
              <Button variant="text" icon={<RotateCcw size={16} />} onClick={() => model.reset()} data-testid="screener.reset">
                {t('web_screener_reset')}
              </Button>
            )}
            <Button variant="tonal" icon={<Filter size={16} />} onClick={() => setFiltersOpen(!filtersOpen)} data-testid="screener.toggleFilters">
              {active > 0 ? t('web_screener_filters_count', active) : t('web_screener_filters')}
            </Button>
          </div>
        }
      >
        {filtersOpen && <Filters model={model} quoted={quoted} currencies={currencies} />}
      </Section>
      {!model.isLoaded || model.isLoading ? (
        <div className="muted">{t('web_screener_loading')}<Spinner /></div>
      ) : (
        <Section
          title={t('web_screener_found', model.results.length)}
          testId="screener.results"
          footer={model.results.length > SHOWN ? t('web_screener_shown', SHOWN) : quoted ? t('web_screener_footer') : t('web_screener_footer_no_yields')}
          actions={
            <div className="screener__actions">
              <select
                className="screener__select"
                aria-label={t('web_screener_sort')}
                value={model.filters.sort}
                onChange={(e) => model.sortBy(e.target.value as ScreenerSort)}
                data-testid="screener.sort"
              >
                {SCREENER_SORTS.filter((s) => quoted || (s !== 'YIELD' && s !== 'SPREAD' && s !== 'DURATION')).map((s) => (
                  <option key={s} value={s}>{t(SORT_KEYS[s])}</option>
                ))}
              </select>
              <Button variant="filled" icon={<Columns3 size={16} />} disabled={selected.length < 2} onClick={compare} data-testid="screener.compare">
                {t('web_screener_compare', selected.length)}
              </Button>
            </div>
          }
        >
          {shown.length === 0 ? (
            <EmptyState icon={<Search size={36} />} title={t('web_screener_nothing')} />
          ) : (
            <>
              <div className="bwide table-wrap">
                <table className="table screener__results" data-testid="screener.table">
                  <thead>
                    <tr>
                      <th className="check" aria-label={t('web_screener_select')} />
                      <th>{t('web_bonds_column_bond')}</th>
                      {quoted && <SortTh model={model} sort="YIELD" label={t('web_screener_sort_yield')} />}
                      {quoted && <SortTh model={model} sort="DURATION" label={t('web_screener_column_duration')} />}
                      {quoted && <SortTh model={model} sort="SPREAD" label={t('web_screener_column_spread')} />}
                      <SortTh model={model} sort="COUPON" label={t('bond_coupon')} />
                      <SortTh model={model} sort="MATURITY" label={t('web_screener_column_redemption')} />
                      <th className="num">{t('web_screener_column_price')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((bond) => (
                      <tr key={bond.symbol}>
                        <td className="check">
                          <input
                            type="checkbox"
                            checked={selected.includes(bond.symbol)}
                            disabled={!selected.includes(bond.symbol) && selected.length >= MAX_COMPARED}
                            onChange={() => toggle(bond.symbol)}
                            aria-label={t('web_screener_select_bond', bond.displayName)}
                          />
                        </td>
                        <td className="clickable" style={{ cursor: 'pointer' }} onClick={() => openCard(bond.symbol)}>
                          <span className="cell-bond">
                            <BondIcon category={bond.category} displayName={bond.displayName} symbol={bond.symbol} size={28} />
                            <span>
                              <span className="cell-bond__name">{bond.displayName}</span>
                              <span className="screener__row-sub"><BondTraits bond={bond} home={home} /></span>
                            </span>
                          </span>
                        </td>
                        {quoted && <td className="num">{yieldText(bond)}{bond.yieldToOffer ? '*' : ''}</td>}
                        {quoted && <td className="num">{durationYears(bond)}</td>}
                        {quoted && <td className="num">{spreadText(bond)}</td>}
                        <td className="num">{bond.couponPercent ? percent(bond.couponPercent) : '—'}</td>
                        <td className="num"><RedemptionDate bond={bond} /></td>
                        <td className="num">{bond.lastPricePercent ? `${formatDecimal(bond.lastPricePercent)} %` : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="bnarrow screener__cards">
                {shown.map((bond) => (
                  <div key={bond.symbol} className="screener__card">
                    <input
                      type="checkbox"
                      checked={selected.includes(bond.symbol)}
                      disabled={!selected.includes(bond.symbol) && selected.length >= MAX_COMPARED}
                      onChange={() => toggle(bond.symbol)}
                      aria-label={t('web_screener_select_bond', bond.displayName)}
                    />
                    <div className="screener__card-main" onClick={() => openCard(bond.symbol)}>
                      <div className="cell-bond__name">{bond.displayName}</div>
                      <div className="screener__row-sub"><BondTraits bond={bond} home={home} /> · <RedemptionDate bond={bond} /></div>
                    </div>
                    <div className="screener__card-figures">
                      {quoted && <div>{yieldText(bond)}{bond.yieldToOffer ? '*' : ''}</div>}
                      <div className="screener__row-sub">{quoted ? t('web_analytics_years', durationYears(bond)) : bond.couponPercent ? percent(bond.couponPercent) : ''}</div>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </Section>
      )}
    </Page>
  )
}

function SortTh({ model, sort, label }: { model: BondScreenerViewModel; sort: ScreenerSort; label: string }) {
  const on = model.filters.sort === sort
  return (
    <th className="num" aria-sort={on ? (model.filters.ascending ? 'ascending' : 'descending') : undefined}>
      <button type="button" onClick={() => model.sortBy(sort)}>
        {label}{on ? (model.filters.ascending ? ' ↑' : ' ↓') : ''}
      </button>
    </th>
  )
}

/** "ОФЗ · флоатер · амортизация · оферта" from what the exchange says. */
function BondTraits({ bond, home }: { bond: BondSummary; home: string }) {
  const { t } = useStrings()
  const parts = [
    bond.category ? t(CATEGORY_KEYS[bond.category]) : null,
    bond.currencyCode !== home ? bond.currencyCode : null,
    bond.couponType === 'FLOATING' ? t('web_analytics_coupon_floating') : bond.couponType === 'INDEXED' ? t('web_screener_coupon_indexed') : null,
    bond.isAmortizing ? t('web_screener_amortizing') : null,
    bond.offerDate ? t('web_screener_offer') : null,
    bond.listingLevel ? t('web_screener_level', bond.listingLevel) : null,
  ].filter(Boolean)
  return <>{parts.join(' · ')}</>
}

/** The offer date when the bond has a future one (marked), else maturity. */
function RedemptionDate({ bond }: { bond: BondSummary }) {
  const { t } = useStrings()
  const [now] = useState(() => Date.now())
  if (bond.offerDate && bond.offerDate.epochMilliseconds > now) return <>{formatDate(bond.offerDate)} <span className="muted">({t('web_screener_offer')})</span></>
  return <>{bond.maturityDate ? formatDate(bond.maturityDate) : '—'}</>
}

function Filters({ model, quoted, currencies }: { model: BondScreenerViewModel; quoted: boolean; currencies: string[] }) {
  const { t } = useStrings()
  const f = model.filters
  const toggleIn = <T extends string>(list: readonly T[], value: T, all: readonly T[]): T[] => {
    const next = list.includes(value) ? list.filter((v) => v !== value) : [...list, value]
    // Nothing checked means nothing to show: treat it as "all".
    return next.length === 0 ? [...all] : all.filter((v) => next.includes(v))
  }
  return (
    <div className="screener__filters">
      <Group label={t('web_screener_query')}>
        <TextField label={t('bonds_search_prompt')} value={f.query} onChange={(query) => model.update({ query })} type="search" testId="screener.query" />
      </Group>
      <Group label={t('web_analytics_by_category')}>
        <div className="screener__checks">
          {BOND_CATEGORIES.map((c) => (
            <Check key={c} on={f.categories.includes(c)} onClick={() => model.update({ categories: toggleIn(f.categories, c, BOND_CATEGORIES) })} testId={`screener.category.${c}`}>
              {t(CATEGORY_KEYS[c])}
            </Check>
          ))}
        </div>
      </Group>
      <Group label={t('web_analytics_by_coupon')}>
        <div className="screener__checks">
          {SCREENER_COUPON_TYPES.map((c) => (
            <Check key={c} on={f.couponTypes.includes(c)} onClick={() => model.update({ couponTypes: toggleIn(f.couponTypes, c, SCREENER_COUPON_TYPES) })}>
              {t(COUPON_KEYS[c])}
            </Check>
          ))}
        </div>
      </Group>
      {currencies.length > 1 && (
        <Group label={t('web_analytics_by_currency')}>
          <select className="screener__select" value={f.currency} onChange={(e) => model.update({ currency: e.target.value })} aria-label={t('web_analytics_by_currency')}>
            <option value="">{t('web_screener_any')}</option>
            {currencies.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </Group>
      )}
      <Group label={t('web_screener_amortizing_filter')}>
        <TriSelect value={f.amortizing} onChange={(amortizing) => model.update({ amortizing })} />
      </Group>
      <Group label={t('web_screener_offer_filter')}>
        <TriSelect value={f.offer} onChange={(offer) => model.update({ offer })} />
      </Group>
      <Group label={t('web_screener_years')}>
        <Range from={f.minYears} to={f.maxYears} onFrom={(minYears) => model.update({ minYears })} onTo={(maxYears) => model.update({ maxYears })} testId="screener.years" />
      </Group>
      {quoted && (
        <Group label={t('web_screener_yield_range')}>
          <Range from={f.minYield} to={f.maxYield} onFrom={(minYield) => model.update({ minYield })} onTo={(maxYield) => model.update({ maxYield })} testId="screener.yield" />
        </Group>
      )}
      {quoted && (
        <Group label={t('web_screener_max_duration')}>
          <div className="screener__range">
            <input inputMode="decimal" value={f.maxDuration} placeholder={t('web_screener_to')} onChange={(e) => model.update({ maxDuration: e.target.value })} aria-label={t('web_screener_max_duration')} />
          </div>
        </Group>
      )}
      {model.list.some((b) => b.listingLevel != null) && (
        <Group label={t('web_screener_listing')}>
          <select className="screener__select" value={f.maxListingLevel} onChange={(e) => model.update({ maxListingLevel: Number(e.target.value) })} aria-label={t('web_screener_listing')}>
            <option value={0}>{t('web_screener_any')}</option>
            <option value={1}>{t('web_screener_listing_1')}</option>
            <option value={2}>{t('web_screener_listing_2')}</option>
          </select>
        </Group>
      )}
    </div>
  )
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="screener__group">
      <span className="screener__label">{label}</span>
      {children}
    </div>
  )
}

function Check({ on, onClick, children, testId }: { on: boolean; onClick: () => void; children: ReactNode; testId?: string }) {
  return (
    <button type="button" className={`screener__check${on ? ' screener__check--on' : ''}`} aria-pressed={on} onClick={onClick} data-testid={testId}>
      {children}
    </button>
  )
}

function TriSelect({ value, onChange }: { value: TriState; onChange: (value: TriState) => void }) {
  const { t } = useStrings()
  return (
    <div className="screener__checks" role="radiogroup">
      {TRI_STATES.map((state) => (
        <Check key={state} on={value === state} onClick={() => onChange(state)}>{t(TRI_KEYS[state])}</Check>
      ))}
    </div>
  )
}

function Range({ from, to, onFrom, onTo, testId }: { from: string; to: string; onFrom: (v: string) => void; onTo: (v: string) => void; testId?: string }) {
  const { t } = useStrings()
  return (
    <div className="screener__range">
      <input inputMode="decimal" value={from} placeholder={t('web_screener_from')} onChange={(e) => onFrom(e.target.value)} aria-label={t('web_screener_from')} data-testid={testId ? `${testId}.from` : undefined} />
      <input inputMode="decimal" value={to} placeholder={t('web_screener_to')} onChange={(e) => onTo(e.target.value)} aria-label={t('web_screener_to')} data-testid={testId ? `${testId}.to` : undefined} />
    </div>
  )
}

/** `/bonds/compare?exchange=…&symbols=A,B,C` */
export function CompareRoute() {
  const exchange = useRouteBondsExchange()
  const [params] = useSearchParams()
  const symbols = compareSymbols(params.get('symbols'))
  return exchange ? <CompareScreen key={`${exchange}:${symbols.join(',')}`} exchange={exchange} symbols={symbols} /> : null
}

function CompareScreen({ exchange, symbols }: { exchange: ExchangeID; symbols: string[] }) {
  const env = useEnvironment()
  const { t } = useStrings()
  const resolve = useResolve()
  const navigate = useNavigate()
  const model = useObservable(useState(() => new BondCompareViewModel(env.registry, exchange))[0])
  const [query, setQuery] = useState('')
  useEffect(() => { void model.load(symbols) }, [model, symbols])
  const go = (next: string[]) => navigate(bondsPath(exchange, 'compare', { symbols: next.join(',') }), { replace: true })
  const currency = ExchangeID.info(exchange).currencyCode
  const columns = model.columns
  const found = symbols.length < MAX_COMPARED ? model.search(query, symbols) : []

  return (
    <Page className="analytics">
      <PageHeader
        back={bondsPath(exchange, 'screener')}
        backAlways
        title={t('web_compare_title')}
        actions={<BondHelp kind="compare" />}
      />
      {model.errorMessage && <Banner>{resolve(model.errorMessage)}</Banner>}
      {model.unknown.length > 0 && <Banner tone="info">{t('web_compare_unknown', model.unknown.join(', '))}</Banner>}
      {symbols.length < MAX_COMPARED && (
        <Section title={t('web_compare_add')}>
          <div className="bpad">
            <TextField label={t('bonds_search_prompt')} value={query} onChange={setQuery} type="search" testId="compare.search" />
            {found.slice(0, 8).map((bond) => (
              <ListRow
                key={bond.symbol}
                leading={<Plus size={18} />}
                title={bond.displayName}
                subtitle={bond.symbol}
                onClick={() => { setQuery(''); go([...symbols, bond.symbol]) }}
              />
            ))}
          </div>
        </Section>
      )}
      {model.isLoading ? (
        <div className="muted">{t('portfolio_loading')}<Spinner /></div>
      ) : columns.length === 0 ? (
        <EmptyState icon={<Columns3 size={40} />} title={t('web_compare_empty_title')} description={t('web_compare_empty_description')} />
      ) : (
        <Section testId="compare.table" footer={t('web_compare_footer')}>
          <div className="table-wrap">
            <table className="table compare__table">
              <thead>
                <tr>
                  <th />
                  {columns.map((c) => (
                    <th key={c.summary.symbol}>
                      <div className="compare__head">
                        <span className="cell-bond">
                          <BondIcon category={c.summary.category} displayName={c.summary.displayName} symbol={c.summary.symbol} size={28} />
                          <span className="cell-bond__name">{c.summary.displayName}</span>
                        </span>
                        <span>
                          <IconButton label={t('web_compare_open')} onClick={() => navigate(bondsPath(exchange, 'bond', { symbol: c.summary.symbol, from: 'compare', symbols: symbols.join(',') }))}>
                            <ExternalLink size={16} />
                          </IconButton>
                          <IconButton label={t('web_compare_remove')} onClick={() => go(symbols.filter((s) => s !== c.summary.symbol))}>
                            <X size={16} />
                          </IconButton>
                        </span>
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <CompareRows columns={columns} currency={currency} />
              </tbody>
            </table>
          </div>
        </Section>
      )}
    </Page>
  )
}

/** The figure rows; the best yield (and the smallest rate risk) are marked. */
function CompareRows({ columns, currency }: { columns: readonly CompareColumn[]; currency: string }) {
  const { t } = useStrings()
  const best = (value: (c: CompareColumn) => number | null | undefined, highest: boolean) => {
    const values = columns.map(value).filter((v): v is number => v != null && Number.isFinite(v))
    if (values.length < 2) return null
    return highest ? Math.max(...values) : Math.min(...values)
  }
  const row = (label: string, cell: (c: CompareColumn) => ReactNode, mark?: { value: (c: CompareColumn) => number | null | undefined; highest: boolean }) => {
    const top = mark ? best(mark.value, mark.highest) : null
    // A row nobody has (spread and listing tier off MOEX) is left out.
    if (columns.every((c) => cell(c) === '—')) return null
    return (
      <tr key={label}>
        <th scope="row">{label}</th>
        {columns.map((c) => {
          const v = mark?.value(c)
          return <td key={c.summary.symbol} className={top != null && v === top ? 'compare__best' : undefined}>{cell(c)}</td>
        })}
      </tr>
    )
  }
  const [now] = useState(() => Date.now())
  const offer = (c: CompareColumn) => (c.summary.offerDate && c.summary.offerDate.epochMilliseconds > now ? c.summary.offerDate : null)
  return (
    <>
      {row(t('web_compare_issuer'), (c) => (c.issuer ? shortIssuerName(c.issuer.name) : '—'))}
      {row(t('web_analytics_by_category'), (c) => (c.summary.category ? t(CATEGORY_KEYS[c.summary.category]) : '—'))}
      {row(t('web_analytics_by_currency'), (c) => c.summary.currencyCode)}
      {row(t('web_compare_price'), (c) => (c.summary.lastPricePercent ? `${formatDecimal(c.summary.lastPricePercent)} %` : '—'))}
      {row(t('web_compare_market_yield'), (c) => (c.summary.yieldPercent != null ? `${formatDecimal(c.summary.yieldPercent)} %${c.summary.yieldToOffer ? '*' : ''}` : '—'),
        { value: (c) => c.summary.yieldPercent?.toNumber(), highest: true })}
      {row(t('web_compare_model_yield'), (c) => (c.metrics?.yield != null ? `≈ ${pct(c.metrics.yield)}` : '—'), { value: (c) => c.metrics?.yield, highest: true })}
      {row(t('web_compare_net_yield'), (c) => (c.netYield != null ? `≈ ${pct(c.netYield)}` : '—'), { value: (c) => c.netYield, highest: true })}
      {row(t('web_analytics_current_yield'), (c) => (c.metrics?.currentYield != null ? `≈ ${pct(c.metrics.currentYield)}` : '—'))}
      {row(t('bond_coupon'), (c) => (c.summary.couponPercent ? percent(c.summary.couponPercent) : '—'))}
      {row(t('web_compare_coupon_type'), (c) => {
        const type = c.summary.couponType
        return type ? t(COUPON_KEYS[type]) : t('web_screener_coupon_unknown')
      })}
      {row(t('web_compare_coupons_per_year'), (c) => (c.couponsPerYear != null ? String(c.couponsPerYear) : '—'))}
      {row(t('web_compare_next_coupon'), (c) => (c.nextCoupon ? formatDate(c.nextCoupon) : '—'))}
      {row(t('bond_maturity'), (c) => (c.summary.maturityDate ? formatDate(c.summary.maturityDate) : '—'))}
      {row(t('web_compare_offer'), (c) => { const o = offer(c); return o ? formatDate(o) : '—' })}
      {row(t('web_screener_amortizing'), (c) => (c.metrics ? (c.metrics.isAmortizing ? t('web_compare_yes') : t('web_compare_no')) : '—'))}
      {row(t('web_analytics_duration'), (c) => (c.metrics?.macaulayYears != null ? t('web_analytics_years', years(c.metrics.macaulayYears)) : '—'))}
      {row(t('web_compare_shock'), (c) => (c.shockUp != null ? `${c.shockUp > 0 ? '+' : c.shockUp < 0 ? '−' : ''}${pct(Math.abs(c.shockUp))}` : '—'),
        { value: (c) => (c.shockUp != null ? Math.abs(c.shockUp) : null), highest: false })}
      {row(t('web_screener_column_spread'), (c) => (c.summary.spreadBp != null ? `${c.summary.spreadBp > 0 ? '+' : ''}${c.summary.spreadBp}` : '—'))}
      {row(t('web_screener_listing'), (c) => (c.summary.listingLevel ? String(c.summary.listingLevel) : '—'))}
      {row(t('web_compare_face'), (c) => formatMoney(c.summary.faceValue, c.summary.currencyCode === 'RUB' ? currency : c.summary.currencyCode))}
      {row(t('web_compare_accrued'), (c) => (c.summary.accruedInterest ? formatMoney(c.summary.accruedInterest, c.summary.currencyCode) : '—'))}
    </>
  )
}

