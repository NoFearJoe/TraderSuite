import { Temporal } from 'temporal-polyfill'
import { describe, expect, test } from 'vitest'
import { over } from '../core/decimal'
import type { Decimal } from '../core/decimal'
import { d, expectDec } from '../test/support'
import { decodeFIRDSBondDocs, GermanBondParsing } from './GermanBonds'
import type { FIRDSBondDoc } from './GermanBonds'
import { expectInstant, expectInstants, notNull } from './testSupport'
import { TreasuryParsing } from './Treasury'
import type { TDSecurityRecord } from './Treasury'

describe('TreasuryParsingTest', () => {
  const record = ({
    cusip = '91282CQQ7',
    type = 'Note',
    rate = '4.375000' as string | null,
    maturity = '2036-05-15T00:00:00' as string | null,
    dated = '2026-05-15T00:00:00' as string | null,
    issue = '2026-05-15T00:00:00' as string | null,
    tips = 'No',
  } = {}): TDSecurityRecord => ({
    cusip,
    securityType: type,
    interestRate: rate,
    maturityDate: maturity,
    datedDate: dated,
    issueDate: issue,
    tips,
  })

  const date = (s: string): Temporal.Instant => notNull(TreasuryParsing.parseDate(s))
  const now = date('2026-08-15T00:00:00')

  test('reopeningsDedupeByCusipAndMaturedAndTipsDrop', () => {
    const records = [
      record({ issue: '2026-05-15T00:00:00' }),
      record({ issue: '2026-07-15T00:00:00' }), // reopening, newer
      record({ cusip: 'MATURED', maturity: '2026-05-15T00:00:00' }), // in the past
      record({ cusip: 'LINKER', tips: 'Yes' }), // inflation-linked
      record({ cusip: 'NORATE', rate: '' }), // no fixed coupon
      record({
        cusip: '912810TX1', type: 'Bond', rate: '4.750000',
        maturity: '2054-11-15T00:00:00', dated: '2024-11-15T00:00:00', issue: '2024-11-15T00:00:00',
      }),
    ]
    // Maturity ascending.
    expect(TreasuryParsing.summaries(records, now).map((it) => it.symbol)).toEqual(['91282CQQ7', '912810TX1'])
  })

  test('aNoteMapsToASemiannualGovernmentBondOnFace100Usd', () => {
    const summaries = TreasuryParsing.summaries([record()], now)
    expect(summaries.length).toBe(1)
    const summary = summaries[0]
    expect(summary.displayName).toBe('T-Note 4.375% · 05/2036')
    expectDec(summary.faceValue, '100')
    expect(summary.currencyCode).toBe('USD')
    expectDec(summary.couponPercent, '4.375')
    expectDec(summary.couponValue, '2.1875')
    expect(summary.couponPeriodDays).toBe(182)
    expect(summary.category).toBe('GOVERNMENT')
    expect(summary.listingLevel).toBeNull()
    expect(summary.isin).toBeNull()
    expectInstant(summary.nextCouponDate, date('2026-11-15T00:00:00'))
    expect(summary.offerDate).toBeNull()
  })

  test('scheduleIs20SemiannualCouponsPlusPrincipal', () => {
    const schedule = TreasuryParsing.schedule(date('2036-05-15T00:00:00'), date('2026-05-15T00:00:00'), d('4.375'))
    const coupons = schedule.flows.filter((it) => it.kind === 'COUPON')
    const principal = schedule.flows.filter((it) => it.kind === 'PRINCIPAL')
    expect(coupons.length).toBe(20)
    expectInstant(coupons[0].date, date('2026-11-15T00:00:00'))
    expectInstant(coupons[coupons.length - 1].date, date('2036-05-15T00:00:00'))
    coupons.forEach((it) => expectDec(it.amount, '2.1875'))
    expect(principal.length).toBe(1)
    expectDec(principal[0].amount, '100')
    expectInstant(principal[0].date, date('2036-05-15T00:00:00'))
    expect(schedule.hasUndeterminedCoupons).toBe(false)
  })

  test('aMonthEndMaturityPaysOnMonthEndsWithoutDrifting', () => {
    const coupons = (maturity: string, dated: string) =>
      TreasuryParsing.schedule(date(`${maturity}T00:00:00`), date(`${dated}T00:00:00`), d('4'))
        .flows.filter((it) => it.kind === 'COUPON')
        .map((it) => it.date)
    const dates = (...days: string[]) => days.map((it) => date(`${it}T00:00:00`))

    expectInstants(coupons('2028-08-31', '2026-08-31'), dates('2027-02-28', '2027-08-31', '2028-02-29', '2028-08-31'))
    expectInstants(coupons('2028-04-30', '2026-04-30'), dates('2026-10-31', '2027-04-30', '2027-10-31', '2028-04-30'))
    // A short month's last day is a month end too.
    expectInstants(coupons('2027-02-28', '2026-02-28'), dates('2026-08-31', '2027-02-28'))
  })

  test('aNonMonthEndDaySurvivesAShortMonthInsteadOfStickingToIt', () => {
    const coupons = TreasuryParsing.schedule(date('2028-08-30T00:00:00'), date('2027-08-30T00:00:00'), d('4'))
      .flows.filter((it) => it.kind === 'COUPON')
      .map((it) => it.date)
    expectInstants(coupons, [date('2028-02-29T00:00:00'), date('2028-08-30T00:00:00')])
  })

  /** Period 2027-04-30 -> 2027-10-31 is 184 days; 31 elapsed by May 31. */
  test('accruedInterestRunsOverTheRealMonthEndPeriod', () => {
    const note = record({ maturity: '2028-04-30T00:00:00', dated: '2026-04-30T00:00:00' })
    const summaries = TreasuryParsing.summaries([note], date('2027-05-31T00:00:00'))
    expect(summaries.length).toBe(1)
    expectDec(summaries[0].accruedInterest, over(d('2.1875').times(d('31')), d('184')))
  })

  /** 2026-05-15 -> 2026-11-15 is 184 days; 92 elapsed by Aug 15: half of the 2.1875 coupon. */
  test('accruedInterestIsTheElapsedFractionOfTheRunningCoupon', () => {
    const summaries = TreasuryParsing.summaries([record()], now)
    expect(summaries.length).toBe(1)
    expectDec(summaries[0].accruedInterest, '1.09375')
  })

  /** The period crosses both DST transitions; whole calendar days keep the fraction exact. */
  test('accruedInterestCountsCalendarDaysAcrossDst', () => {
    const summaries = TreasuryParsing.summaries([record()], date('2026-11-14T00:00:00'))
    expect(summaries.length).toBe(1)
    // 183 of 184 days into the 2026-05-15 -> 2026-11-15 coupon.
    expectDec(summaries[0].accruedInterest, over(d('2.1875').times(d('183')), d('184')))
  })
})

describe('GermanBondParsingTest', () => {
  const doc = ({
    isin = 'DE0001102341' as string | null,
    name = 'DBR 2 1/2 08/15/46' as string | null,
    maturity = '2046-08-15T00:00:00Z' as string | null,
    rate = d('2.5') as Decimal | null,
    published = '2026-07-01T00:00:00.000Z' as string | null,
  } = {}): FIRDSBondDoc => ({ isin, fullName: name, maturityDate: maturity, fixedRate: rate, publicationDate: published })

  const date = (s: string): Temporal.Instant => notNull(GermanBondParsing.parseDate(s))
  const now = date('2026-07-07T00:00:00Z')

  test('venueDuplicatesDedupeAndStripsLinkersAndBillsDrop', () => {
    const docs = [
      doc({ published: '2026-06-01T00:00:00.000Z' }),
      doc({ name: 'BUND DEUTSCHLAN/ DBR 2.5', published: '2026-07-01T00:00:00.000Z' }),
      doc({ isin: 'MATURED', maturity: '2026-01-01T00:00:00Z' }),
      doc({ isin: 'STRIP1', name: 'DBRR 0 08/15/46 BOND' }),
      doc({ isin: 'STRIP2', name: 'Bundesrep.Deutschland Anl.v.24 (15.08.54)o.Zinssch.' }),
      doc({ isin: 'STRIP3', name: 'Bundesrep.Deutschland Kupons per 15.5.2047' }),
      doc({ isin: 'LINKER', name: 'DBRi 0.1 04/15/33' }),
      doc({ isin: 'BILL', name: 'BUBILL 15.10.26' }),
      doc({ isin: 'BILL2', name: 'Bundesrep.Deutschland Unv.Schatz.A.25/08 f.15.07.26' }),
      doc({ isin: 'DE000BU22064', name: 'BKO 2.7 09/26', maturity: '2026-09-10T00:00:00Z', rate: d('2.7') }),
    ]
    // Maturity ascending.
    expect(GermanBondParsing.summaries(docs, now).map((it) => it.symbol)).toEqual(['DE000BU22064', 'DE0001102341'])
  })

  /** Names and rates as the live feed carries them (2026-11-04). */
  test('onlyPlainFederalBondsPassJudgedByNameAndCoupon', () => {
    const plain: [string, string][] = [
      ['DBR 2.500 15/08/46', '2.5'], ['DBR 0 15/08/30 G', '0'], ['OBL 0 16/04/27 #185', '0'],
      ['BKO 3 12/13/28', '3'], ['DBR 3.4 05/15/47 BOND', '3.4'],
      ['Bund 41', '2.6'], ['Bundesrep.Deutschland Bundesobl.Ser.187 v.2022(27)', '1.3'],
    ]
    plain.forEach(([name, rate]) => expect(GermanBondParsing.isPlainFederalBond(name, d(rate)), name).toBe(true))
    const others: [string, string][] = [
      ['DEGV  IO Str 01/04/27', '0'], ['DEGV  PO Str 08/15/27', '0'], ['Bund STRIP 27', '0'],
      ['BUND Strip 27', '0'], ['Bund Kapitalstrip 40', '0'], ['Bundesrepublik Deutschland  Bond', '0'],
      ['NRW 2 1/8 05/26/28', '2.125'], ['NRW  5/25/27 (URegS,FRN)', '0'],
      ['Kreditanstalt Fur Wiederaufbau62028-12-07USD', '6'],
      ['Thuga Holding GmbH & Co.KGaA  Nachr.Anl.v.13(18/unb.)', '4.5'],
      ['hkw Personalkonzepte GmbH Anleihe v.2011(2012/2016)', '8.25'],
      ['DBRi 0.1 04/15/33', '0.1'], ['BUBILL 0 11/24/21', '0'],
    ]
    others.forEach(([name, rate]) => expect(GermanBondParsing.isPlainFederalBond(name, d(rate)), name).toBe(false))
  })

  test('aBundMapsToAnAnnualCouponEurGovernmentBondOnFace100', () => {
    const summaries = GermanBondParsing.summaries([doc()], now)
    expect(summaries.length).toBe(1)
    const summary = summaries[0]
    expect(summary.displayName).toBe('Bund 2.5% · 08/2046')
    expect(summary.isin).toBe('DE0001102341')
    expectDec(summary.faceValue, '100')
    expect(summary.currencyCode).toBe('EUR')
    expectDec(summary.couponPercent, '2.5')
    expectDec(summary.couponValue, '2.5')
    expect(summary.couponPeriodDays).toBe(365)
    expect(summary.category).toBe('GOVERNMENT')
    expectInstant(summary.nextCouponDate, date('2026-08-15T00:00:00Z'))
  })

  test('boblAndSchatzGetTheirOwnDisplayNames', () => {
    const bobl = doc({
      isin: 'DE0001030740', name: 'Bundesrep.Deutschland Bundesobl.Ser.187 v.2022(27)',
      maturity: '2027-10-15T00:00:00Z', rate: d('1.3'),
    })
    expect(GermanBondParsing.summaries([bobl], now).map((it) => it.displayName)).toEqual(['Bobl 1.3% · 10/2027'])
    const schatz = doc({ isin: 'DE000BU22064', name: 'BKO 2.7 09/26', maturity: '2026-09-10T00:00:00Z', rate: d('2.7') })
    expect(GermanBondParsing.summaries([schatz], now).map((it) => it.displayName)).toEqual(['Schatz 2.7% · 09/2026'])
  })

  test('schedulePaysOneAnnualCouponOnTheMaturityAnniversary', () => {
    const schedule = GermanBondParsing.schedule(date('2046-08-15T00:00:00Z'), d('2.5'), now)
    const coupons = schedule.flows.filter((it) => it.kind === 'COUPON')
    // Reaches ~400 days back: the 2025-08-15 coupon anchors НКД.
    expectInstant(coupons[0].date, date('2025-08-15T00:00:00Z'))
    expectInstant(coupons[coupons.length - 1].date, date('2046-08-15T00:00:00Z'))
    expect(coupons.length).toBe(22)
    coupons.forEach((it) => expectDec(it.amount, '2.5'))
    const principal = schedule.flows.filter((it) => it.kind === 'PRINCIPAL')
    expect(principal.length).toBe(1)
    expectDec(principal[0].amount, '100')
  })

  test('aZeroCouponBundIsJustThePrincipalWithZeroAccrued', () => {
    const zero = doc({ isin: 'DE0001102572', name: 'DBR 0 15/08/52', maturity: '2052-08-15T00:00:00Z', rate: d('0') })
    const summaries = GermanBondParsing.summaries([zero], now)
    expect(summaries.length).toBe(1)
    const summary = summaries[0]
    expect(summary.couponValue).toBeNull()
    expectDec(summary.couponPercent, '0')
    expect(summary.nextCouponDate).toBeNull()
    expectDec(summary.accruedInterest, '0')

    const flows = GermanBondParsing.schedule(date('2052-08-15T00:00:00Z'), d('0'), now).flows
    expect(flows.map((it) => it.kind)).toEqual(['PRINCIPAL'])
  })

  /** Period 2025-08-15 -> 2026-08-15 is 365 days; 326 elapsed by Jul 7. */
  test('accruedInterestIsTheElapsedFractionOfTheAnnualCoupon', () => {
    const expected = over(d('2.5').times(d('326')), d('365'))
    const summaries = GermanBondParsing.summaries([doc()], now)
    expect(summaries.length).toBe(1)
    expectDec(summaries[0].accruedInterest, expected)
  })

  test('docsDecodeTheRateFromANumberOrAString', () => {
    const docs = decodeFIRDSBondDocs(`
      [
        {"isin":"DE0001102341","gnr_full_name":"DBR 2 1/2 08/15/46",
         "bnd_maturity_date":"2046-08-15T00:00:00Z","bnd_fixed_rate":2.5,
         "publication_date":"2026-07-01T00:00:00.000Z"},
        {"isin":"DE000BU22064","gnr_full_name":"BKO 2.7 09/26",
         "bnd_maturity_date":"2026-09-10T00:00:00Z","bnd_fixed_rate":"2.7",
         "publication_date":"2026-07-01T00:00:00.000Z"},
        {"isin":"BROKEN","bnd_fixed_rate":["weird"]},
        {"isin":12345,"gnr_full_name":null}
      ]`)
    expectDec(docs[0].fixedRate, '2.5')
    expectDec(docs[1].fixedRate, '2.7')
    expect(docs[2].fixedRate).toBeNull() // malformed field, doc survives
    expect(docs[3].isin).toBeNull()

    const summaries = GermanBondParsing.summaries(docs, now)
    expect(summaries.map((it) => it.symbol)).toEqual(['DE000BU22064', 'DE0001102341'])
    expectDec(summaries[0].couponPercent, '2.7')
  })

  test('pricesLatestCleanWinsHolidaysSkipChangeIsRelative', () => {
    const csv = [
      '﻿DATAFLOW;BBK_STD_FREQ;BBK_SEIS_ITEM;BBK_STD_CURRENCY;BBK_SEIS_SECURITY_CLASS;BBK_SEIS_ISIN;BBK_SEIS_RATING;TIME_PERIOD;OBS_VALUE',
      'BBK:BBSSY(1.0);D;KCP;EUR;A607;DE0001102341;A;2026-07-03;86.830',
      'BBK:BBSSY(1.0);D;KCP;EUR;A607;DE0001102341;A;2026-07-04;.',
      'BBK:BBSSY(1.0);D;KCP;EUR;A607;DE0001102341;A;2026-07-06;86.780',
      'BBK:BBSSY(1.0);D;KCP;EUR;A607;DE0001102341;A;2026-07-07;86.170',
      'BBK:BBSSY(1.0);D;KDP;EUR;A607;DE0001102341;A;2026-07-07;88.4166',
      'BBK:BBSSY(1.0);D;KCP;EUR;A610;DE000BU22064;A;2026-07-07;100.071',
    ].join('\n')
    const prices = GermanBondParsing.parsePrices(csv)
    expect(prices.size).toBe(2)
    const bund = notNull(prices.get('DE0001102341'))
    expectDec(bund.percent, '86.170')
    // (86.170 − 86.780) / 86.780 × 100 ≈ −0.703%.
    expect(notNull(bund.changePercent).minus(d('-0.7030')).abs().lt(d('0.001'))).toBe(true)
    expect(notNull(prices.get('DE000BU22064')).changePercent).toBeNull() // single observation
  })

  test('csvWithWindowsLineEndingsAndNoKnownColumns', () => {
    const csv = 'BBK_SEIS_ITEM;BBK_SEIS_ISIN;TIME_PERIOD;OBS_VALUE\r\nKCP;DE1;2026-07-07;100.5\r\n'
    expectDec(notNull(GermanBondParsing.parsePrices(csv).get('DE1')).percent, '100.5')
    expect(GermanBondParsing.parsePrices('').size).toBe(0)
    expect(GermanBondParsing.parsePrices('A;B\n1;2').size).toBe(0)
  })

  // Web only: a browser sends its Accept-Language, and in English the feed is comma-separated with
  // quoted titles that contain commas (verified live 2026-11-07).
  test('englishCommaSeparatedCsvWithQuotedTitles', () => {
    const csv = [
      '﻿DATAFLOW,BBK_STD_FREQ,BBK_SEIS_ITEM,BBK_STD_CURRENCY,BBK_SEIS_SECURITY_CLASS,BBK_SEIS_ISIN,BBK_SEIS_RATING,TIME_PERIOD,OBS_VALUE,BBK_TITLE_ENG',
      'BBK:BBSSY(1.0),D,KCP,EUR,A640,DE0001102341,A,2026-10-23,83.400,"DE0001102341 / Price / 2,500 / Anl.v.2014 (2046)"',
      'BBK:BBSSY(1.0),D,KCP,EUR,A640,DE0001102341,A,2026-10-26,83.540,"DE0001102341 / Price / 2,500 / Anl.v.2014 (2046)"',
    ].join('\n')
    const bund = notNull(GermanBondParsing.parsePrices(csv).get('DE0001102341'))
    expectDec(bund.percent, '83.540')
    expect(bund.changePercent).not.toBeNull()
  })
})
