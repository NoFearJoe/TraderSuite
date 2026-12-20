import { Temporal } from 'temporal-polyfill'
import { describe, expect, test } from 'vitest'
import { expectDec } from '../test/support'
import { CMEParsing } from './CME'
import type { CMEExpirationRule } from './CME'
import { EurexParsing, SGXParsing } from './EurexSGX'
import { compareExpirations, InstrumentSelection } from './ExchangeTypes'
import type { InstrumentSummary } from './ExchangeTypes'
import { day, expectExchangeError, expectInstant, notNull } from './testSupport'

const BERLIN = 'Europe/Berlin'
const SINGAPORE = 'Asia/Singapore'

function expectSortedByExpiration(contracts: InstrumentSummary[]) {
  const dates = contracts.map((it) => it.expiration).filter((it) => it != null)
  const sorted = [...dates].sort(compareExpirations)
  expect(dates.map(String)).toEqual(sorted.map(String))
}

function minExpiration(contracts: InstrumentSummary[]): Temporal.Instant {
  return notNull(contracts.map((it) => it.expiration).filter((it) => it != null).sort(compareExpirations)[0])
}

const allNotBefore = (contracts: InstrumentSummary[], ref: Temporal.Instant) =>
  contracts.every((it) => it.expiration == null || Temporal.Instant.compare(it.expiration, ref) >= 0)

describe('CMEParsingTest', () => {
  const ref = notNull(CMEParsing.parseExpDate('2026-01-01'))
  const contracts = CMEParsing.generateActiveContracts(ref)

  test('extractsProductCode', () => {
    const cases: Record<string, string> = {
      ESH26: 'ES', NQU26: 'NQ', CLZ25: 'CL', GCQ26: 'GC',
      '6EU26': '6E', RTYH26: 'RTY', ZBZ26: 'ZB', MESH26: 'MES',
    }
    for (const [symbol, code] of Object.entries(cases)) expect(CMEParsing.productCode(symbol)).toBe(code)
  })

  test('nullForUnrecognisedSymbol', () => {
    expect(CMEParsing.productCode('XX')).toBeNull()
    expect(CMEParsing.productCode('')).toBeNull()
  })

  test('buildsSpecFromDatabase', () => {
    const spec = CMEParsing.parseSpec('ESH26')
    expect(spec.symbol).toBe('ESH26')
    expectDec(spec.minStep, '0.25')
    expectDec(spec.stepPrice, '12.5')
    expectDec(spec.exchangeFeePerSide, '1.45')
    expectDec(spec.initialMargin, '15600')
  })

  test('unknownSymbolThrows', () => {
    expectExchangeError(() => CMEParsing.parseSpec('XYZH26'), 'instrumentNotFound')
  })

  test('parsesDates', () => {
    expect(CMEParsing.parseExpDate('2026-09-18')).not.toBeNull()
    expect(CMEParsing.parseExpDate('09/18/2026')).not.toBeNull()
    expectInstant(CMEParsing.parseExpDate('09/18/26'), CMEParsing.parseExpDate('09/18/2026'))
    expect(CMEParsing.parseExpDate('not-a-date')).toBeNull()
  })

  const expectExpiration = (iso: string, rule: CMEExpirationRule, monthCode: string) =>
    expectInstant(CMEParsing.expirationDate(rule, monthCode, 2026), CMEParsing.parseExpDate(iso))

  test('thirdFriday', () => {
    expectExpiration('2026-03-20', 'THIRD_FRIDAY', 'H')
    expectExpiration('2026-06-19', 'THIRD_FRIDAY', 'M')
  })

  /** Third Wednesday = March 18, minus 2 weekdays = March 16. */
  test('twoBeforeThirdWednesday', () => expectExpiration('2026-03-16', 'TWO_BEFORE_THIRD_WEDNESDAY', 'H'))

  /** Feb 25 is a Wednesday, minus 3 weekdays = Feb 20 (Friday). */
  test('thirdBeforeTwentyFifthPrior', () => expectExpiration('2026-02-20', 'THIRD_BEFORE_TWENTY_FIFTH_PRIOR', 'H'))

  /** A January contract's prior month is December of the PREVIOUS year: Dec 25, 2025 is a Thursday. */
  test('thirdBeforeTwentyFifthPriorCrossesTheYear', () =>
    expectExpiration('2025-12-22', 'THIRD_BEFORE_TWENTY_FIFTH_PRIOR', 'F'))

  /** March 1 is a Sunday: Feb 27 (Fri), Feb 26, Feb 25 (Wed). */
  test('threeBeforeFirstOfMonth', () => expectExpiration('2026-02-25', 'THREE_BEFORE_FIRST_OF_MONTH', 'H'))

  /** Aug 31, 2026 is a Monday: Mon 31, Fri 28, Thu 27. */
  test('thirdToLastWeekday', () => expectExpiration('2026-08-27', 'THIRD_TO_LAST_WEEKDAY', 'Q'))

  /** Mar 31, 2026 is a Tuesday; 7 weekdays back is Mar 20. */
  test('seventhBeforeLastWeekday', () => expectExpiration('2026-03-20', 'SEVENTH_BEFORE_LAST_WEEKDAY', 'H'))

  test('generatesContractsAllInTheFuture', () => {
    expect(contracts.length).toBeGreaterThan(0)
    expect(allNotBefore(contracts, ref)).toBe(true)
  })

  test('eachFamilyIsCovered', () => {
    expect(new Set(contracts.map((it) => it.family))).toEqual(new Set(CMEParsing.supportedCodes))
  })

  test('quarterlyProductsHave8Contracts', () => {
    const es = contracts.filter((it) => it.family === 'ES')
    expect(es.length).toBe(8)
    expect(es.every((it) => 'HMUZ'.includes(it.symbol[2]))).toBe(true)
  })

  test('monthlyProductsHave18Contracts', () => {
    expect(contracts.filter((it) => it.family === 'CL').length).toBe(18)
  })

  test('contractsAreSorted', () => expectSortedByExpiration(contracts))

  test('symbolFormat', () => {
    const symbol = notNull(contracts.find((it) => it.family === 'ES')).symbol
    expect(symbol.startsWith('ES')).toBe(true)
    expect(symbol.length).toBe(5) // ES + monthCode(1) + year(2)
  })

  test('displayNameCarriesMonthAndYear', () => {
    expect(notNull(contracts.find((it) => it.family === 'ES')).displayName).toBe("E-mini S&P 500 Mar '26")
  })

  test('frontContractIsTheEarliest', () => {
    const es = contracts.filter((it) => it.family === 'ES')
    const front = notNull(InstrumentSelection.frontContract(es, 'ES', ref))
    expectInstant(front.expiration, minExpiration(es))
  })
})

describe('EurexParsingTest', () => {
  const ref = day(BERLIN, 2026, 1, 1)
  const contracts = EurexParsing.generateActiveContracts(ref)

  test('extractsProductCode', () => {
    expect(EurexParsing.productCode('FESXH26')).toBe('FESX')
    expect(EurexParsing.productCode('FDAXM26')).toBe('FDAX')
    expect(EurexParsing.productCode('FDXSU26')).toBe('FDXS')
    expect(EurexParsing.productCode('FGBLZ26')).toBe('FGBL')
    // FGBM ends in "M" (a month code) — only ONE month letter is stripped.
    expect(EurexParsing.productCode('FGBMH26')).toBe('FGBM')
    expect(EurexParsing.productCode('FGBSZ25')).toBe('FGBS')
  })

  test('nullForUnrecognisedSymbol', () => {
    expect(EurexParsing.productCode('XX')).toBeNull()
    expect(EurexParsing.productCode('')).toBeNull()
  })

  test('buildsSpecFromDatabase', () => {
    const spec = EurexParsing.parseSpec('FESXH26')
    expect(spec.symbol).toBe('FESXH26')
    expectDec(spec.minStep, '1')
    expectDec(spec.stepPrice, '10')
    expectDec(spec.exchangeFeePerSide, '0.50')
    expectDec(spec.initialMargin, '3500')
  })

  test('unknownSymbolThrows', () => {
    expectExchangeError(() => EurexParsing.parseSpec('FXYZH26'), 'instrumentNotFound')
  })

  test('thirdFriday', () => {
    expectInstant(EurexParsing.expirationDate('THIRD_FRIDAY', 'H', 2026), day(BERLIN, 2026, 3, 20))
    expectInstant(EurexParsing.expirationDate('THIRD_FRIDAY', 'M', 2026), day(BERLIN, 2026, 6, 19))
  })

  /** The 10th is a Tuesday, minus 2 weekdays = March 6 (Friday). */
  test('twoBeforeTenth', () => {
    expectInstant(EurexParsing.expirationDate('TWO_BEFORE_TENTH', 'H', 2026), day(BERLIN, 2026, 3, 6))
  })

  /** Sep 10, 2026 is a Thursday, minus 2 weekdays = Sep 8. */
  test('twoBeforeTenthSeptember', () => {
    expectInstant(EurexParsing.expirationDate('TWO_BEFORE_TENTH', 'U', 2026), day(BERLIN, 2026, 9, 8))
  })

  /** Jun 10, 2028 is a Saturday: rolls to Mon Jun 12, then back over the weekend to Fri 9, Thu 8. */
  test('twoBeforeTenthRollsAWeekendForward', () => {
    expectInstant(EurexParsing.expirationDate('TWO_BEFORE_TENTH', 'M', 2028), day(BERLIN, 2028, 6, 8))
  })

  test('nonQuarterlyMonthHasNoExpiration', () => {
    expect(EurexParsing.expirationDate('THIRD_FRIDAY', 'F', 2026)).toBeNull()
  })

  test('generatesContractsAllInTheFuture', () => {
    expect(contracts.length).toBeGreaterThan(0)
    expect(allNotBefore(contracts, ref)).toBe(true)
  })

  test('eachFamilyIsCovered', () => {
    expect(new Set(contracts.map((it) => it.family))).toEqual(new Set(EurexParsing.supportedCodes))
  })

  test('eachProductGenerates8QuarterlyContracts', () => {
    const fesx = contracts.filter((it) => it.family === 'FESX')
    expect(fesx.length).toBe(8)
    expect(fesx.every((it) => 'HMUZ'.includes(it.symbol[4]))).toBe(true)
  })

  test('contractsAreSorted', () => expectSortedByExpiration(contracts))

  test('symbolsRoundTripThroughProductCode', () => {
    contracts.forEach((it) => expect(EurexParsing.productCode(it.symbol)).toBe(it.family))
  })

  test('frontContractIsTheEarliest', () => {
    const fesx = contracts.filter((it) => it.family === 'FESX')
    expectInstant(InstrumentSelection.frontContract(fesx, 'FESX', ref)?.expiration, minExpiration(fesx))
  })
})

describe('SGXParsingTest', () => {
  const ref = day(SINGAPORE, 2026, 1, 1)
  const contracts = SGXParsing.generateActiveContracts(ref)

  test('extractsProductCode', () => {
    expect(SGXParsing.productCode('CNF26')).toBe('CN')
    expect(SGXParsing.productCode('NKH26')).toBe('NK')
    expect(SGXParsing.productCode('NKM26')).toBe('NK')
    // FEF ends in "F" (a month code) — only ONE month letter is stripped.
    expect(SGXParsing.productCode('FEFF26')).toBe('FEF')
    expect(SGXParsing.productCode('FEFM26')).toBe('FEF')
  })

  test('nullForUnrecognisedSymbol', () => {
    expect(SGXParsing.productCode('X')).toBeNull()
    expect(SGXParsing.productCode('')).toBeNull()
  })

  test('buildsSpecFromDatabase', () => {
    const spec = SGXParsing.parseSpec('CNF26')
    expect(spec.symbol).toBe('CNF26')
    expectDec(spec.minStep, '2.5')
    expectDec(spec.stepPrice, '2.5')
    expectDec(spec.exchangeFeePerSide, '0.50')
    expectDec(spec.initialMargin, '1500')
  })

  test('unknownSymbolThrows', () => {
    expectExchangeError(() => SGXParsing.parseSpec('ZZF26'), 'instrumentNotFound')
  })

  /** Month ends Tue Mar 31 (last biz day); the second-last is Mon Mar 30. */
  test('secondLastBusinessDay', () => {
    expectInstant(SGXParsing.expirationDate('SECOND_LAST_BUSINESS_DAY', 'H', 2026), day(SINGAPORE, 2026, 3, 30))
  })

  test('lastBusinessDay', () => {
    expectInstant(SGXParsing.expirationDate('LAST_BUSINESS_DAY', 'H', 2026), day(SINGAPORE, 2026, 3, 31))
  })

  test('dayBeforeSecondFriday', () => {
    expectInstant(SGXParsing.expirationDate('DAY_BEFORE_SECOND_FRIDAY', 'H', 2026), day(SINGAPORE, 2026, 3, 12))
    expectInstant(SGXParsing.expirationDate('DAY_BEFORE_SECOND_FRIDAY', 'M', 2026), day(SINGAPORE, 2026, 6, 11))
  })

  test('generatesContractsAllInTheFuture', () => {
    expect(contracts.length).toBeGreaterThan(0)
    expect(allNotBefore(contracts, ref)).toBe(true)
  })

  test('eachFamilyIsCovered', () => {
    expect(new Set(contracts.map((it) => it.family))).toEqual(new Set(SGXParsing.supportedCodes))
  })

  test('contractCountsBySchedule', () => {
    expect(contracts.filter((it) => it.family === 'CN').length).toBe(12)
    expect(contracts.filter((it) => it.family === 'NK').length).toBe(8)
    expect(contracts.filter((it) => it.family === 'FEF').length).toBe(12)
    expect(contracts.filter((it) => it.family === 'NK').every((it) => 'HMUZ'.includes(it.symbol[2]))).toBe(true)
  })

  test('contractsAreSorted', () => expectSortedByExpiration(contracts))

  test('symbolsRoundTripThroughProductCode', () => {
    contracts.forEach((it) => expect(SGXParsing.productCode(it.symbol)).toBe(it.family))
  })

  test('frontContractIsTheEarliest', () => {
    const cn = contracts.filter((it) => it.family === 'CN')
    expectInstant(InstrumentSelection.frontContract(cn, 'CN', ref)?.expiration, minExpiration(cn))
  })
})
