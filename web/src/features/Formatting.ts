import { Temporal } from 'temporal-polyfill'
import { Decimal, ZERO } from '../core/decimal'

/**
 * Number and date display, ported from Android `Formatting.kt`. The locale is the UI language
 * ([setFormattingLocale], called by the strings provider); grouping is a plain space in every language,
 * as in the apps, and the decimal separator follows the locale.
 */
let currentLocale = 'en'

export function setFormattingLocale(locale: string): void {
  currentLocale = locale
}

export function formattingLocale(): string {
  return currentLocale
}

const separators = new Map<string, string>()
function decimalSeparator(locale: string): string {
  let separator = separators.get(locale)
  if (separator == null) {
    separator = new Intl.NumberFormat(locale).formatToParts(1.5).find((p) => p.type === 'decimal')?.value ?? '.'
    separators.set(locale, separator)
  }
  return separator
}

/**
 * Parse a user-typed number, tolerating a comma decimal separator (RU keyboards) and grouping
 * spaces, including the non-breaking ones a formatter emits. Null for blank or malformed.
 */
export function parseDecimal(text: string): Decimal | null {
  const cleaned = text.replace(/\s/g, '').replace(',', '.')
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(cleaned)) return null
  return new Decimal(cleaned)
}

/** Grouped by spaces, at most [maxFractionDigits] decimals (HALF_EVEN), no trailing zeros. */
function formatNumber(value: Decimal, maxFractionDigits: number, locale: string): string {
  let rounded = value.toDecimalPlaces(maxFractionDigits, Decimal.ROUND_HALF_EVEN)
  // A value too small to show is plain zero: a solver's -0.0000001 must not read as "-0".
  if (rounded.isZero()) rounded = ZERO
  const negative = rounded.isNegative()
  const [whole, fraction] = rounded.abs().toFixed().split('.')
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
  const body = fraction ? `${grouped}${decimalSeparator(locale)}${fraction}` : grouped
  return negative ? `-${body}` : body
}

/** Money for display: grouped, at most two fractional digits, with the currency code if any. */
export function formatMoney(amount: Decimal, currencyCode: string, locale = currentLocale): string {
  const number = formatNumber(amount, 2, locale)
  return currencyCode ? `${number} ${currencyCode}` : number
}

/** A plain number for display: grouped, at most two fractional digits. */
export function formatDecimal(value: Decimal, locale = currentLocale): string {
  return formatNumber(value, 2, locale)
}

/** The number of decimals a value has once trailing zeros are stripped (BigDecimal's stripped scale). */
export function significantScale(value: Decimal): number {
  return value.decimalPlaces()
}

/**
 * A price of a contract: up to as many decimals as the contract's tick has, at least two allowed,
 * since FX futures trade far below two decimals (the 6J tick is 0.0000005).
 */
export function formatPrice(value: Decimal, tick: Decimal, locale = currentLocale): string {
  return formatNumber(value, Math.min(Math.max(significantScale(tick), 2), 10), locale)
}

/** A strike or a sum on one: as many decimals as it has (FX strikes like 1.125), at least two allowed. */
export function formatStrike(value: Decimal, locale = currentLocale): string {
  return formatPrice(value, value, locale)
}

/** "+2 970 RUB"; zero and negative values carry only their own sign. */
export function formatSignedMoney(amount: Decimal, currencyCode: string, locale = currentLocale): string {
  return (amount.gt(0) ? '+' : '') + formatMoney(amount, currencyCode, locale)
}

export function formatSignedDecimal(value: Decimal, locale = currentLocale): string {
  return (value.gt(0) ? '+' : '') + formatDecimal(value, locale)
}

/** A percent for display from a fraction: 0.0192 -> "1,92 %". */
export function formatPercentOfFraction(fraction: Decimal, locale = currentLocale): string {
  return `${formatDecimal(fraction.times(100), locale)} %`
}

/**
 * A date for display. A futures expiration passes its exchange's zone: it is a midnight there, and in
 * Moscow time SGX's would read as the day before. Other dates keep Moscow as the default.
 */
export function formatDate(date: Temporal.Instant, zone = 'Europe/Moscow', locale = currentLocale): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: zone }).format(date.epochMilliseconds)
}

/** A calendar date (no zone involved), medium style. */
export function formatPlainDate(date: Temporal.PlainDate, locale = currentLocale): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' })
    .format(Date.UTC(date.year, date.month - 1, date.day))
}

/** Two calendar dates as one span, e.g. "16–22 нояб. 2026 г." (the month and year once where shared). */
export function formatPlainDateRange(from: Temporal.PlainDate, to: Temporal.PlainDate, locale = currentLocale): string {
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
    .formatRange(Date.UTC(from.year, from.month - 1, from.day), Date.UTC(to.year, to.month - 1, to.day))
}

/** Month section header for payment calendars, e.g. "август 2026" (the standalone month name). */
export function formatMonthYear(month: Temporal.PlainYearMonth, locale = currentLocale): string {
  const at = Date.UTC(month.year, month.month - 1, 1)
  const name = new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(at)
  return `${name} ${month.year}`
}

/** Order-of-magnitude scale for compact money labels. */
export type CompactScale = 'NONE' | 'THOUSAND' | 'MILLION'

/** Pure scaling: 354 -> (354, NONE), 12 500 -> (12.5, THOUSAND), 3 400 000 -> (3.4, MILLION). */
export function compactScaled(value: Decimal): [Decimal, CompactScale] {
  const magnitude = value.abs()
  if (magnitude.lt(1_000)) return [value, 'NONE']
  if (magnitude.lt(1_000_000)) return [value.div(1_000), 'THOUSAND']
  return [value.div(1_000_000), 'MILLION']
}

/** The compact number alone, one decimal at most; the caller adds the localized K/M suffix. */
export function formatCompactNumber(value: Decimal, locale = currentLocale): string {
  return formatNumber(value, 1, locale)
}
