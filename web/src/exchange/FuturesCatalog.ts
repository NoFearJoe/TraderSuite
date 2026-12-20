import { Temporal } from 'temporal-polyfill'
import type { ContractSpec } from '../core/ContractSpec'
import { Decimal } from '../core/decimal'
import { compareExpirations, ExchangeError } from './ExchangeTypes'
import type { InstrumentSummary } from './ExchangeTypes'

/** `java.time.DayOfWeek` as ISO numbers, matching `Temporal.PlainDate.dayOfWeek`. */
export const DayOfWeek = {
  MONDAY: 1,
  TUESDAY: 2,
  WEDNESDAY: 3,
  THURSDAY: 4,
  FRIDAY: 5,
  SATURDAY: 6,
  SUNDAY: 7,
} as const
export type DayOfWeek = (typeof DayOfWeek)[keyof typeof DayOfWeek]

/**
 * One product of an exchange whose contract list is generated locally from a static catalogue
 * (CME, Eurex, SGX). [R] is the exchange's own expiration rule.
 */
export class FuturesProduct<R> {
  readonly code: string
  readonly displayName: string
  readonly minStep: Decimal
  readonly stepPrice: Decimal
  readonly exchangeFeePerSide: Decimal
  /** Approximate initial margin in the exchange currency; static, refreshed by app updates. */
  readonly defaultMargin: Decimal
  /** Calendar months (1-12) that have active contracts. */
  readonly months: ReadonlySet<number>
  /** How many upcoming contracts to generate. */
  readonly contractCount: number
  readonly expirationRule: R

  constructor(args: {
    code: string
    displayName: string
    minStep: string
    stepPrice: string
    exchangeFeePerSide: string
    defaultMargin: number
    months: ReadonlySet<number>
    contractCount: number
    expirationRule: R
  }) {
    this.code = args.code
    this.displayName = args.displayName
    this.minStep = new Decimal(args.minStep)
    this.stepPrice = new Decimal(args.stepPrice)
    this.exchangeFeePerSide = new Decimal(args.exchangeFeePerSide)
    this.defaultMargin = new Decimal(args.defaultMargin)
    this.months = args.months
    this.contractCount = args.contractCount
    this.expirationRule = args.expirationRule
  }
}

export const QUARTERLY_MONTHS: ReadonlySet<number> = new Set([3, 6, 9, 12])
export const ALL_MONTHS: ReadonlySet<number> = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])

const MONTH_CODES = 'FGHJKMNQUVXZ'
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const isDigit = (c: string) => c >= '0' && c <= '9'

/** Kotlin `Map.associateBy { it.code }`. */
export function byCode<R>(products: FuturesProduct<R>[]): ReadonlyMap<string, FuturesProduct<R>> {
  return new Map(products.map((it) => [it.code, it]))
}

/**
 * What the catalogue-based exchanges share. Symbols are product code + CFTC month code + 2-digit
 * year, e.g. "ESH26". All date rules approximate exchange holidays as weekends only.
 */
export const FuturesCatalog = {
  monthCode(month: number): string {
    return MONTH_CODES[month - 1]
  },

  /** The month (1-12) of a CFTC month code; null if it isn't one. */
  month(monthCode: string): number | null {
    if (monthCode.length !== 1) return null
    const index = MONTH_CODES.indexOf(monthCode)
    return index >= 0 ? index + 1 : null
  },

  /**
   * Extracts the product code from a full symbol, e.g. "ESH26" -> "ES". Scans from the right:
   * strips the year digits, then exactly ONE month letter ("FEFF26" -> "FEF").
   */
  productCode(symbol: string): string | null {
    const upper = symbol.toUpperCase()
    if (upper.length < 3) return null
    let index = upper.length - 1
    while (index > 0 && isDigit(upper[index])) index -= 1
    if (index === 0 || !MONTH_CODES.includes(upper[index])) return null
    return upper.substring(0, index)
  },

  /** Builds a `ContractSpec` from the catalogue. */
  spec<R>(products: ReadonlyMap<string, FuturesProduct<R>>, symbol: string): ContractSpec {
    const code = FuturesCatalog.productCode(symbol)
    const product = code != null ? products.get(code) : undefined
    if (product == null) throw ExchangeError.instrumentNotFound(symbol)
    return {
      symbol,
      minStep: product.minStep,
      stepPrice: product.stepPrice,
      initialMargin: product.defaultMargin,
      exchangeFeePerSide: product.exchangeFeePerSide,
    }
  },

  /** All products' upcoming contracts without any network call, nearest expiration first. */
  generate<R>(args: {
    products: Iterable<FuturesProduct<R>>
    now: Temporal.Instant
    zone: string
    scanMonths: number
    expiration: (rule: R, monthCode: string, year: number) => Temporal.Instant | null
  }): InstrumentSummary[] {
    const result: InstrumentSummary[] = []
    for (const product of args.products) result.push(...upcoming(product, args))
    // Stable, as Kotlin's sortedBy.
    return result.sort((a, b) => compareExpirations(a.expiration, b.expiration))
  },

  // Weekday math

  isWeekday(date: Temporal.PlainDate): boolean {
    return date.dayOfWeek !== DayOfWeek.SATURDAY && date.dayOfWeek !== DayOfWeek.SUNDAY
  },

  /** The [n]th (1-based) occurrence of [weekday] in a month. */
  nthWeekday(args: { n: number; weekday: DayOfWeek; month: number; year: number }): Temporal.PlainDate {
    const first = Temporal.PlainDate.from({ year: args.year, month: args.month, day: 1 })
    const offset = (args.weekday - first.dayOfWeek + 7) % 7
    return first.add({ days: offset + (args.n - 1) * 7 })
  },

  /** The [n]th-to-last weekday of a month: [n] = 1 is the last business day. */
  nthToLastWeekday(n: number, month: number, year: number): Temporal.PlainDate {
    const first = Temporal.PlainDate.from({ year, month, day: 1 })
    let day = first.with({ day: first.daysInMonth })
    let count = 0
    for (;;) {
      if (FuturesCatalog.isWeekday(day)) {
        count += 1
        if (count === n) return day
      }
      day = day.subtract({ days: 1 })
    }
  },

  /** The first weekday on or after [day] of the month (rolls a weekend forward). */
  firstWeekdayOnOrAfter(day: number, month: number, year: number): Temporal.PlainDate {
    let date = Temporal.PlainDate.from({ year, month, day }, { overflow: 'reject' })
    while (!FuturesCatalog.isWeekday(date)) date = date.add({ days: 1 })
    return date
  },

  subtractWeekdays(date: Temporal.PlainDate, count: number): Temporal.PlainDate {
    let remaining = count
    let current = date
    while (remaining > 0) {
      current = current.subtract({ days: 1 })
      if (FuturesCatalog.isWeekday(current)) remaining -= 1
    }
    return current
  },
}

function upcoming<R>(
  product: FuturesProduct<R>,
  args: {
    now: Temporal.Instant
    zone: string
    scanMonths: number
    expiration: (rule: R, monthCode: string, year: number) => Temporal.Instant | null
  },
): InstrumentSummary[] {
  const today = args.now.toZonedDateTimeISO(args.zone)
  let month = today.month
  let year = today.year
  const result: InstrumentSummary[] = []
  for (let i = 0; i < args.scanMonths; i++) {
    if (result.length < product.contractCount && product.months.has(month)) {
      const code = FuturesCatalog.monthCode(month)
      const expires = args.expiration(product.expirationRule, code, year)
      if (expires != null && Temporal.Instant.compare(expires, args.now) >= 0) {
        const shortYear = String(year % 100).padStart(2, '0')
        result.push({
          symbol: product.code + code + shortYear,
          family: product.code,
          displayName: `${product.displayName} ${MONTH_NAMES[month - 1]} '${shortYear}`,
          isPerpetual: false,
          expiration: expires,
        })
      }
    }
    month += 1
    if (month > 12) {
      month = 1
      year += 1
    }
  }
  return result
}
