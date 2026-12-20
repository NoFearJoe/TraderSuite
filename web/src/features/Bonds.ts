import { Temporal } from 'temporal-polyfill'
import type { BondCashFlow } from '../core/bonds/BondCashFlow'
import { BondMath, type YieldCompounding } from '../core/bonds/BondMath'
import { BondReinvestment, type BondReinvestmentResult } from '../core/bonds/Reinvestment'
import { BondTax } from '../core/bonds/BondTax'
import { CalculationError, Decimal, ONE, ZERO, d, over } from '../core/decimal'
import { BOND_CATEGORIES, type BondCategory, type BondProviding, type BondSummary } from '../exchange/Capabilities'
import type { ExchangeRegistry } from '../exchange/ExchangeRegistry'
import { ExchangeError, ExchangeID } from '../exchange/ExchangeTypes'
import { BondStore, cashFlows } from '../persistence/BondStore'
import type { BondEntity, BondPortfolioEntity, UUID } from '../persistence/Entities'
import type { PortfolioStore } from '../persistence/PortfolioStore'
import type { CalcDraftStore } from '../persistence/Stores'
import { Observable } from '../ui/Observable'
import { formattingLocale, parseDecimal } from './Formatting'
import { UiText } from './ui/Common'

const HUNDRED = d(100)
const DAY_MS = 86_400_000

/** BigDecimal's `stripTrailingZeros().toPlainString()`: the text a typed field gets back. */
export function plainText(value: Decimal): string {
  return value.isZero() ? '0' : value.toFixed()
}

/** Kotlin `BigDecimal.toInt()` of a parsed field: the whole part. */
export function wholeNumber(value: Decimal): number {
  return value.trunc().toNumber()
}

/** Whole days between two instants (Kotlin `Duration.between(a, b).toDays()`, truncating toward zero). */
export function daysBetween(from: Temporal.Instant, to: Temporal.Instant): number {
  return Math.trunc((to.epochMilliseconds - from.epochMilliseconds) / DAY_MS)
}

const isBefore = (a: Temporal.Instant, b: Temporal.Instant) => Temporal.Instant.compare(a, b) < 0
const isAfter = (a: Temporal.Instant, b: Temporal.Instant) => Temporal.Instant.compare(a, b) > 0

/** Errors the exchange layer reports for a failed fetch (Kotlin `catch (_: ExchangeError)`). */
export function isExchangeError(error: unknown): error is ExchangeError {
  return error instanceof ExchangeError
}

/** A model that can't answer (no solution, bad input) leaves that metric empty. */
export function model<T>(block: () => T): T | null {
  try {
    return block()
  } catch (error) {
    if (error instanceof CalculationError) return null
    throw error
  }
}

/** Euro-area regions (Android `ExchangeAvailabilityPolicy.EURO_AREA_REGIONS`). */
const EURO_AREA_REGIONS = new Set([
  'AT', 'BE', 'CY', 'DE', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PT', 'SI', 'SK',
])

/**
 * Which bond market the tab opens on for a first-time visitor: Russia gets MOEX, the euro area German
 * federal bonds (Eurex context), everyone else US Treasuries (CME context). The website prefers the
 * environment's default exchange when it has bonds and falls back to this.
 */
export const BondsRegionPolicy = {
  defaultExchange(region: string): ExchangeID {
    if (region === 'RU') return ExchangeID.MOEX
    if (EURO_AREA_REGIONS.has(region)) return ExchangeID.EUREX
    return ExchangeID.CME
  },

  showsUnsupportedRegionNotice(region: string): boolean {
    return region !== 'RU' && region !== 'US' && !EURO_AREA_REGIONS.has(region)
  },
}

/** `BondEntity.categoryRaw`; the same strings iOS stores. */
export function bondCategoryRaw(category: BondCategory): string {
  return category.toLowerCase()
}

export function bondCategory(raw: string): BondCategory | null {
  return BOND_CATEGORIES.find((c) => bondCategoryRaw(c) === raw) ?? null
}

/** Reliability from the exchange listing level: MOEX's 1 is the top tier, so 3 stars. */
export const BondReliability = {
  MAX_STARS: 3,

  /** Star count for a listing level; null = unknown level, show nothing. */
  stars(listingLevel: number | null | undefined): number | null {
    if (listingLevel == null || listingLevel < 1 || listingLevel > BondReliability.MAX_STARS) return null
    return BondReliability.MAX_STARS + 1 - listingLevel
  },
}

/**
 * A value snapshot of a bond, for the card. Built either from a tracked row or straight from a market
 * listing: the card opens the same way for both. On the web it is resolved from the URL's exchange and
 * symbol (`resolveBondDetail`), not carried in the route.
 */
export interface BondDetail {
  readonly exchange: ExchangeID
  readonly symbol: string
  readonly isin: string
  readonly displayName: string
  readonly currencyCode: string
  readonly faceValue: Decimal
  readonly couponValue: Decimal | null
  readonly couponPercent: Decimal | null
  readonly couponPeriodDays: number | null
  readonly nextCouponDate: Temporal.Instant | null
  readonly maturityDate: Temporal.Instant | null
  readonly offerDate: Temporal.Instant | null
  readonly buybackPrice: Decimal | null
  readonly accruedInterest: Decimal | null
  /** When [accruedInterest] was fetched: НКД grows daily, so a stale one must be recomputed. */
  readonly accruedAsOf: Temporal.Instant | null
  /** Exchange listing level (1 = top tier); null = unknown. */
  readonly listingLevel: number | null
  /** Issuer category (drives the icon); null = unknown. */
  readonly category: BondCategory | null
}

export const BondDetail = {
  /** Null if the row's stored exchange id is unknown. */
  ofEntity(entity: BondEntity): BondDetail | null {
    const exchange = ExchangeID.fromRawValue(entity.exchangeIDRaw)
    if (exchange == null) return null
    return {
      exchange,
      symbol: entity.symbol,
      isin: entity.isin,
      displayName: entity.displayName,
      currencyCode: entity.currencyCode,
      faceValue: entity.faceValue,
      couponValue: entity.couponValue,
      couponPercent: entity.couponPercent,
      couponPeriodDays: entity.couponPeriodDays > 0 ? entity.couponPeriodDays : null,
      nextCouponDate: entity.nextCouponDate,
      maturityDate: entity.maturityDate,
      offerDate: entity.offerDate,
      buybackPrice: entity.buybackPrice,
      accruedInterest: entity.accruedInterest,
      accruedAsOf: entity.snapshotUpdatedAt,
      listingLevel: entity.listingLevel > 0 ? entity.listingLevel : null,
      category: bondCategory(entity.categoryRaw),
    }
  },

  /** Snapshot a market listing: "as of now", since listings are live or minutes old. */
  ofSummary(summary: BondSummary, exchange: ExchangeID, accruedAsOf: Temporal.Instant = Temporal.Now.instant()): BondDetail {
    return {
      exchange,
      symbol: summary.symbol,
      isin: summary.isin ?? '',
      displayName: summary.displayName,
      currencyCode: summary.currencyCode,
      faceValue: summary.faceValue,
      couponValue: summary.couponValue,
      couponPercent: summary.couponPercent,
      couponPeriodDays: summary.couponPeriodDays,
      nextCouponDate: summary.nextCouponDate,
      maturityDate: summary.maturityDate,
      offerDate: summary.offerDate,
      buybackPrice: summary.buybackPrice,
      accruedInterest: summary.accruedInterest,
      accruedAsOf,
      listingLevel: summary.listingLevel ?? null,
      category: summary.category ?? null,
    }
  },
}

/**
 * Add or refresh a cache row from a market listing. The web has no favorites: a new row is
 * holding-only (`isFavorite` false); an existing row keeps its roles, so an existing holding stays intact.
 */
export function addSummary(
  store: BondStore,
  summary: BondSummary,
  exchange: ExchangeID,
  now: Temporal.Instant = Temporal.Now.instant(),
): Promise<BondEntity> {
  return store.add({
    exchangeIDRaw: ExchangeID.info(exchange).rawValue,
    symbol: summary.symbol,
    isin: summary.isin ?? '',
    displayName: summary.displayName,
    currencyCode: summary.currencyCode,
    faceValue: summary.faceValue,
    couponValue: summary.couponValue,
    couponPercent: summary.couponPercent,
    couponPeriodDays: summary.couponPeriodDays ?? 0,
    nextCouponDate: summary.nextCouponDate,
    maturityDate: summary.maturityDate,
    offerDate: summary.offerDate,
    buybackPrice: summary.buybackPrice,
    accruedInterest: summary.accruedInterest,
    listingLevel: summary.listingLevel ?? 0,
    categoryRaw: summary.category ? bondCategoryRaw(summary.category) : '',
    couponTypeRaw: summary.couponType ? summary.couponType.toLowerCase() : undefined,
    isFavorite: false,
    now,
  })
}

function addDetail(store: BondStore, detail: BondDetail, now: Temporal.Instant): Promise<BondEntity> {
  return store.add({
    exchangeIDRaw: ExchangeID.info(detail.exchange).rawValue,
    symbol: detail.symbol,
    isin: detail.isin,
    displayName: detail.displayName,
    currencyCode: detail.currencyCode,
    faceValue: detail.faceValue,
    couponValue: detail.couponValue,
    couponPercent: detail.couponPercent,
    couponPeriodDays: detail.couponPeriodDays ?? 0,
    nextCouponDate: detail.nextCouponDate,
    maturityDate: detail.maturityDate,
    offerDate: detail.offerDate,
    buybackPrice: detail.buybackPrice,
    accruedInterest: detail.accruedInterest,
    listingLevel: detail.listingLevel ?? 0,
    categoryRaw: detail.category ? bondCategoryRaw(detail.category) : '',
    isFavorite: false,
    now,
  })
}

/** Free-text match over name, symbol or ISIN; [query] is already trimmed and lowercased. */
export function matchesBond(summary: BondSummary, query: string): boolean {
  return (
    summary.displayName.toLowerCase().includes(query) ||
    summary.symbol.toLowerCase().includes(query) ||
    (summary.isin?.toLowerCase().includes(query) ?? false)
  )
}

/**
 * The market lists fetched in this browser session, per registry and exchange: the full MOEX list takes
 * seconds, and on the web every screen (search, pickers, a reloaded card) shares one fetch. A failure is
 * not cached.
 */
const sessionLists = new WeakMap<ExchangeRegistry, Map<ExchangeID, Promise<BondSummary[]>>>()

/** The session's market list for an exchange if it has been fetched, else null (no network). */
export async function cachedMarketList(registry: ExchangeRegistry, exchange: ExchangeID): Promise<BondSummary[] | null> {
  const pending = sessionLists.get(registry)?.get(exchange)
  if (!pending) return null
  try {
    return await pending
  } catch {
    return null
  }
}

/** One exchange's market list, fetched once: the full list takes ~12 s on MOEX. */
export class BondMarketList {
  private readonly registry: ExchangeRegistry
  private readonly exchange: ExchangeID

  constructor(registry: ExchangeRegistry, exchange: ExchangeID) {
    this.registry = registry
    this.exchange = exchange
  }

  async load(onLoading: (loading: boolean) => void, onError: (error: UiText) => void): Promise<BondSummary[]> {
    const provider = this.registry.bondProvider(this.exchange)
    if (provider == null) {
      onError(UiText.of('error_bonds_unavailable'))
      return []
    }
    let lists = sessionLists.get(this.registry)
    if (!lists) {
      lists = new Map()
      sessionLists.set(this.registry, lists)
    }
    let pending = lists.get(this.exchange)
    if (!pending) {
      pending = provider.fetchBonds()
      lists.set(this.exchange, pending)
    }
    onLoading(true)
    try {
      return await pending
    } catch (error) {
      if (lists.get(this.exchange) === pending) lists.delete(this.exchange)
      if (!isExchangeError(error)) throw error
      onError(UiText.of('error_load_bonds'))
      return []
    } finally {
      onLoading(false)
    }
  }
}

/**
 * The card's bond for an exchange + symbol (the URL): the stored row when there is one, else the
 * session's market list, else a targeted fetch. Null when the exchange doesn't know the symbol.
 */
export async function resolveBondDetail(args: {
  exchange: ExchangeID
  symbol: string
  store: BondStore
  registry: ExchangeRegistry
}): Promise<BondDetail | null> {
  const { exchange, symbol, store, registry } = args
  const entity = await store.bond(symbol, ExchangeID.info(exchange).rawValue)
  if (entity) return BondDetail.ofEntity(entity)
  const listed = (await cachedMarketList(registry, exchange))?.find((s) => s.symbol === symbol)
  if (listed) return BondDetail.ofSummary(listed, exchange)
  const provider = registry.bondProvider(exchange)
  if (!provider) return null
  try {
    const summary = await provider.fetchBond(symbol)
    return summary ? BondDetail.ofSummary(summary, exchange) : null
  } catch (error) {
    if (isExchangeError(error)) return null
    throw error
  }
}

export const BOND_SORT_FIELDS = ['NAME', 'COUPON', 'MATURITY'] as const
export type BondSortField = (typeof BOND_SORT_FIELDS)[number]

/**
 * How bond search results are ordered. Bonds missing the field's value always sink to the bottom, in
 * either direction: "unknown" is never an interesting extreme.
 */
export interface BondSortOrder {
  readonly field: BondSortField
  readonly ascending: boolean
}

export const BondSortOrder = {
  DEFAULT: { field: 'NAME', ascending: true } as BondSortOrder,
  /** Names read ascending; coupons are interesting highest-first; maturities nearest-first. */
  initialDirection(field: BondSortField): boolean {
    return field !== 'COUPON'
  },
}

/** Kotlin `Collator.getInstance()`: locale-aware name order. */
export function nameCollator(): Intl.Collator {
  return new Intl.Collator(formattingLocale())
}

/** Sorts bonds by an order, unknown values last in both directions; ties by name. */
export function sortBonds(list: readonly BondSummary[], order: BondSortOrder): BondSummary[] {
  const collator = nameCollator()
  const byName = (a: BondSummary, b: BondSummary) => collator.compare(a.displayName, b.displayName)
  const byOptional = <V>(key: (s: BondSummary) => V | null | undefined, compare: (l: V, r: V) => number) =>
    (a: BondSummary, b: BondSummary) => {
      const l = key(a)
      const r = key(b)
      let result: number
      if (l != null && r != null) result = order.ascending ? compare(l, r) : compare(r, l)
      else if (l != null) result = -1
      else if (r != null) result = 1
      else result = 0
      return result || byName(a, b)
    }
  const sorted = [...list]
  switch (order.field) {
    case 'NAME':
      return sorted.sort((a, b) => (order.ascending ? byName(a, b) : byName(b, a)) || (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0))
    case 'COUPON':
      return sorted.sort(byOptional((s) => s.couponPercent, (l, r) => l.comparedTo(r)))
    case 'MATURITY':
      return sorted.sort(byOptional((s) => s.maturityDate, Temporal.Instant.compare))
  }
}

/** Drives the bonds tab's market search (the web has no favorites: a hit opens the card). */
export class BondsViewModel extends Observable {
  private readonly registry: ExchangeRegistry

  errorMessage: UiText | null = null
  searchResults: BondSummary[] = []
  /** Ordering of the search results; change it through [changeSort]. */
  sortOrder: BondSortOrder = BondSortOrder.DEFAULT
  isSearching = false
  private readonly lists = new Map<ExchangeID, BondMarketList>()
  private searchGeneration = 0

  constructor(registry: ExchangeRegistry) {
    super()
    this.registry = registry
  }

  /** Filter the exchange's bonds by a free-text query. An empty query clears the results. */
  async search(rawQuery: string, exchange: ExchangeID): Promise<void> {
    const generation = ++this.searchGeneration
    const query = rawQuery.trim().toLowerCase()
    if (query === '') {
      this.searchResults = []
      this.changed()
      return
    }
    let list = this.lists.get(exchange)
    if (!list) {
      list = new BondMarketList(this.registry, exchange)
      this.lists.set(exchange, list)
    }
    const bonds = await list.load(
      (loading) => { this.isSearching = loading; this.changed() },
      (error) => { this.errorMessage = error; this.changed() },
    )
    // A newer keystroke owns the results.
    if (generation !== this.searchGeneration) return
    this.searchResults = sortBonds(bonds.filter((b) => matchesBond(b, query)), this.sortOrder)
    this.changed()
  }

  changeSort(order: BondSortOrder): void {
    this.sortOrder = order
    this.searchResults = sortBonds(this.searchResults, order)
    this.changed()
  }

  /** Picking a new field applies its natural direction; the active one again flips it. */
  selectSortField(field: BondSortField): void {
    this.changeSort(
      this.sortOrder.field === field
        ? { field, ascending: !this.sortOrder.ascending }
        : { field, ascending: BondSortOrder.initialDirection(field) },
    )
  }
}

/** The common RU retail rate, which a fresh card starts with. */
const DEFAULT_TAX_TEXT = '13'

/** A snapshot of the bond card's input fields, persisted between visits. */
export interface BondCalcDraft {
  readonly isMoneyPrice: boolean
  readonly priceText: string
  readonly commissionText: string
  readonly taxRateText: string
  readonly depositRateText: string
  readonly reinvestQuantityText: string
}

export const BondCalcDraft = {
  DEFAULT_TAX_TEXT,
  /** Nothing worth restoring: every field is blank or at its default. */
  isEmpty(draft: BondCalcDraft): boolean {
    return (
      draft.priceText.trim() === '' && draft.commissionText.trim() === '' && draft.depositRateText.trim() === '' &&
      draft.reinvestQuantityText.trim() === '' && draft.taxRateText === DEFAULT_TAX_TEXT
    )
  },
  /** Lenient decode with the Kotlin defaults; null for an unreadable payload. */
  decode(payload: string): BondCalcDraft | null {
    let raw: unknown
    try {
      raw = JSON.parse(payload)
    } catch {
      return null
    }
    if (raw == null || typeof raw !== 'object') return null
    const o = raw as Record<string, unknown>
    const text = (key: string, fallback = '') => (typeof o[key] === 'string' ? (o[key] as string) : fallback)
    return {
      isMoneyPrice: typeof o.isMoneyPrice === 'boolean' ? o.isMoneyPrice : true,
      priceText: text('priceText'),
      commissionText: text('commissionText'),
      taxRateText: text('taxRateText', DEFAULT_TAX_TEXT),
      depositRateText: text('depositRateText'),
      reinvestQuantityText: text('reinvestQuantityText'),
    }
  },
}

/** Brokers' apps show money, terminals quote percent of face. Money is the default. */
export type PriceInputMode = 'MONEY' | 'PERCENT'

/** Everything the card shows. A metric is null when its inputs don't apply. */
export interface BondCardOutput {
  readonly accrued: Decimal
  readonly dirtyPrice: Decimal
  readonly yieldToMaturity: Decimal | null
  readonly yieldToOffer: Decimal | null
  readonly currentYield: Decimal | null
  readonly macaulayYears: Decimal | null
  readonly modifiedDuration: Decimal | null
  /** Estimated price change (money per bond) if rates rise 1 п.п. */
  readonly priceChangePlus1pp: Decimal | null
  readonly taxAmount: Decimal | null
  readonly netAnnualYield: Decimal | null
  readonly advantageOverDeposit: Decimal | null
  /** Coupon reinvestment for the typed quantity, walked through this bond's schedule. */
  readonly reinvestment: BondReinvestmentResult | null
}

const DRAFT_KIND = 'bond'
/** Coupon schedules change rarely (new floater coupons, offers): a day is plenty. */
const FLOWS_MAX_AGE_MS = DAY_MS
const ACCRUED_MAX_AGE_MS = DAY_MS

/**
 * Drives the bond card: loads the payment schedule (cache-first), parses the user's inputs and
 * computes yields, duration, tax and reinvestment through `core`.
 */
export class BondDetailViewModel extends Observable {
  private readonly store: BondStore
  private readonly portfolioStore: PortfolioStore
  private readonly registry: ExchangeRegistry
  private readonly drafts: CalcDraftStore | null

  /** Reference snapshot shown by the card; replaced by [refresh]. */
  detail: BondDetail

  private _priceMode: PriceInputMode = 'MONEY'
  private _priceText = ''
  private _commissionText = ''
  private _taxRateText = DEFAULT_TAX_TEXT
  private _depositRateText = ''
  private _reinvestQuantityText = ''

  flows: BondCashFlow[] = []
  /** Future coupons not set yet (floaters): every yield is an estimate and the UI warns. */
  hasUndeterminedCoupons = false
  isLoadingFlows = false
  errorMessage: UiText | null = null
  /** Manual portfolios of the exchange: a strategy-managed one changes only through its strategy. */
  portfolios: BondPortfolioEntity[] = []
  selectedPortfolioID: UUID | null = null
  /** Position size in the selected portfolio. */
  portfolioQuantityText = ''
  /** The convention the market quotes in: the card's YTM must match the terminal. */
  yieldCompounding: YieldCompounding = 'ANNUAL'
  private loaded = false

  constructor(
    detail: BondDetail,
    store: BondStore,
    portfolioStore: PortfolioStore,
    registry: ExchangeRegistry,
    drafts: CalcDraftStore | null = null,
  ) {
    super()
    this.detail = detail
    this.store = store
    this.portfolioStore = portfolioStore
    this.registry = registry
    this.drafts = drafts
  }

  get priceMode(): PriceInputMode { return this._priceMode }
  set priceMode(value: PriceInputMode) { this._priceMode = value; this.changed() }
  /** Clean price, interpreted per [priceMode]. */
  get priceText(): string { return this._priceText }
  set priceText(value: string) { this._priceText = value; this.changed() }
  /** Broker commission in percent of trade value (bond fees are percentage). */
  get commissionText(): string { return this._commissionText }
  set commissionText(value: string) { this._commissionText = value; this.changed() }
  get taxRateText(): string { return this._taxRateText }
  set taxRateText(value: string) { this._taxRateText = value; this.changed() }
  get depositRateText(): string { return this._depositRateText }
  set depositRateText(value: string) { this._depositRateText = value; this.changed() }
  get reinvestQuantityText(): string { return this._reinvestQuantityText }
  set reinvestQuantityText(value: string) { this._reinvestQuantityText = value; this.changed() }

  /** Setter methods for screens (the properties above serve tests and Kotlin-style call sites). */
  setPriceMode(value: PriceInputMode): void { this.priceMode = value }
  setPriceText(value: string): void { this.priceText = value }
  setCommissionText(value: string): void { this.commissionText = value }
  setTaxRateText(value: string): void { this.taxRateText = value }
  setDepositRateText(value: string): void { this.depositRateText = value }
  setReinvestQuantityText(value: string): void { this.reinvestQuantityText = value }

  get draft(): BondCalcDraft {
    return {
      isMoneyPrice: this._priceMode === 'MONEY',
      priceText: this._priceText,
      commissionText: this._commissionText,
      taxRateText: this._taxRateText,
      depositRateText: this._depositRateText,
      reinvestQuantityText: this._reinvestQuantityText,
    }
  }

  apply(draft: BondCalcDraft): void {
    this._priceMode = draft.isMoneyPrice ? 'MONEY' : 'PERCENT'
    this._priceText = draft.priceText
    this._commissionText = draft.commissionText
    this._taxRateText = draft.taxRateText
    this._depositRateText = draft.depositRateText
    this._reinvestQuantityText = draft.reinvestQuantityText
    this.changed()
  }

  private get symbol() { return this.detail.symbol }
  private get exchangeRaw() { return ExchangeID.info(this.detail.exchange).rawValue }

  /** Once per screen: the saved draft, the portfolios, the schedule. */
  async load(now: Temporal.Instant = Temporal.Now.instant()): Promise<void> {
    if (!this.loaded) {
      const saved = await this.drafts?.draft(this.exchangeRaw, this.symbol, DRAFT_KIND)
      // An unreadable draft is just no draft.
      const decoded = saved ? BondCalcDraft.decode(saved.payload) : null
      if (decoded) this.apply(decoded)
      this.loaded = true
    }
    await this.refreshPortfolios()
    await this.loadFlows(now)
  }

  /** Persist the draft; the screen calls it on every edit. */
  async onInputsChanged(): Promise<void> {
    const drafts = this.drafts
    if (!drafts) return
    if (!this.loaded) return // the blank initial state must not overwrite the saved draft
    const current = this.draft
    if (BondCalcDraft.isEmpty(current)) {
      await drafts.delete(this.exchangeRaw, this.symbol, DRAFT_KIND)
    } else {
      await drafts.save({ exchangeIDRaw: this.exchangeRaw, symbol: this.symbol, kindRaw: DRAFT_KIND, payload: JSON.stringify(current) })
    }
  }

  async refreshPortfolios(): Promise<void> {
    this.portfolios = (await this.portfolioStore.portfolios(this.exchangeRaw)).filter((p) => !p.isStrategyManaged)
    if (!this.portfolios.some((p) => p.id === this.selectedPortfolioID)) {
      this.selectedPortfolioID = this.portfolios[0]?.id ?? null
    }
    await this.refreshPortfolioQuantity()
    this.changed()
  }

  async selectPortfolio(id: UUID): Promise<void> {
    this.selectedPortfolioID = id
    await this.refreshPortfolioQuantity()
    this.changed()
  }

  private async refreshPortfolioQuantity(): Promise<void> {
    const id = this.selectedPortfolioID
    const quantity = id ? (await this.portfolioStore.position(this.symbol, id))?.quantity ?? 0 : 0
    this.portfolioQuantityText = quantity > 0 ? String(quantity) : ''
  }

  /**
   * Portfolio field: persist the typed position size in the SELECTED portfolio. With no portfolio
   * yet, typing a quantity creates one named [defaultPortfolioName]. The cache row is created
   * holding-only when missing.
   */
  async setPortfolioQuantity(text: string, defaultPortfolioName: string, now: Temporal.Instant = Temporal.Now.instant()): Promise<void> {
    this.portfolioQuantityText = text
    this.changed()
    const parsed = parseDecimal(text)
    const quantity = parsed ? Math.max(wholeNumber(parsed), 0) : 0
    if (this.selectedPortfolioID == null && quantity > 0) {
      const created = await this.portfolioStore.createPortfolio({ name: defaultPortfolioName, exchangeIDRaw: this.exchangeRaw, now })
      this.portfolios = (await this.portfolioStore.portfolios(this.exchangeRaw)).filter((p) => !p.isStrategyManaged)
      this.selectedPortfolioID = created.id
      this.changed()
    }
    const portfolioID = this.selectedPortfolioID
    if (portfolioID == null) return
    if ((await this.store.bond(this.symbol, this.exchangeRaw)) == null && quantity > 0) await this.ensureEntity(now)
    await this.portfolioStore.upsertPosition({
      portfolioID, exchangeIDRaw: this.exchangeRaw, symbol: this.symbol, displayName: this.detail.displayName, quantity, now,
    })
  }

  /** Create the row from the snapshot, caching the loaded schedule so it works offline right away. */
  private async ensureEntity(now: Temporal.Instant): Promise<void> {
    const entity = await addDetail(this.store, this.detail, now)
    if (this.flows.length > 0) {
      await this.store.saveCashFlows({ bond: entity, flows: this.flows, hasUndeterminedCoupons: this.hasUndeterminedCoupons, updatedAt: now })
    }
  }

  /**
   * Cache-first schedule load: a fresh cached schedule wins; otherwise the exchange is queried and
   * the result cached; a stale cache is the fallback when the network fails.
   */
  async loadFlows(now: Temporal.Instant = Temporal.Now.instant()): Promise<void> {
    // First: it must be right even when the schedule comes from the cache.
    const provider: BondProviding | null = this.registry.bondProvider(this.detail.exchange)
    if (provider) {
      this.yieldCompounding = provider.yieldCompounding
      this.changed()
    }
    if (this.flows.length > 0) return
    const entity = await this.store.bond(this.symbol, this.exchangeRaw)
    const updatedAt = entity?.flowsUpdatedAt
    if (entity && updatedAt && now.epochMilliseconds - updatedAt.epochMilliseconds < FLOWS_MAX_AGE_MS) {
      const cached = cashFlows(entity)
      if (cached.length > 0) {
        this.flows = cached
        this.hasUndeterminedCoupons = entity.hasUndeterminedCoupons
        this.changed()
        return
      }
    }
    if (!provider) {
      this.errorMessage = UiText.of('error_bonds_unavailable')
      this.changed()
      return
    }
    this.isLoadingFlows = true
    this.changed()
    try {
      const schedule = await provider.fetchBondSchedule(this.symbol)
      this.flows = schedule.flows
      this.hasUndeterminedCoupons = schedule.hasUndeterminedCoupons
      if (entity) {
        await this.store.saveCashFlows({ bond: entity, flows: schedule.flows, hasUndeterminedCoupons: schedule.hasUndeterminedCoupons, updatedAt: now })
      }
      if (schedule.flows.length === 0) this.errorMessage = UiText.of('error_load_schedule')
    } catch (error) {
      if (!isExchangeError(error)) throw error
      if (entity) {
        this.flows = cashFlows(entity)
        this.hasUndeterminedCoupons = entity.hasUndeterminedCoupons
      }
      if (this.flows.length === 0) this.errorMessage = UiText.of('error_load_schedule')
    } finally {
      this.isLoadingFlows = false
      this.changed()
    }
  }

  /** Pull-to-refresh: refetch the snapshot and the schedule, bypassing both caches. */
  async refresh(now: Temporal.Instant = Temporal.Now.instant()): Promise<void> {
    const provider = this.registry.bondProvider(this.detail.exchange)
    if (!provider) {
      this.errorMessage = UiText.of('error_bonds_unavailable')
      this.changed()
      return
    }
    try {
      const summary = await provider.fetchBond(this.symbol)
      if (summary) {
        this.detail = BondDetail.ofSummary(summary, this.detail.exchange, now)
        const existing = await this.store.bond(this.symbol, this.exchangeRaw)
        // `add` keeps an existing row's roles.
        if (existing) await addDetail(this.store, this.detail, now)
      }
      const schedule = await provider.fetchBondSchedule(this.symbol)
      this.flows = schedule.flows
      this.hasUndeterminedCoupons = schedule.hasUndeterminedCoupons
      const row = await this.store.bond(this.symbol, this.exchangeRaw)
      if (row) {
        await this.store.saveCashFlows({ bond: row, flows: schedule.flows, hasUndeterminedCoupons: schedule.hasUndeterminedCoupons, updatedAt: now })
      }
      this.errorMessage = null
    } catch (error) {
      if (!isExchangeError(error)) throw error
      this.errorMessage = UiText.of('error_refresh_bond')
    }
    this.changed()
  }

  /** Parsed clean price in percent of face, the unit `BondMath` expects; null until valid. */
  get cleanPricePercent(): Decimal | null {
    const value = parseDecimal(this._priceText)
    if (value == null || value.lte(0)) return null
    if (this._priceMode === 'PERCENT') return value
    if (this.detail.faceValue.lte(0)) return null
    return over(value.times(HUNDRED), this.detail.faceValue)
  }

  private get commissionRate(): Decimal {
    return over(Decimal.max(parseDecimal(this._commissionText) ?? ZERO, ZERO), HUNDRED)
  }

  /** Tax as a fraction, clamped to a sane [0, 1) range. */
  private get taxRate(): Decimal {
    return Decimal.min(Decimal.max(over(parseDecimal(this._taxRateText) ?? ZERO, HUNDRED), ZERO), d('0.99'))
  }

  /**
   * Accrued coupon (НКД). The published value is trusted only while fresh: it grows daily, so a
   * stale snapshot is recomputed from the schedule, falling back to the coupon fields, and only
   * then to the stale published value.
   */
  accruedInterest(now: Temporal.Instant = Temporal.Now.instant()): Decimal {
    const published = this.detail.accruedInterest
    const asOf = this.detail.accruedAsOf
    if (published && asOf && !isBefore(now, asOf) && now.epochMilliseconds - asOf.epochMilliseconds < ACCRUED_MAX_AGE_MS) {
      return published
    }
    return this.accruedFromSchedule(now) ?? this.accruedFromCouponFields(now) ?? published ?? ZERO
  }

  private accruedFromSchedule(now: Temporal.Instant): Decimal | null {
    const coupons = this.flows.filter((f) => f.kind === 'COUPON')
    const previous = coupons.findLast((f) => !isAfter(f.date, now))
    if (!previous) return null
    const next = coupons.find((f) => isAfter(f.date, now))
    if (!next || next.amount.lte(0)) return null
    const period = daysBetween(previous.date, next.date)
    const elapsed = daysBetween(previous.date, now)
    return model(() => BondMath.accruedInterest(next.amount, period, Math.min(Math.max(elapsed, 0), period)))
  }

  private accruedFromCouponFields(now: Temporal.Instant): Decimal | null {
    const couponValue = this.detail.couponValue
    const period = this.detail.couponPeriodDays
    const nextCoupon = this.detail.nextCouponDate
    if (couponValue == null || period == null || period <= 0 || nextCoupon == null || !isAfter(nextCoupon, now)) return null
    const daysToNext = daysBetween(now, nextCoupon)
    return model(() => BondMath.accruedInterest(couponValue, period, Math.min(Math.max(period - daysToNext, 0), period)))
  }

  /** Coupon money per year: the published annual rate, else the annualized per-period coupon. */
  private get annualCoupon(): Decimal | null {
    const percent = this.detail.couponPercent
    if (percent && percent.gt(0)) return over(this.detail.faceValue.times(percent), HUNDRED)
    const value = this.detail.couponValue
    const period = this.detail.couponPeriodDays
    if (value == null || period == null || period <= 0) return null
    return over(value.times(365), d(period))
  }

  /** Null until the price is typed and the schedule is loaded. */
  output(now: Temporal.Instant = Temporal.Now.instant()): BondCardOutput | null {
    const clean = this.cleanPricePercent
    if (clean == null) return null
    if (this.flows.length === 0) return null
    const face = this.detail.faceValue
    const flows = this.flows
    const accrued = this.accruedInterest(now)
    const dirty = BondMath.dirtyPrice(clean, face, accrued)
    const compounding = this.yieldCompounding

    const ytm = model(() => BondMath.yieldToMaturity({ dirtyPrice: dirty, flows, settlement: now, compounding }))
    const offerDate = this.detail.offerDate
    const toOffer = offerDate && isAfter(offerDate, now)
      ? model(() => BondMath.yieldToMaturity({
          dirtyPrice: dirty,
          // MOEX `BUYBACKPRICE` is in percent of face (verified live 2026-12-06: 100 on a 1000 face).
          flows: BondMath.flowsToOffer(flows, offerDate, this.detail.buybackPrice ? over(face.times(this.detail.buybackPrice), HUNDRED) : face),
          settlement: now,
          compounding,
        }))
      : null
    const annual = this.annualCoupon
    const current = annual ? model(() => BondMath.currentYield(annual, over(face.times(clean), HUNDRED))) : null
    const macaulay = ytm ? model(() => BondMath.macaulayDuration({ yieldRate: ytm, flows, settlement: now, compounding })) : null
    const modified = ytm && macaulay ? BondMath.modifiedDuration(macaulay, ytm, compounding) : null
    let priceChange: Decimal | null = null
    if (ytm && modified) {
      const convexity = model(() => BondMath.convexity({ yieldRate: ytm, flows, settlement: now, compounding }))
      if (convexity) {
        priceChange = BondMath.priceChangeEstimate({ price: dirty, modifiedDuration: modified, convexity, yieldChange: d('0.01') })
      }
    }
    const holding = model(() => BondTax.holdingResult({
      purchaseDirtyPrice: dirty, purchaseCommission: dirty.times(this.commissionRate), flows, settlement: now, taxRate: this.taxRate,
    }))
    const depositRate = parseDecimal(this._depositRateText)
    const advantage = holding && depositRate ? BondTax.advantageOverDeposit(holding.netAnnualYield, over(depositRate, HUNDRED)) : null
    const quantity = parseDecimal(this._reinvestQuantityText)
    const reinvestment = quantity && quantity.gte(ONE)
      ? model(() => BondReinvestment.simulate({ quantity: wholeNumber(quantity), dirtyPrice: dirty, flows, settlement: now }))
      : null
    return {
      accrued,
      dirtyPrice: dirty,
      yieldToMaturity: ytm,
      yieldToOffer: toOffer,
      currentYield: current,
      macaulayYears: macaulay,
      modifiedDuration: modified,
      priceChangePlus1pp: priceChange,
      taxAmount: holding?.tax ?? null,
      netAnnualYield: holding?.netAnnualYield ?? null,
      advantageOverDeposit: advantage,
      reinvestment,
    }
  }
}
