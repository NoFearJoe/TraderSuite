import { Temporal } from 'temporal-polyfill'
import type { ContractSpec } from '../core/ContractSpec'
import type { YieldCompounding } from '../core/bonds/BondMath'
import type { BondProviding } from './Capabilities'
import { defaultResolveFrontContract, ExchangeID } from './ExchangeTypes'
import type { ExchangeAdapter, InstrumentSummary } from './ExchangeTypes'
import { ALL_MONTHS, byCode, DayOfWeek, FuturesCatalog, FuturesProduct, QUARTERLY_MONTHS } from './FuturesCatalog'
import { BundesbankClient, FIRDSClient, GermanBonds } from './GermanBonds'
import { FetchTransport } from './Http'
import type { HttpTransport } from './Http'

/**
 * Formula used to calculate the last trading day for a Eurex product.
 * - `THIRD_FRIDAY`: third Friday of the delivery month (equity index futures: FESX, FDAX, FDXS).
 * - `TWO_BEFORE_TENTH`: two exchange days before the 10th calendar day of the delivery month
 *   (fixed-income futures: FGBL, FGBM, FGBS). If the 10th is a weekend it rolls forward before
 *   subtracting.
 */
export const EUREX_EXPIRATION_RULES = ['THIRD_FRIDAY', 'TWO_BEFORE_TENTH'] as const
export type EurexExpirationRule = (typeof EUREX_EXPIRATION_RULES)[number]

const BERLIN = 'Europe/Berlin'

/** Quarterly, 8 contracts (~2 years). */
function eurexProduct(
  code: string,
  displayName: string,
  spec: { minStep: string; stepPrice: string; fee: string; margin: number; rule: EurexExpirationRule },
) {
  return new FuturesProduct({
    code,
    displayName,
    minStep: spec.minStep,
    stepPrice: spec.stepPrice,
    exchangeFeePerSide: spec.fee,
    defaultMargin: spec.margin,
    months: QUARTERLY_MONTHS,
    contractCount: 8,
    expirationRule: spec.rule,
  })
}

const eurexProducts = byCode<EurexExpirationRule>([
  eurexProduct('FESX', 'EURO STOXX 50', { minStep: '1.0', stepPrice: '10.0', fee: '0.50', margin: 3500, rule: 'THIRD_FRIDAY' }),
  eurexProduct('FDAX', 'DAX', { minStep: '1.0', stepPrice: '25.0', fee: '0.50', margin: 18000, rule: 'THIRD_FRIDAY' }),
  eurexProduct('FDXS', 'Mini-DAX', { minStep: '1.0', stepPrice: '5.0', fee: '0.30', margin: 3600, rule: 'THIRD_FRIDAY' }),
  eurexProduct('FGBL', 'Euro-Bund', { minStep: '0.01', stepPrice: '10.0', fee: '0.40', margin: 2400, rule: 'TWO_BEFORE_TENTH' }),
  eurexProduct('FGBM', 'Euro-Bobl', { minStep: '0.01', stepPrice: '10.0', fee: '0.40', margin: 1200, rule: 'TWO_BEFORE_TENTH' }),
  eurexProduct('FGBS', 'Euro-Schatz', { minStep: '0.005', stepPrice: '5.0', fee: '0.40', margin: 700, rule: 'TWO_BEFORE_TENTH' }),
])

/**
 * Eurex has no free per-contract margin API (margins are portfolio based, "Prisma"), so margins are
 * approximate static figures — good enough for sizing, refreshed by app updates rather than live
 * calls. All futures here are quarterly and EUR settled.
 */
export const EurexParsing = {
  products: eurexProducts,

  get supportedCodes(): string[] {
    return [...eurexProducts.keys()]
  },

  generateActiveContracts(now: Temporal.Instant): InstrumentSummary[] {
    return FuturesCatalog.generate({
      products: eurexProducts.values(),
      now,
      zone: BERLIN,
      scanMonths: 36,
      expiration: EurexParsing.expirationDate,
    })
  },

  productCode(symbol: string): string | null {
    return FuturesCatalog.productCode(symbol)
  },

  parseSpec(symbol: string): ContractSpec {
    return FuturesCatalog.spec(eurexProducts, symbol)
  },

  /** Null for a non-quarterly month code: Eurex lists none here. */
  expirationDate(rule: EurexExpirationRule, monthCode: string, year: number): Temporal.Instant | null {
    const month = FuturesCatalog.month(monthCode)
    if (month == null || !QUARTERLY_MONTHS.has(month)) return null
    const date =
      rule === 'THIRD_FRIDAY'
        ? FuturesCatalog.nthWeekday({ n: 3, weekday: DayOfWeek.FRIDAY, month, year })
        : FuturesCatalog.subtractWeekdays(FuturesCatalog.firstWeekdayOnOrAfter(10, month, year), 2)
    return date.toZonedDateTime({ timeZone: BERLIN }).toInstant()
  },
}

/**
 * Eurex (European derivatives: equity index + German yield curve), plus German federal bonds
 * attached to its exchange context (the app's "EU market"). Futures are fully offline: contracts
 * and specs come from the static `EurexParsing` catalogue.
 *
 * [baseUrls] override the FIRDS/Bundesbank bases (default: FIRDS through the proxy in a browser,
 * the real hosts elsewhere; the Bundesbank always direct).
 */
export class EurexAdapter implements ExchangeAdapter, BondProviding {
  readonly exchangeID: ExchangeID = ExchangeID.EUREX
  private readonly bonds: GermanBonds

  constructor(
    transport: HttpTransport = FetchTransport.shared,
    baseUrls: { firds?: string; bundesbank?: string } = {},
  ) {
    this.bonds = new GermanBonds(new FIRDSClient(transport, baseUrls.firds), new BundesbankClient(transport, baseUrls.bundesbank))
  }

  async fetchInstruments(): Promise<InstrumentSummary[]> {
    return EurexParsing.generateActiveContracts(Temporal.Now.instant())
  }

  async fetchSpec(symbol: string): Promise<ContractSpec> {
    return EurexParsing.parseSpec(symbol)
  }

  resolveFrontContract(family: string): Promise<ContractSpec> {
    return defaultResolveFrontContract(this, family)
  }

  // BondProviding by GermanBonds
  get yieldCompounding(): YieldCompounding { return this.bonds.yieldCompounding }
  fetchBonds() { return this.bonds.fetchBonds() }
  fetchBondPrices(symbols: readonly string[]) { return this.bonds.fetchBondPrices(symbols) }
  fetchBond(symbol: string) { return this.bonds.fetchBond(symbol) }
  fetchBondSchedule(symbol: string) { return this.bonds.fetchBondSchedule(symbol) }
}

/**
 * Formula for the last trading day of an SGX product.
 * - `SECOND_LAST_BUSINESS_DAY`: second-last business day of the contract month (FTSE China A50).
 * - `LAST_BUSINESS_DAY`: last business day of the contract month (Iron Ore 62% Fe).
 * - `DAY_BEFORE_SECOND_FRIDAY`: the day before the second Friday of the contract month (Nikkei 225,
 *   whose Special Quotation is fixed on the second Friday).
 */
export const SGX_EXPIRATION_RULES = ['SECOND_LAST_BUSINESS_DAY', 'LAST_BUSINESS_DAY', 'DAY_BEFORE_SECOND_FRIDAY'] as const
export type SGXExpirationRule = (typeof SGX_EXPIRATION_RULES)[number]

const SINGAPORE = 'Asia/Singapore'

const sgxProducts = byCode<SGXExpirationRule>([
  // FTSE China A50: US$1 × index, tick 2.5 pts -> US$2.50/tick.
  new FuturesProduct({
    code: 'CN', displayName: 'FTSE China A50', minStep: '2.5', stepPrice: '2.5', exchangeFeePerSide: '0.50',
    defaultMargin: 1500, months: ALL_MONTHS, contractCount: 12, expirationRule: 'SECOND_LAST_BUSINESS_DAY',
  }),
  // USD Nikkei 225: US$5 × index, tick 5 pts -> US$25/tick.
  new FuturesProduct({
    code: 'NK', displayName: 'USD Nikkei 225', minStep: '5.0', stepPrice: '25.0', exchangeFeePerSide: '0.50',
    defaultMargin: 11000, months: QUARTERLY_MONTHS, contractCount: 8, expirationRule: 'DAY_BEFORE_SECOND_FRIDAY',
  }),
  // Iron Ore 62% Fe: 100 dmt, US$0.01/dmt tick -> US$1.00/tick.
  new FuturesProduct({
    code: 'FEF', displayName: 'Iron Ore 62% Fe', minStep: '0.01', stepPrice: '1.0', exchangeFeePerSide: '0.50',
    defaultMargin: 1500, months: ALL_MONTHS, contractCount: 12, expirationRule: 'LAST_BUSINESS_DAY',
  }),
])

/**
 * SGX has no free per-contract margin API, so margins and numeric specs are approximate static
 * figures. All products are USD settled.
 *
 * IMPORTANT: the multipliers / margins below are best-effort approximations and MUST be reconciled
 * against the official SGX contract specifications before release — `stepPrice` in particular feeds
 * position sizing directly.
 */
export const SGXParsing = {
  products: sgxProducts,

  get supportedCodes(): string[] {
    return [...sgxProducts.keys()]
  },

  generateActiveContracts(now: Temporal.Instant): InstrumentSummary[] {
    return FuturesCatalog.generate({
      products: sgxProducts.values(),
      now,
      zone: SINGAPORE,
      scanMonths: 48,
      expiration: SGXParsing.expirationDate,
    })
  },

  productCode(symbol: string): string | null {
    return FuturesCatalog.productCode(symbol)
  },

  parseSpec(symbol: string): ContractSpec {
    return FuturesCatalog.spec(sgxProducts, symbol)
  },

  expirationDate(rule: SGXExpirationRule, monthCode: string, year: number): Temporal.Instant | null {
    const month = FuturesCatalog.month(monthCode)
    if (month == null) return null
    let date: Temporal.PlainDate
    switch (rule) {
      case 'LAST_BUSINESS_DAY':
        date = FuturesCatalog.nthToLastWeekday(1, month, year)
        break
      case 'SECOND_LAST_BUSINESS_DAY':
        date = FuturesCatalog.nthToLastWeekday(2, month, year)
        break
      case 'DAY_BEFORE_SECOND_FRIDAY':
        date = FuturesCatalog.nthWeekday({ n: 2, weekday: DayOfWeek.FRIDAY, month, year }).subtract({ days: 1 })
        break
    }
    return date.toZonedDateTime({ timeZone: SINGAPORE }).toInstant()
  },
}

/**
 * SGX (FTSE China A50, USD Nikkei 225, Iron Ore 62% Fe). Fully offline: contracts and specs come
 * from the static `SGXParsing` catalogue.
 */
export class SGXAdapter implements ExchangeAdapter {
  readonly exchangeID: ExchangeID = ExchangeID.SGX

  async fetchInstruments(): Promise<InstrumentSummary[]> {
    return SGXParsing.generateActiveContracts(Temporal.Now.instant())
  }

  async fetchSpec(symbol: string): Promise<ContractSpec> {
    return SGXParsing.parseSpec(symbol)
  }

  resolveFrontContract(family: string): Promise<ContractSpec> {
    return defaultResolveFrontContract(this, family)
  }
}
