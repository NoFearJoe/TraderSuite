/**
 * One portfolio (Android `ui/BondPortfolio.kt`): summary, the payment calendar and the positions. A
 * MANUAL portfolio edits its positions directly; a STRATEGY-CREATED one pins its strategy on top and
 * changes ONLY through it, so the positions render read-only. Both kinds rename and duplicate. On a
 * wide screen the holdings are a sortable table; the calendar shows several month grids side by side.
 */
import { useEffect, useState } from 'react'
import { Navigate, useNavigate, useSearchParams } from 'react-router'
import { CalendarDays, ChartPie, CircleMinus, EllipsisVertical, Layers, PieChart, Plus, RefreshCw, Search, Trash2 } from 'lucide-react'
import { Temporal } from 'temporal-polyfill'
import type { LadderPayment } from '../../core/bonds/BondLadder'
import type { Decimal } from '../../core/decimal'
import type { BondPrice, BondSummary } from '../../exchange/Capabilities'
import { ExchangeID } from '../../exchange/ExchangeTypes'
import type { BondPositionEntity } from '../../persistence/Entities'
import {
  Banner, Button, ConfirmDialog, Dialog, EmptyState, IconButton, ListRow, Page, PageHeader, ResultRow, Section, Segmented,
  Spinner, TextField,
} from '../../ui/components'
import { useObservable } from '../../ui/Observable'
import { useStrings } from '../../ui/strings'
import { BondPortfolioViewModel, MonthGrid, type PortfolioMonth } from '../BondPortfolios'
import { bondCategory } from '../Bonds'
import { useEnvironment } from '../EnvironmentContext'
import { PurchasePreview } from './PurchasePreview'
import type { AnalyticsPosition } from '../../core/bonds/PortfolioAnalytics'
import { formatDate, formatDecimal, formatMonthYear, parseDecimal } from '../Formatting'
import { useCompactMoney, useResolve } from './Common'
import {
  BondIcon, BondSummaryText, InlineNumberInput, OpenListButton, SortHeader, TextInputDialog, bondsPath, compareNullable, percent,
  useContextMenu, useMoney, useRouteBondsExchange, type TableSort,
} from './BondCommon'
import { BondHelp } from './BondHelp'
import { NewPortfolioRoute } from './Bonds'

const DISPLAY_MODE_KEY = 'bonds.portfolio.displayMode'
type DisplayMode = 'calendar' | 'list'
const MOSCOW = 'Europe/Moscow'

function usePortfolioModel(id: string): BondPortfolioViewModel {
  const env = useEnvironment()
  const [model] = useState(() => new BondPortfolioViewModel(id, env.portfolios, env.bonds, env.ladders, env.bondStrategies, env.registry))
  return useObservable(model)
}

/** `/bonds/portfolio?exchange=…&id=<id>`; without an `id`, the "no portfolio yet" screen. */
export function PortfolioToolRoute() {
  const [params] = useSearchParams()
  const id = params.get('id') ?? ''
  const exchange = useRouteBondsExchange()
  if (!id) return <NewPortfolioRoute />
  return exchange ? <PortfolioScreen key={id} id={id} exchange={exchange} /> : null
}

function PortfolioScreen({ id, exchange }: { id: string; exchange: ExchangeID }) {
  const { t } = useStrings()
  const resolve = useResolve()
  const navigate = useNavigate()
  const model = usePortfolioModel(id)
  const [showAdd, setShowAdd] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [duplicating, setDuplicating] = useState(false)
  const [duplicatedName, setDuplicatedName] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [menu, openMenu] = useContextMenu()
  const name = model.portfolio?.name ?? ''

  useEffect(() => { void model.reload() }, [model])
  // Here and not in the add dialog: a bond added there has no schedule yet.
  const heldKey = model.positions.map((p) => p.symbol).join(',')
  useEffect(() => { if (heldKey) void model.loadMissingSchedules() }, [model, heldKey])

  const refresh = async () => {
    setRefreshing(true)
    await model.reload()
    await model.loadMissingSchedules()
    setRefreshing(false)
  }

  // Deleted elsewhere or a stale link: the tab's default portfolio instead (the pane is never empty).
  if (model.isMissing) return <Navigate to={bondsPath(exchange)} replace />
  if (!model.portfolio) return <Page><Spinner /></Page>

  const managed = model.isManaged
  return (
    <Page>
      <PageHeader
        leading={<OpenListButton exchange={exchange} label={t('bonds_segment_portfolios')} />}
        title={name}
        subtitle={managed ? model.ladder?.name ?? model.strategies[0]?.name : undefined}
        actions={
          <>
            {!managed && (
              <IconButton label={t('portfolio_add_title')} onClick={() => setShowAdd(true)} data-testid="portfolio.add"><Plus size={22} /></IconButton>
            )}
            <IconButton label={t('action_retry')} onClick={() => void refresh()} disabled={refreshing}>
              <RefreshCw size={20} className={refreshing ? 'spin' : undefined} />
            </IconButton>
            <IconButton
              label={t('action_edit')}
              onClick={(event) => openMenu(event, [
                { label: t('portfolios_rename'), onSelect: () => setRenaming(true) },
                { label: t('portfolios_duplicate'), onSelect: () => setDuplicating(true) },
                { label: t('portfolio_delete'), destructive: true, onSelect: () => setConfirmDelete(true) },
              ])}
              aria-haspopup="menu"
            >
              <EllipsisVertical size={20} />
            </IconButton>
            <BondHelp kind={managed ? 'strategy' : 'portfolio'} />
          </>
        }
      />
      {model.errorMessage && <Banner>{resolve(model.errorMessage)}</Banner>}
      {model.positions.length === 0 && !managed ? (
        <EmptyState
          icon={<PieChart size={40} />}
          title={t('portfolio_empty_title')}
          description={t('portfolio_empty_description')}
          action={<Button variant="filled" icon={<Plus size={18} />} onClick={() => setShowAdd(true)}>{t('portfolio_add_title')}</Button>}
        />
      ) : (
        <>
          {managed && <StrategiesSection model={model} exchange={exchange} id={id} />}
          {model.positions.length === 0 ? (
            managed && <p className="muted">{t('portfolio_managed_empty_hint')}</p>
          ) : (
            <>
              <SummarySection model={model} exchange={exchange} />
              <div className="portfolio-tools">
                <Button
                  variant="tonal"
                  icon={<CalendarDays size={18} />}
                  onClick={() => navigate(bondsPath(exchange, 'calendar', { id }))}
                  data-testid="portfolio.calendar"
                >
                  {t('portfolio_payment_calendar')}
                </Button>
                <Button
                  variant="tonal"
                  icon={<ChartPie size={18} />}
                  onClick={() => navigate(bondsPath(exchange, 'analytics', { id }))}
                  data-testid="portfolio.analytics"
                >
                  {t('web_analytics_title')}
                </Button>
              </div>
              <HoldingsSection model={model} exchange={exchange} id={id} />
            </>
          )}
        </>
      )}
      {menu}
      {showAdd && <AddBondDialog model={model} onClose={() => setShowAdd(false)} />}
      <TextInputDialog
        open={renaming}
        title={t('portfolios_rename')}
        initial={name}
        placeholder={t('portfolios_name_placeholder')}
        confirm={t('action_done')}
        onClose={() => setRenaming(false)}
        onConfirm={(text) => void model.rename(text)}
      />
      <TextInputDialog
        open={duplicating}
        title={t('portfolios_duplicate')}
        initial={t('portfolios_copy_name', name)}
        placeholder={t('portfolios_name_placeholder')}
        confirm={t('ladder_setup_create')}
        onClose={() => setDuplicating(false)}
        onConfirm={async (text) => {
          const copy = await model.duplicate(text, t('portfolios_copy_name', name))
          if (copy) setDuplicatedName(copy.name)
        }}
      />
      <Dialog
        open={duplicatedName != null}
        onClose={() => setDuplicatedName(null)}
        title={t('portfolios_duplicated_title')}
        actions={<Button variant="filled" onClick={() => setDuplicatedName(null)}>{t('action_done')}</Button>}
      >
        {duplicatedName && t('portfolios_duplicated_message', duplicatedName)}
      </Dialog>
      <ConfirmDialog
        open={confirmDelete}
        title={t('portfolio_delete_confirm_title')}
        message={t('portfolio_delete_confirm_message')}
        confirmLabel={t('portfolio_delete')}
        destructive
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => void model.deletePortfolio().then((deleted) => { if (deleted) navigate(bondsPath(exchange)) })}
      />
    </Page>
  )
}

/** The portfolio's strategies, pinned on top: the ONLY way a managed portfolio changes. */
function StrategiesSection({ model, exchange, id }: { model: BondPortfolioViewModel; exchange: ExchangeID; id: string }) {
  const { t } = useStrings()
  const navigate = useNavigate()
  return (
    <Section title={t('portfolio_section_strategy')}>
      {model.ladder && (
        <ListRow
          testId="portfolio.strategyCell.ladder"
          leading={<Layers size={22} className="b-accent" />}
          title={model.ladder.name}
          subtitle={t('ladder_row_rungs_format', model.ladder.rungCount)}
          chevron
          onClick={() => navigate(bondsPath(exchange, 'strategies', { portfolio: id, kind: 'ladder' }))}
        />
      )}
      {model.strategies.map((strategy) => (
        <ListRow
          key={strategy.id}
          testId={`portfolio.strategyCell.${strategy.kindRaw}`}
          leading={<Layers size={22} className="b-accent" />}
          title={strategy.name}
          chevron
          onClick={() => navigate(bondsPath(exchange, 'strategies', { portfolio: id, kind: strategy.kindRaw }))}
        />
      ))}
    </Section>
  )
}

function SummarySection({ model, exchange }: { model: BondPortfolioViewModel; exchange: ExchangeID }) {
  const { t } = useStrings()
  const money = useMoney(ExchangeID.info(exchange).currencyCode)
  const next = model.nextPayment()
  const annual = model.approximateAnnualYieldPercent()
  const cost = model.totalCost()
  return (
    <Section title={t('portfolio_section_summary')} testId="portfolio.summary">
      <div className="bpad">
        {next && (
          <ResultRow label={t('portfolio_next_payment')} value={`${formatDate(next.date)} · ${next.isEstimated ? '≈ ' : ''}${money(next.amount)}`} />
        )}
        <ResultRow label={t('portfolio_total_income')} value={(model.totalIncomeIsEstimated() ? '≈ ' : '') + money(model.totalIncome())} />
        {/* Rough by construction: always shown with "≈". */}
        {annual && <ResultRow label={t('portfolio_annual_yield')} value={`≈ ${formatDecimal(annual)} %`} />}
        {cost.gt(0) && <ResultRow label={t('portfolio_total_cost')} value={money(cost)} />}
      </div>
    </Section>
  )
}

type HoldingColumn = 'name' | 'maturity' | 'coupon' | 'quantity' | 'price' | 'cost'

function HoldingsSection({ model, exchange, id }: { model: BondPortfolioViewModel; exchange: ExchangeID; id: string }) {
  const { t } = useStrings()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const currency = ExchangeID.info(exchange).currencyCode
  const money = useMoney(currency)
  const managed = model.isManaged
  const pieces = t('portfolio_pieces_suffix')
  const [sort, setSort] = useState<TableSort<HoldingColumn> | null>(null)
  const openCard = (symbol: string) => {
    // The card takes the pane; its Back returns here.
    if (model.cachedBonds.has(symbol)) navigate(bondsPath(exchange, 'bond', { symbol, portfolio: id, q: params.get('q') }))
  }

  const sorted = (() => {
    if (!sort) return model.positions
    const collator = new Intl.Collator()
    const dec = (a: Decimal, b: Decimal) => a.cmp(b)
    const bond = (p: BondPositionEntity) => model.cachedBonds.get(p.symbol)
    const by: Record<HoldingColumn, (a: BondPositionEntity, b: BondPositionEntity) => number> = {
      name: (a, b) => (sort.ascending ? 1 : -1) * collator.compare(a.displayName, b.displayName),
      maturity: (a, b) => compareNullable(bond(a)?.maturityDate, bond(b)?.maturityDate, sort.ascending, Temporal.Instant.compare),
      coupon: (a, b) => compareNullable(bond(a)?.couponPercent, bond(b)?.couponPercent, sort.ascending, dec),
      quantity: (a, b) => (sort.ascending ? 1 : -1) * (a.quantity - b.quantity),
      price: (a, b) => compareNullable(a.purchasePricePerBond, b.purchasePricePerBond, sort.ascending, dec),
      cost: (a, b) => compareNullable(model.positionCost(a), model.positionCost(b), sort.ascending, dec),
    }
    return [...model.positions].sort(by[sort.key])
  })()

  return (
    <Section title={t('portfolio_section_holdings')} footer={managed ? t('portfolio_managed_holdings_footer') : undefined} testId="portfolio.holdingsSection">
      <div className="bwide table-wrap">
        <table className="table" data-testid="portfolio.holdings">
          <thead>
            <tr>
              <SortHeader label={t('web_bonds_column_bond')} column="name" sort={sort} onSort={setSort} />
              <SortHeader label={t('bond_maturity')} column="maturity" sort={sort} onSort={setSort} numeric />
              <SortHeader label={t('bond_coupon')} column="coupon" sort={sort} onSort={setSort} numeric />
              <SortHeader label={t('bond_reinvest_quantity')} column="quantity" sort={sort} onSort={setSort} numeric />
              <SortHeader label={`${t('portfolio_price_placeholder')}, ${currency}`} column="price" sort={sort} onSort={setSort} numeric />
              <SortHeader label={t('web_bonds_column_cost')} column="cost" sort={sort} onSort={setSort} numeric />
              {!managed && <th />}
            </tr>
          </thead>
          <tbody>
            {sorted.map((position) => {
              const bond = model.cachedBonds.get(position.symbol)
              const cost = model.positionCost(position)
              return (
                <tr key={position.id}>
                  <td className="clickable" onClick={() => openCard(position.symbol)} style={{ cursor: bond ? 'pointer' : undefined }}>
                    <span className="cell-bond">
                      <BondIcon category={bond ? bondCategory(bond.categoryRaw) : null} displayName={position.displayName} symbol={position.symbol} size={28} />
                      <span className="cell-bond__name">{position.displayName}</span>
                    </span>
                  </td>
                  <td className="num">{bond?.maturityDate ? formatDate(bond.maturityDate) : '—'}</td>
                  <td className="num">{bond?.couponPercent ? percent(bond.couponPercent) : '—'}</td>
                  {managed ? (
                    <>
                      <td className="num">{position.quantity}</td>
                      <td className="num">{position.purchasePricePerBond.gt(0) ? formatDecimal(position.purchasePricePerBond) : '—'}</td>
                    </>
                  ) : (
                    <>
                      <td className="num">
                        <InlineNumberInput label={pieces} integer width={80} value={model.quantityTexts.get(position.symbol) ?? ''} onChange={(text) => void model.setQuantityText(text, position.symbol)} />
                      </td>
                      <td className="num">
                        <InlineNumberInput label={t('portfolio_price_placeholder')} width={110} value={model.priceTexts.get(position.symbol) ?? ''} onChange={(text) => void model.setPriceText(text, position.symbol)} />
                      </td>
                    </>
                  )}
                  <td className="num">{cost.gt(0) ? money(cost) : '—'}</td>
                  {!managed && (
                    <td className="actions">
                      <IconButton label={t('portfolio_remove_position')} onClick={() => void model.removePosition(position)}><Trash2 size={18} /></IconButton>
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <div className="bnarrow">
        {model.positions.map((position) => {
          const bond = model.cachedBonds.get(position.symbol)
          const cost = model.positionCost(position)
          return (
            <div key={position.id} className="holding">
              <div className="holding__id" onClick={() => openCard(position.symbol)}>
                <BondIcon category={bond ? bondCategory(bond.categoryRaw) : null} displayName={position.displayName} symbol={position.symbol} size={32} />
                <div style={{ minWidth: 0 }}>
                  <div className="holding__name">{position.displayName}</div>
                  {cost.gt(0) && <div className="muted bsmall">{money(cost)}</div>}
                </div>
              </div>
              {managed ? (
                <div style={{ textAlign: 'right' }}>
                  <div>{position.quantity} {pieces}</div>
                  {position.purchasePricePerBond.gt(0) && <div className="muted bsmall">{formatDecimal(position.purchasePricePerBond)} {currency}</div>}
                </div>
              ) : (
                <>
                  <div className="holding__inputs">
                    <InlineNumberInput label={pieces} integer suffix={pieces} value={model.quantityTexts.get(position.symbol) ?? ''} onChange={(text) => void model.setQuantityText(text, position.symbol)} />
                    <InlineNumberInput label={t('portfolio_price_placeholder')} suffix={currency} value={model.priceTexts.get(position.symbol) ?? ''} onChange={(text) => void model.setPriceText(text, position.symbol)} />
                  </div>
                  <IconButton label={t('portfolio_remove_position')} onClick={() => void model.removePosition(position)}><Trash2 size={18} /></IconButton>
                </>
              )}
            </div>
          )
        })}
      </div>
    </Section>
  )
}

/** "+": a search over the market; picking a row asks for the quantity and an optional price. */
function AddBondDialog({ model, onClose }: { model: BondPortfolioViewModel; onClose: () => void }) {
  const { t } = useStrings()
  const [query, setQuery] = useState('')
  const [pending, setPending] = useState<BondSummary | null>(null)
  useEffect(() => { void model.search(query) }, [model, query])
  const shown = model.searchResults.slice(0, 100)
  return (
    <>
      <Dialog open onClose={() => { if (pending == null) onClose() }} title={t('portfolio_add_title')} wide>
        <TextField label={t('bonds_search_prompt')} value={query} onChange={setQuery} type="search" autoFocus testId="portfolio.add.search" />
        <div className="bond-picker-list">
          {!query.trim() ? (
            <EmptyState icon={<Search size={36} />} title={t('bonds_search_empty_prompt')} />
          ) : model.isSearchingList ? (
            <Spinner />
          ) : shown.length === 0 ? (
            <EmptyState icon={<Search size={36} />} title={t('android_search_no_results', query.trim())} />
          ) : (
            shown.map((summary) => {
              const held = model.isHeld(summary.symbol)
              return (
                <div key={summary.symbol} className="strategy-row">
                  <ListRow title={<BondSummaryText summary={summary} />} onClick={held ? undefined : () => setPending(summary)} />
                  {held && (
                    <IconButton label={t('portfolio_remove_position')} onClick={() => void model.removePositionOf(summary.symbol)}>
                      <CircleMinus size={20} className="b-sell" />
                    </IconButton>
                  )}
                </div>
              )
            })
          )}
        </div>
      </Dialog>
      {pending && (
        <AddPositionDialog
          summary={pending}
          exchange={model.exchange}
          positions={(prices) => model.analyticsPositions(prices)}
          currency={ExchangeID.info(model.exchange).currencyCode}
          onCancel={() => setPending(null)}
          onAdd={async (quantity, price) => {
            setPending(null)
            if (await model.addPosition(pending, quantity, price)) onClose()
          }}
        />
      )}
    </>
  )
}

/** Quantity is mandatory (invalid input closes without adding); price is optional. */
function AddPositionDialog({ summary, exchange, positions, currency, onCancel, onAdd }: {
  summary: BondSummary
  exchange: ExchangeID
  positions: (prices: ReadonlyMap<string, BondPrice>) => AnalyticsPosition[]
  currency: string
  onCancel: () => void
  onAdd: (quantity: number, price: Decimal | null) => void
}) {
  const { t } = useStrings()
  const [quantity, setQuantity] = useState('')
  const [price, setPrice] = useState('')
  const submit = () => {
    const count = parseDecimal(quantity)
    if (count == null || count.lt(1)) {
      onCancel()
      return
    }
    const parsedPrice = parseDecimal(price)
    onAdd(count.trunc().toNumber(), parsedPrice && parsedPrice.gt(0) ? parsedPrice : null)
  }
  return (
    <Dialog
      open
      onClose={onCancel}
      title={t('portfolio_add_alert_title')}
      actions={
        <>
          <Button variant="text" onClick={onCancel}>{t('portfolio_alert_cancel')}</Button>
          <Button variant="filled" onClick={submit} data-testid="portfolio.add.confirm">{t('portfolio_alert_add')}</Button>
        </>
      }
    >
      <p>{summary.displayName}</p>
      <TextField label={t('portfolio_alert_quantity')} value={quantity} onChange={setQuantity} decimal autoFocus onEnter={submit} testId="portfolio.add.quantity" />
      <TextField label={t('portfolio_alert_price', currency)} value={price} onChange={setPrice} decimal onEnter={submit} testId="portfolio.add.price" />
      <PurchasePreview summary={summary} exchange={exchange} quantity={quantity} price={price} positions={positions} />
    </Dialog>
  )
}

/** `/bonds/calendar?exchange=…&id=<id>` */
export function PortfolioCalendarRoute() {
  const [params] = useSearchParams()
  const id = params.get('id') ?? ''
  const exchange = useRouteBondsExchange()
  return exchange ? <PortfolioCalendarScreen key={id} id={id} exchange={exchange} /> : null
}

/** The payment calendar: month grids side by side (default) or a plain list, with monthly totals. */
function PortfolioCalendarScreen({ id, exchange }: { id: string; exchange: ExchangeID }) {
  const env = useEnvironment()
  const { t } = useStrings()
  const resolve = useResolve()
  const model = usePortfolioModel(id)
  const [mode, setModeState] = useState<DisplayMode>(() => (env.preferences.getString(DISPLAY_MODE_KEY) === 'list' ? 'list' : 'calendar'))
  const [selected, setSelected] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const money = useMoney(ExchangeID.info(exchange).currencyCode)
  const setMode = (value: DisplayMode) => {
    setModeState(value)
    env.preferences.putString(DISPLAY_MODE_KEY, value)
  }

  // Bonds added just before opening may not have their schedules yet.
  useEffect(() => {
    void model.reload().then(() => model.loadMissingSchedules())
  }, [model])
  const refresh = async () => {
    setRefreshing(true)
    await model.loadMissingSchedules()
    setRefreshing(false)
  }

  const months = model.monthSections()
  return (
    <Page>
      <PageHeader
        back={bondsPath(exchange, 'portfolio', { id })}
        backAlways
        title={t('portfolio_payment_calendar')}
        subtitle={model.portfolio?.name}
        actions={
          <IconButton label={t('action_retry')} onClick={() => void refresh()} disabled={refreshing}>
            <RefreshCw size={20} className={refreshing ? 'spin' : undefined} />
          </IconButton>
        }
      />
      {model.errorMessage && <Banner>{resolve(model.errorMessage)}</Banner>}
      {model.isMissing ? (
        <EmptyState title={t('web_not_found')} />
      ) : model.isLoading ? (
        <div className="muted">{t('portfolio_loading')}<Spinner /></div>
      ) : months.length === 0 ? (
        <p className="muted">{t('portfolio_calendar_hint')}</p>
      ) : (
        <>
          <div data-testid="portfolio.viewMode" style={{ maxWidth: 360 }}>
            <Segmented<DisplayMode>
              label={t('portfolio_view_mode')}
              value={mode}
              onChange={setMode}
              testIdPrefix="portfolio.viewMode."
              options={[
                { value: 'calendar', label: t('portfolio_view_calendar') },
                { value: 'list', label: t('portfolio_view_list') },
              ]}
            />
          </div>
          {mode === 'calendar' ? (
            <div className="month-grids">
              {months.map((month) => (
                <MonthCard
                  key={month.month.toString()}
                  month={month}
                  selected={selected}
                  money={money}
                  onSelect={(key) => setSelected(selected === key ? null : key)}
                />
              ))}
            </div>
          ) : (
            months.map((month) => (
              <Section
                key={month.month.toString()}
                title={<span style={{ textTransform: 'capitalize' }}>{formatMonthYear(month.month)}</span>}
                footer={t('portfolio_month_total', (month.isEstimated ? '≈ ' : '') + money(month.total))}
              >
                <div className="bpad">
                  {month.payments.map((payment) => <PaymentRow key={payment.date.toString()} payment={payment} money={money} />)}
                </div>
              </Section>
            ))
          )}
        </>
      )}
    </Page>
  )
}

/** Date + payers, the coupon/principal split when principal returns, and "≈" on estimates. */
function PaymentRow({ payment, money }: { payment: LadderPayment; money: (amount: Decimal) => string }) {
  const { t } = useStrings()
  return (
    <div className="payment-row">
      <div className="payment-row__main">
        <div>{formatDate(payment.date)}</div>
        <div className="payment-row__sources">{payment.sources.join(', ')}</div>
        {payment.principalAmount.gt(0) && (
          <>
            {payment.couponAmount.gt(0) && <div className="payment-row__sources">{t('portfolio_payment_coupons', money(payment.couponAmount))}</div>}
            <div className="payment-row__sources">{t('portfolio_payment_principal', money(payment.principalAmount))}</div>
          </>
        )}
      </div>
      <div className="payment-row__amount">{(payment.isEstimated ? '≈ ' : '') + money(payment.amount)}</div>
    </div>
  )
}

/** A weekday-aligned month. Days with payments are filled and show the amount; a click selects one. */
function MonthCard({ month, selected, money, onSelect }: {
  month: PortfolioMonth
  /** The selected payment's date key. */
  selected: string | null
  money: (amount: Decimal) => string
  onSelect: (key: string) => void
}) {
  const { t, language } = useStrings()
  const compact = useCompactMoney()
  const firstDay = MonthGrid.firstDayOfWeek(language === 'en' ? navigator.language : language)
  const byDay = new Map(month.payments.map((p) => [p.date.toZonedDateTimeISO(MOSCOW).day, p]))
  const cells = MonthGrid.monthCells(month.month, firstDay)
  const shownSelected = month.payments.find((p) => p.date.toString() === selected) ?? null
  return (
    <div className="month-card">
      <div className="month-card__title">{formatMonthYear(month.month)}</div>
      <div className="month-grid">
        {MonthGrid.weekdaySymbols(firstDay, language).map((symbol, i) => <div key={i} className="month-grid__weekday">{symbol}</div>)}
        {cells.map((day, i) => {
          if (day == null) return <div key={`pad-${i}`} />
          const payment = byDay.get(day)
          if (!payment) {
            return <div key={day} className="cal-day"><span className="cal-day__number">{day}</span></div>
          }
          const tooltip = `${formatDate(payment.date)} · ${payment.isEstimated ? '≈ ' : ''}${money(payment.amount)}\n${payment.sources.join(', ')}`
          return (
            <button
              key={day}
              type="button"
              className={`cal-day cal-day--paid${payment === shownSelected ? ' cal-day--selected' : ''}`}
              title={tooltip}
              aria-pressed={payment === shownSelected}
              onClick={() => onSelect(payment.date.toString())}
            >
              <span className="cal-day__number">{day}</span>
              <span className="cal-day__amount">{(payment.isEstimated ? '≈' : '') + compact(payment.amount)}</span>
            </button>
          )
        })}
      </div>
      {shownSelected && <PaymentRow payment={shownSelected} money={money} />}
      <div className="month-total">{t('portfolio_month_total', (month.isEstimated ? '≈ ' : '') + money(month.total))}</div>
    </div>
  )
}
