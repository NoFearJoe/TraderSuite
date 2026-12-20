import { Temporal } from 'temporal-polyfill'
import { d } from '../core/decimal'
import {
  compactScaled, formatDate, formatDecimal, formatMoney, formatMonthYear, formatPrice, formatSignedMoney,
  formatSignedDecimal, formatStrike, parseDecimal,
} from './Formatting'

describe('Formatting', () => {
  it('parses commas and grouping spaces', () => {
    expect(parseDecimal('1 234,5')?.toString()).toBe('1234.5')
    expect(parseDecimal('1 000')?.toString()).toBe('1000')
    expect(parseDecimal('')).toBeNull()
    expect(parseDecimal('1.2.3')).toBeNull()
    expect(parseDecimal('abc')).toBeNull()
  })

  it('formats money grouped with at most two decimals', () => {
    expect(formatMoney(d('1104000'), 'RUB', 'ru')).toBe('1 104 000 RUB')
    expect(formatMoney(d('9612.345'), 'USD', 'en')).toBe('9 612.34 USD')
    expect(formatDecimal(d('1.50'), 'ru')).toBe('1,5')
    expect(formatDecimal(d('-0.0000001'), 'en')).toBe('0')
    expect(formatSignedMoney(d('2970'), 'RUB', 'ru')).toBe('+2 970 RUB')
    expect(formatSignedMoney(d('0'), 'RUB', 'ru')).toBe('0 RUB')
  })

  it('formats prices to the tick and strikes to their own decimals', () => {
    expect(formatPrice(d('0.0065125'), d('0.0000005'), 'en')).toBe('0.0065125')
    expect(formatPrice(d('92000.123'), d('1'), 'en')).toBe('92 000.12')
    expect(formatStrike(d('1.195'), 'en')).toBe('1.195')
    expect(formatStrike(d('305'), 'en')).toBe('305')
  })

  it('reads a date in the given zone', () => {
    // An SGX expiration: midnight in Singapore is the previous day in Moscow.
    const sgxMidnight = Temporal.ZonedDateTime.from('2026-12-30T00:00[Asia/Singapore]').toInstant()
    expect(formatDate(sgxMidnight, 'Asia/Singapore', 'en')).toBe('Dec 30, 2026')
    expect(formatDate(sgxMidnight, 'Europe/Moscow', 'en')).toBe('Dec 29, 2026')
  })

  it('names the standalone month', () => {
    expect(formatMonthYear(Temporal.PlainYearMonth.from('2026-08'), 'ru')).toBe('август 2026')
  })

  it('scales compact values', () => {
    expect(compactScaled(d(354))).toEqual([d(354), 'NONE'])
    expect(compactScaled(d(12500))[0].toString()).toBe('12.5')
    expect(compactScaled(d(3400000))[1]).toBe('MILLION')
  })
})

// Ported from Android PureLogicTest.ParsingAndFormattingTest.
describe('Formatting (Android parity)', () => {
  it('parses commas and grouping spaces', () => {
    expect(parseDecimal('1 000 000')?.toString()).toBe('1000000')
    expect(parseDecimal('100,5')?.toString()).toBe('100.5')
    expect(parseDecimal(' 85 000 ,5 ')?.toString()).toBe('85000.5')
    expect(parseDecimal('   ')).toBeNull()
    expect(parseDecimal('12abc')).toBeNull()
  })
  it('parses back what it formats', () => {
    expect(parseDecimal(formatDecimal(d('1234567.89'), 'ru'))?.toString()).toBe('1234567.89')
  })
  it('groups money with at most two decimals', () => {
    expect(formatMoney(d('1000000'), 'RUB', 'en')).toBe('1 000 000 RUB')
    expect(formatMoney(d('1234.5678'), 'USD', 'en')).toBe('1 234.57 USD')
    expect(formatMoney(d('100.00'), '', 'en')).toBe('100')
    expect(formatDecimal(d('1234.5'), 'ru')).toBe('1 234,5')
  })
  it('drops the sign of a value that rounds to zero', () => {
    expect(formatDecimal(d('-0.0000001'), 'ru')).toBe('0')
    expect(formatMoney(d('-0.001'), 'RUB', 'ru')).toBe('0 RUB')
    expect(formatDecimal(d('-0.01'), 'ru')).toBe('-0,01')
    expect(formatPrice(d('-0.0000005'), d('0.0000005'), 'ru')).toBe('-0,0000005')
  })
  it('shows as many price decimals as the tick has', () => {
    expect(formatPrice(d('0.0000005'), d('0.0000005'), 'en')).toBe('0.0000005')
    expect(formatPrice(d('0.0065005'), d('0.0000005'), 'en')).toBe('0.0065005')
    expect(formatPrice(d('1.08550'), d('0.00005'), 'en')).toBe('1.0855')
    expect(formatPrice(d('85000.0'), d('1'), 'en')).toBe('85 000')
    expect(formatPrice(d('79500.5'), d('1'), 'en')).toBe('79 500.5')
    expect(formatPrice(d('2942500').div(37), d('1'), 'en')).toBe('79 527.03')
  })
  it('reads dates in the given zone', () => {
    const sgx = Temporal.PlainDate.from('2026-03-12').toZonedDateTime('Asia/Singapore').toInstant()
    expect(formatDate(sgx, 'Asia/Singapore', 'en')).toBe('Mar 12, 2026')
    expect(formatDate(sgx, undefined, 'en')).toBe('Mar 11, 2026')
    const maturity = Temporal.PlainDate.from('2036-05-15').toZonedDateTime('America/New_York').toInstant()
    expect(formatDate(maturity, undefined, 'en')).toBe('May 15, 2036')
  })
  it('signs only positives', () => {
    expect(formatSignedMoney(d('-1530'), 'RUB', 'en')).toBe('-1 530 RUB')
    expect(formatSignedDecimal(d('1.9412'), 'en')).toBe('+1.94')
  })
})
