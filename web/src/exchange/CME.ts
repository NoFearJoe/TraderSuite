import { Temporal } from 'temporal-polyfill'
import type { ContractSpec } from '../core/ContractSpec'
import type { YieldCompounding } from '../core/bonds/BondMath'
import type { BondProviding, OptionChainProviding } from './Capabilities'
import { CboeClient, CboeOptions } from './Cboe'
import { defaultResolveFrontContract, ExchangeID } from './ExchangeTypes'
import type { ExchangeAdapter, InstrumentSummary } from './ExchangeTypes'
import { ALL_MONTHS, byCode, DayOfWeek, FuturesCatalog, FuturesProduct, QUARTERLY_MONTHS } from './FuturesCatalog'
import { FetchTransport, intOrNull } from './Http'
import type { HttpTransport } from './Http'
import { TreasuryBonds, TreasuryDirectClient } from './Treasury'

/**
 * Formula used to calculate the last trading day for a CME product.
 * - `THIRD_FRIDAY`: third Friday of the delivery month (ES, NQ, RTY, YM, MES, MNQ).
 * - `SEVENTH_BEFORE_LAST_WEEKDAY`: 7 weekdays before the last weekday of the delivery month (ZB, ZN).
 * - `TWO_BEFORE_THIRD_WEDNESDAY`: 2 weekdays before the third Wednesday of the delivery month (6E, 6J, 6B).
 * - `THIRD_BEFORE_TWENTY_FIFTH_PRIOR`: 3 weekdays before the 25th of the month prior to delivery (CL).
 * - `THREE_BEFORE_FIRST_OF_MONTH`: 3 weekdays before the 1st of the delivery month (NG).
 * - `THIRD_TO_LAST_WEEKDAY`: third-to-last weekday of the delivery month (GC, SI).
 */
export const CME_EXPIRATION_RULES = [
  'THIRD_FRIDAY',
  'SEVENTH_BEFORE_LAST_WEEKDAY',
  'TWO_BEFORE_THIRD_WEDNESDAY',
  'THIRD_BEFORE_TWENTY_FIFTH_PRIOR',
  'THREE_BEFORE_FIRST_OF_MONTH',
  'THIRD_TO_LAST_WEEKDAY',
] as const
export type CMEExpirationRule = (typeof CME_EXPIRATION_RULES)[number]

const CHICAGO = 'America/Chicago'
const BI_MONTHLY: ReadonlySet<number> = new Set([2, 4, 6, 8, 10, 12]) // gold
const SILVER_MONTHS: ReadonlySet<number> = new Set([3, 5, 7, 9, 12])

/** Quarterly with 8 contracts (2 years) unless [months]/[contractCount] say otherwise. */
function product(
  code: string,
  displayName: string,
  spec: {
    minStep: string
    stepPrice: string
    fee: string
    margin: number
    rule: CMEExpirationRule
    months?: ReadonlySet<number>
    contractCount?: number
  },
) {
  return new FuturesProduct({
    code,
    displayName,
    minStep: spec.minStep,
    stepPrice: spec.stepPrice,
    exchangeFeePerSide: spec.fee,
    defaultMargin: spec.margin,
    months: spec.months ?? QUARTERLY_MONTHS,
    contractCount: spec.contractCount ?? 8,
    expirationRule: spec.rule,
  })
}

const products = byCode<CMEExpirationRule>([
  product('ES', 'E-mini S&P 500', { minStep: '0.25', stepPrice: '12.5', fee: '1.45', margin: 15600, rule: 'THIRD_FRIDAY' }),
  product('NQ', 'E-mini Nasdaq-100', { minStep: '0.25', stepPrice: '5.0', fee: '1.45', margin: 21000, rule: 'THIRD_FRIDAY' }),
  product('RTY', 'E-mini Russell 2000', { minStep: '0.10', stepPrice: '5.0', fee: '1.45', margin: 6600, rule: 'THIRD_FRIDAY' }),
  product('YM', 'E-mini Dow Jones', { minStep: '1.0', stepPrice: '5.0', fee: '1.45', margin: 7920, rule: 'THIRD_FRIDAY' }),
  product('MES', 'Micro E-mini S&P 500', { minStep: '0.25', stepPrice: '1.25', fee: '0.22', margin: 1560, rule: 'THIRD_FRIDAY' }),
  product('MNQ', 'Micro E-mini Nasdaq', { minStep: '0.25', stepPrice: '0.50', fee: '0.22', margin: 2100, rule: 'THIRD_FRIDAY' }),
  product('CL', 'Crude Oil', {
    minStep: '0.01', stepPrice: '10.0', fee: '1.45', margin: 6000,
    months: ALL_MONTHS, contractCount: 18, rule: 'THIRD_BEFORE_TWENTY_FIFTH_PRIOR',
  }),
  product('NG', 'Natural Gas', {
    minStep: '0.001', stepPrice: '10.0', fee: '1.45', margin: 2500,
    months: ALL_MONTHS, contractCount: 18, rule: 'THREE_BEFORE_FIRST_OF_MONTH',
  }),
  product('GC', 'Gold', {
    minStep: '0.10', stepPrice: '10.0', fee: '1.50', margin: 9900,
    months: BI_MONTHLY, contractCount: 8, rule: 'THIRD_TO_LAST_WEEKDAY',
  }),
  product('SI', 'Silver', {
    minStep: '0.005', stepPrice: '25.0', fee: '1.50', margin: 9000,
    months: SILVER_MONTHS, contractCount: 6, rule: 'THIRD_TO_LAST_WEEKDAY',
  }),
  product('ZB', 'T-Bond 30Y', { minStep: '0.03125', stepPrice: '31.25', fee: '0.65', margin: 2200, rule: 'SEVENTH_BEFORE_LAST_WEEKDAY' }),
  product('ZN', 'T-Note 10Y', { minStep: '0.015625', stepPrice: '15.625', fee: '0.65', margin: 1050, rule: 'SEVENTH_BEFORE_LAST_WEEKDAY' }),
  product('6E', 'Euro FX', { minStep: '0.00005', stepPrice: '6.25', fee: '1.45', margin: 3000, rule: 'TWO_BEFORE_THIRD_WEDNESDAY' }),
  product('6J', 'Japanese Yen', { minStep: '0.0000005', stepPrice: '6.25', fee: '1.45', margin: 2750, rule: 'TWO_BEFORE_THIRD_WEDNESDAY' }),
  product('6B', 'British Pound', { minStep: '0.0001', stepPrice: '6.25', fee: '1.45', margin: 2500, rule: 'TWO_BEFORE_THIRD_WEDNESDAY' }),
])

function chicagoMidnight(year: number, month: number, day: number): Temporal.Instant | null {
  try {
    return Temporal.PlainDate.from({ year, month, day }, { overflow: 'reject' })
      .toZonedDateTime({ timeZone: CHICAGO })
      .toInstant()
  } catch {
    return null
  }
}

function parseISO(string: string): Temporal.Instant | null {
  const parts = string.split('-')
  if (parts.length !== 3) return null
  const [year, month, day] = parts.map(intOrNull)
  if (year == null || month == null || day == null) return null
  return chicagoMidnight(year, month, day)
}

function parseUS(string: string): Temporal.Instant | null {
  const parts = string.split('/')
  if (parts.length !== 3) return null
  const raw = intOrNull(parts[2]) ?? 0
  const month = intOrNull(parts[0])
  const day = intOrNull(parts[1])
  if (month == null || day == null) return null
  return chicagoMidnight(raw < 100 ? 2000 + raw : raw, month, day)
}

/** Pure functions for CME data: static contract generation and spec lookup. */
export const CMEParsing = {
  products,

  get supportedCodes(): string[] {
    return [...products.keys()]
  },

  generateActiveContracts(now: Temporal.Instant): InstrumentSummary[] {
    return FuturesCatalog.generate({
      products: products.values(),
      now,
      zone: CHICAGO,
      scanMonths: 36,
      expiration: CMEParsing.expirationDate,
    })
  },

  productCode(symbol: string): string | null {
    return FuturesCatalog.productCode(symbol)
  },

  parseSpec(symbol: string): ContractSpec {
    return FuturesCatalog.spec(products, symbol)
  },

  /** Parses an expiration date string in ISO ("YYYY-MM-DD") or US ("MM/DD/YY") format. */
  parseExpDate(string: string): Temporal.Instant | null {
    const trimmed = string.trim()
    return parseISO(trimmed) ?? parseUS(trimmed)
  },

  expirationDate(rule: CMEExpirationRule, monthCode: string, year: number): Temporal.Instant | null {
    const month = FuturesCatalog.month(monthCode)
    if (month == null) return null
    const c = FuturesCatalog
    let date: Temporal.PlainDate
    switch (rule) {
      case 'THIRD_FRIDAY':
        date = c.nthWeekday({ n: 3, weekday: DayOfWeek.FRIDAY, month, year })
        break
      case 'SEVENTH_BEFORE_LAST_WEEKDAY':
        date = c.subtractWeekdays(c.nthToLastWeekday(1, month, year), 7)
        break
      case 'TWO_BEFORE_THIRD_WEDNESDAY':
        date = c.subtractWeekdays(c.nthWeekday({ n: 3, weekday: DayOfWeek.WEDNESDAY, month, year }), 2)
        break
      case 'THIRD_BEFORE_TWENTY_FIFTH_PRIOR':
        date = c.subtractWeekdays(Temporal.PlainDate.from({ year, month, day: 25 }).subtract({ months: 1 }), 3)
        break
      case 'THREE_BEFORE_FIRST_OF_MONTH':
        date = c.subtractWeekdays(Temporal.PlainDate.from({ year, month, day: 1 }), 3)
        break
      case 'THIRD_TO_LAST_WEEKDAY':
        date = c.nthToLastWeekday(3, month, year)
        break
    }
    return date.toZonedDateTime({ timeZone: CHICAGO }).toInstant()
  },
}

/**
 * CME Group (CME, NYMEX, COMEX, CBOT), plus the app's "US market" extras attached to its exchange
 * context (USD deposits, non-RU region default): US Treasuries and US options.
 *
 * Futures are fully offline: contracts are generated from the rulebook, tick specs are immutable
 * per the rulebook and margins are the approximate catalogue values. There is no live margin: CME's
 * site answers such requests with 403 "blocked due to suspected web scraping" (2026-11-04).
 *
 * [baseUrls] override the Cboe/TreasuryDirect bases (default: the proxy in a browser, the real
 * hosts elsewhere).
 */
export class CMEAdapter implements ExchangeAdapter, BondProviding, OptionChainProviding {
  readonly exchangeID: ExchangeID = ExchangeID.CME
  private readonly bonds: TreasuryBonds
  private readonly options: CboeOptions

  constructor(
    transport: HttpTransport = FetchTransport.shared,
    baseUrls: { cboe?: string; treasury?: string } = {},
  ) {
    this.bonds = new TreasuryBonds(new TreasuryDirectClient(transport, baseUrls.treasury))
    this.options = new CboeOptions(new CboeClient(transport, baseUrls.cboe))
  }

  async fetchInstruments(): Promise<InstrumentSummary[]> {
    return CMEParsing.generateActiveContracts(Temporal.Now.instant())
  }

  async fetchSpec(symbol: string): Promise<ContractSpec> {
    return CMEParsing.parseSpec(symbol)
  }

  resolveFrontContract(family: string): Promise<ContractSpec> {
    return defaultResolveFrontContract(this, family)
  }

  // BondProviding by TreasuryBonds
  get yieldCompounding(): YieldCompounding { return this.bonds.yieldCompounding }
  fetchBonds() { return this.bonds.fetchBonds() }
  fetchBondPrices(symbols: readonly string[]) { return this.bonds.fetchBondPrices(symbols) }
  fetchBond(symbol: string) { return this.bonds.fetchBond(symbol) }
  fetchBondSchedule(symbol: string) { return this.bonds.fetchBondSchedule(symbol) }

  // OptionChainProviding by CboeOptions
  fetchOptionUnderlyings() { return this.options.fetchOptionUnderlyings() }
  fetchOptionChain(underlyingAsset: string) { return this.options.fetchOptionChain(underlyingAsset) }
  fetchUnderlyingPrice(symbol: string) { return this.options.fetchUnderlyingPrice(symbol) }
}
