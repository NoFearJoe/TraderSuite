import { Temporal } from 'temporal-polyfill'
import { describe, expect, test } from 'vitest'
import { BondMath } from '../core/bonds/BondMath'
import { OptionPositionSizing } from '../core/options/OptionPositionSizing'
import { d, expectDec } from '../test/support'
import type { OptionSummary } from './Capabilities'
import { ISSValue } from './ISS'
import { MoexBondParsing, MoexOptionParsing, MoexParsing } from './MoexParsing'
import { expectExchangeError, expectInstant, iss, notNull } from './testSupport'

const date = (s: string): Temporal.Instant => notNull(MoexParsing.parseDate(s))

describe('MoexParsingTest', () => {
  // Sample ISS payload (numbers chosen to be exact; values are illustrative).
  const sample = iss(`
    {
      "securities": {
        "columns": ["SECID","SHORTNAME","ASSETCODE","LASTTRADEDATE","MINSTEP","STEPPRICE","INITIALMARGIN","BUYSELLFEE"],
        "data": [
          ["SiH6","Si-3.26","Si","2026-03-19",1,1,15000,1],
          ["SiM6","Si-6.26","Si","2026-06-18",1,1,15500,2],
          ["BRK6","BR-5.26","BR","2026-04-30",1,7,12000,3]
        ]
      }
    }`)

  test('parsesInstruments', () => {
    const instruments = MoexParsing.parseInstruments(sample)
    expect(instruments.length).toBe(3)
    expect(instruments[0].symbol).toBe('SiH6')
    expect(instruments[0].family).toBe('Si')
    expect(instruments.every((it) => !it.isPerpetual)).toBe(true)
  })

  test('parsesSpecWithMarginAndFee', () => {
    const spec = MoexParsing.parseSpec(sample, 'SiM6')
    expectDec(spec.minStep, '1')
    expectDec(spec.stepPrice, '1')
    expectDec(spec.initialMargin, '15500')
    expectDec(spec.exchangeFeePerSide, '2')
  })

  test('missingRequiredFieldsThrows', () => {
    const bad = iss('{ "securities": { "columns": ["SECID"], "data": [["SiM6"]] } }')
    expectExchangeError(() => MoexParsing.parseSpec(bad, 'SiM6'))
  })

  test('frontContractIsNearestNonExpired', () => {
    const instruments = MoexParsing.parseInstruments(sample)
    // SiH6 (2026-03-19) already expired; SiM6 (2026-06-18) is the front.
    const front = MoexParsing.frontContract(instruments, 'Si', date('2026-06-14'))
    expect(front?.symbol).toBe('SiM6')
  })

  test('dateParsing', () => {
    expect(MoexParsing.parseDate('2026-06-18')).not.toBeNull()
    expect(MoexParsing.parseDate('nope')).toBeNull()
    // Stricter than Swift's Calendar, which would roll these into some other date.
    expect(MoexParsing.parseDate('0000-00-00')).toBeNull()
    expect(MoexParsing.parseDate('2026-02-31')).toBeNull()
  })

  test('datesAreMoscowMidnights', () => {
    expectInstant(MoexParsing.parseDate('2026-06-18'), Temporal.Instant.from('2026-06-17T21:00:00Z'))
  })

  test('numbersKeepTheirExactJsonText', () => {
    const document = iss('{ "b": { "columns": ["V","S","N","T"], "data": [[0.1234567890123456789, "7.5", null, true]] } }')
    const rows = notNull(document.get('b')).rows()
    expect(rows.length).toBe(1)
    const row = rows[0]
    expectDec(row.get('V')?.decimalValue, '0.1234567890123456789')
    expectDec(row.get('S')?.decimalValue, '7.5') // a number ISS returned as a string
    expect(row.get('N')).toBe(ISSValue.Null)
    expect(row.get('T')).toEqual(ISSValue.Bool(true))
    expect(row.get('MISSING')).toBeUndefined()
  })
})

describe('MoexBondParsingTest', () => {
  // Shaped like the real ISS stock/bonds `securities` block: one row per trading board (hence the
  // duplicate SECID), "0000-00-00" for "no date".
  const bonds = iss(`
    {
      "securities": {
        "columns": ["SECID","ISIN","SHORTNAME","FACEVALUE","FACEUNIT","COUPONVALUE","COUPONPERCENT","COUPONPERIOD","NEXTCOUPON","MATDATE","OFFERDATE","BUYBACKPRICE","ACCRUEDINT","LISTLEVEL","SECTYPE"],
        "data": [
          ["SU26238RMFS4","RU000A1038V6","ОФЗ 26238",1000,"SUR",35.4,7.1,182,"2026-12-02","2041-05-15","0000-00-00",null,17.7,1,"3"],
          ["SU26238RMFS4","RU000A1038V6","ОФЗ 26238",1000,"SUR",35.4,7.1,182,"2026-12-02","2041-05-15","0000-00-00",null,17.7,1,"3"],
          ["RU000A105EX7","RU000A105EX7","Корп БО-01",1000,"SUR",45.2,9.0,91,"2026-08-10","2028-08-10","2026-08-10",1000,5.2,3,"8"],
          [null,"RU0","broken",1000,"SUR",null,null,null,null,null,null,null,null,null,null],
          ["NOFACE","RU1","no face value",null,"SUR",null,null,null,null,null,null,null,null,null,null]
        ]
      }
    }`)

  // Shaped like `securities/{secid}/bondization`: lowercase columns, a floater coupon whose value
  // is not yet determined (nulls).
  const bondization = iss(`
    {
      "coupons": {
        "columns": ["isin","coupondate","value","value_rub"],
        "data": [
          ["RU000A1038V6","2026-12-02",35.4,35.4],
          ["RU000A1038V6","2027-06-02",null,null],
          ["RU000A1038V6","0000-00-00",35.4,35.4]
        ]
      },
      "amortizations": {
        "columns": ["isin","amortdate","value","value_rub"],
        "data": [["RU000A1038V6","2041-05-15",1000,1000]]
      }
    }`)

  test('parsesBondsDeduplicatingBoardRowsAndSkippingBrokenOnes', () => {
    const parsed = MoexBondParsing.parseBonds(bonds)
    expect(parsed.length).toBe(2)
    const ofz = parsed[0]
    expect(ofz.symbol).toBe('SU26238RMFS4')
    expect(ofz.isin).toBe('RU000A1038V6')
    expect(ofz.displayName).toBe('ОФЗ 26238')
    expectDec(ofz.faceValue, '1000')
    expect(ofz.currencyCode).toBe('RUB') // ISS's legacy "SUR" is normalized
    expect(ofz.listingLevel).toBe(1)
    expect(ofz.category).toBe('GOVERNMENT')
    expectDec(ofz.couponValue, '35.4')
    expectDec(ofz.couponPercent, '7.1')
    expect(ofz.couponPeriodDays).toBe(182)
    expectInstant(ofz.nextCouponDate, date('2026-12-02'))
    expectInstant(ofz.maturityDate, date('2041-05-15'))
    expect(ofz.offerDate).toBeNull() // "0000-00-00"
    expectDec(ofz.accruedInterest, '17.7')
  })

  test('aBondWithAnOfferKeepsItsDateAndBuybackPrice', () => {
    const parsed = MoexBondParsing.parseBonds(bonds)
    const corporate = parsed[parsed.length - 1]
    expectInstant(corporate.offerDate, date('2026-08-10'))
    expectDec(corporate.buybackPrice, '1000')
    expect(corporate.listingLevel).toBe(3)
    expect(corporate.category).toBe('CORPORATE')
  })

  test('marketPricesMergeIntoTheSummaries', () => {
    const document = iss(`
      {
        "securities": {
          "columns": ["SECID","ISIN","SHORTNAME","FACEVALUE","FACEUNIT"],
          "data": [
            ["SU26238RMFS4","RU000A1038V6","ОФЗ 26238",1000,"SUR"],
            ["RU000A105EX7","RU000A105EX7","Корп БО-01",1000,"SUR"]
          ]
        },
        "marketdata": {
          "columns": ["SECID","LAST","MARKETPRICE","LASTTOPREVPRICE"],
          "data": [
            ["SU26238RMFS4",54.7,54.5,0.12],
            ["SU26238RMFS4",null,54.6,null],
            ["RU000A105EX7",null,null,null]
          ]
        }
      }`)
    const parsed = MoexBondParsing.parseBonds(document)
    const ofz = notNull(parsed.find((it) => it.symbol === 'SU26238RMFS4'))
    expectDec(ofz.lastPricePercent, '54.7') // first priced row wins, LAST over MARKETPRICE
    expectDec(ofz.priceChangePercent, '0.12')
    expect(notNull(parsed.find((it) => it.symbol === 'RU000A105EX7')).lastPricePercent).toBeNull()
  })

  test('secTypeCodesMapOntoCoarseCategories', () => {
    expect(MoexBondParsing.category('3')).toBe('GOVERNMENT')
    expect(MoexBondParsing.category('4')).toBe('REGIONAL')
    expect(MoexBondParsing.category('C')).toBe('REGIONAL')
    expect(MoexBondParsing.category('6')).toBe('CORPORATE')
    expect(MoexBondParsing.category('7')).toBe('CORPORATE')
    expect(MoexBondParsing.category('8')).toBe('CORPORATE')
    expect(MoexBondParsing.category('1')).toBeNull()
    expect(MoexBondParsing.category(null)).toBeNull()
  })

  test('undeterminedFloaterCouponsAreEstimatedFromLastKnownValue', () => {
    const page = MoexBondParsing.parseCashFlows(bondization)
    expect(page.rowCount).toBe(3) // the raw page size drives pagination...
    expect(page.flows.length).toBe(3) // ...dated flows survive: known + ESTIMATED + principal
    expect(page.undeterminedCoupons).toBe(1)
    expectDec(page.lastKnownCouponValue, '35.4')

    const estimated = notNull(page.flows.find((it) => it.isEstimated))
    expectDec(estimated.amount, '35.4')
    expectInstant(estimated.date, date('2027-06-02'))
    expect(estimated.kind).toBe('COUPON')

    const coupon = notNull(page.flows.find((it) => it.kind === 'COUPON'))
    expectDec(coupon.amount, '35.4')
    expectInstant(coupon.date, date('2026-12-02'))

    const principal = notNull(page.flows.find((it) => it.kind === 'PRINCIPAL'))
    expectDec(principal.amount, '1000')
    expectInstant(principal.date, date('2041-05-15'))
  })

  test('estimationSeedCarriesAcrossPages', () => {
    const onlyNulls = iss('{ "coupons": { "columns": ["coupondate","value","value_rub"], "data": [["2027-01-01",null,null]] } }')
    // First page of a floater with nothing known yet: no basis to estimate.
    const unseeded = MoexBondParsing.parseCashFlows(onlyNulls)
    expect(unseeded.flows).toEqual([])
    expect(unseeded.undeterminedCoupons).toBe(1)

    // A later page continues from the previous page's last known value.
    const seeded = MoexBondParsing.parseCashFlows(onlyNulls, d('14'))
    expect(seeded.flows[0]?.isEstimated).toBe(true)
    expectDec(seeded.flows[0].amount, '14')
  })

  test('parsedFlowsFeedBondMathDirectly', () => {
    const page = MoexBondParsing.parseCashFlows(bondization)
    const ytm = BondMath.yieldToMaturity({ dirtyPrice: d('550'), flows: page.flows, settlement: date('2026-07-04') })
    expect(ytm.gt(0)).toBe(true)
  })

  test('quotedYieldsDurationAndSpreadMergeIntoTheSummaries', () => {
    // Shapes verified live 2026-12-06: one yields row per board, YIELDDATETYPE MATDATE | OFFER | MBS.
    const document = iss(`
      {
        "securities": {
          "columns": ["SECID","SHORTNAME","FACEVALUE","FACEUNIT","BONDTYPE","COUPON_DETAILS"],
          "data": [
            ["SU26238RMFS4","ОФЗ 26238",1000,"SUR","Облигация с фиксированным (известным) купоном","Фиксированный с известными купонами"],
            ["RU000A10A1","Флоатер 1",1000,"SUR","Облигация с плавающим купоном","Ключевая ставка"],
            ["RU000A10A2","Аморт 1",1000,"SUR","Амортизируемая облигация",null],
            ["RU000A10A3","Без доходности",1000,"SUR",null,null],
            ["RU000A10A4","СбКИБ1Р286",1000,"SUR",null,null]
          ]
        },
        "marketdata_yields": {
          "columns": ["SECID","EFFECTIVEYIELD","DURATION","GSPREADBP","YIELDDATETYPE"],
          "data": [
            ["SU26238RMFS4",16.9,2650,12,"MATDATE"],
            ["SU26238RMFS4",17.5,2600,40,"MATDATE"],
            ["RU000A10A1",18.25,30,-150,"OFFER"],
            ["RU000A10A3",0,0,null,"MATDATE"],
            ["RU000A10A4",18246350,3,1824633643,"MATDATE"]
          ]
        }
      }`)
    const parsed = new Map(MoexBondParsing.parseBonds(document).map((it) => [it.symbol, it]))
    const ofz = notNull(parsed.get('SU26238RMFS4'))
    expectDec(ofz.yieldPercent, '16.9') // the first board's row wins
    expect(ofz.durationDays).toBe(2650)
    expect(ofz.spreadBp).toBe(12)
    expect(ofz.yieldToOffer).toBe(false)
    expect(ofz.couponType).toBe('FIXED')
    expect(ofz.isAmortizing).toBe(false)
    const floater = notNull(parsed.get('RU000A10A1'))
    expect(floater.yieldToOffer).toBe(true)
    expect(floater.spreadBp).toBe(-150)
    expect(floater.couponType).toBe('FLOATING')
    const amortizing = notNull(parsed.get('RU000A10A2'))
    expect(amortizing.isAmortizing).toBe(true)
    expect(amortizing.yieldPercent).toBeUndefined() // no yields row at all
    const unquoted = notNull(parsed.get('RU000A10A3'))
    expect(unquoted.yieldPercent).toBeNull() // ISS's 0 means "not quoted"
    expect(unquoted.durationDays).toBeNull()
    expect(unquoted.isAmortizing).toBeNull()
    const absurd = notNull(parsed.get('RU000A10A4'))
    expect(absurd.yieldPercent).toBeNull() // days from redemption: millions of percent are noise
    expect(absurd.spreadBp).toBeNull()
    expect(absurd.durationDays).toBe(3)
  })

  test('couponTypeReadsTheDetailsThenTheBondType', () => {
    expect(MoexBondParsing.couponType('Ставка RUONIA', null)).toBe('FLOATING')
    expect(MoexBondParsing.couponType('Срочная ставка RUONIA 3m', null)).toBe('FLOATING')
    expect(MoexBondParsing.couponType('Индекс RUONIA', null)).toBe('FLOATING')
    expect(MoexBondParsing.couponType('ИПЦ', null)).toBe('INDEXED')
    expect(MoexBondParsing.couponType('Фиксированный с неизвестными купонами', null)).toBe('FIXED')
    expect(MoexBondParsing.couponType(null, 'Линкер/облигация с индексируемым номиналом')).toBe('INDEXED')
    expect(MoexBondParsing.couponType(null, 'Облигация с плавающим купоном')).toBe('FLOATING')
    expect(MoexBondParsing.couponType(null, 'Структурная облигация')).toBeNull()
    expect(MoexBondParsing.couponType(null, null)).toBeNull()
  })

  test('issuersComeFromTheSecuritiesSearch', () => {
    const document = iss(`
      {
        "securities": {
          "columns": ["secid","emitent_id","emitent_title"],
          "data": [
            ["RU000A1066J2",1122,"Публичное акционерное общество \\"ТГК-14\\""],
            ["RU000A1066J3",null,"Без id"],
            ["RU000A1066J4",5,"  "]
          ]
        }
      }`)
    const issuers = MoexBondParsing.parseIssuers(document)
    expect(issuers.get('RU000A1066J2')).toEqual({ id: '1122', name: 'Публичное акционерное общество "ТГК-14"' })
    expect(issuers.size).toBe(1)
  })

  test('theYieldCurveIsTheYearYieldsBlockAscending', () => {
    const document = iss(`
      {
        "yearyields": {
          "columns": ["tradedate","tradetime","period","value"],
          "data": [
            ["2026-12-04","18:54:59",1.0,14.4624],
            ["2026-12-04","18:54:59",0.25,13.8054],
            ["2026-12-04","18:54:59",10.0,17.1563]
          ]
        }
      }`)
    const curve = notNull(MoexBondParsing.parseYieldCurve(document))
    expect(curve.points.map((it) => it.years)).toEqual([0.25, 1, 10])
    expect(curve.points[0].yieldPercent).toBeCloseTo(13.8054)
    expect(curve.date?.toString()).toBe('2026-12-04')
    expect(MoexBondParsing.parseYieldCurve(iss('{}'))).toBeNull()
  })

  test('emptyDocumentParsesToNothing', () => {
    const empty = iss('{}')
    expect(MoexBondParsing.parseBonds(empty)).toEqual([])
    const page = MoexBondParsing.parseCashFlows(empty)
    expect(page.flows).toEqual([])
    expect(page.rowCount).toBe(0)
    expect(page.undeterminedCoupons).toBe(0)
  })
})

describe('MoexOptionParsingTest', () => {
  // Shaped like the real ISS futures/options `securities` block (margined options on AFLT futures).
  const chain = iss(`
    {
      "securities": {
        "columns": ["SECID","SHORTNAME","OPTIONTYPE","STRIKE","UNDERLYINGASSET","ASSETCODE","LASTTRADEDATE","MINSTEP","STEPPRICE","IMBUY","IMNP","BUYSELLFEE","EXERCISEFEE"],
        "data": [
          ["AF1500BI6","AFLT-9.26M160926CA1500","C",1500.0,"AFU6","AFLT","2026-09-16",1.0,1.0,1002.02,1049.41,0.28,0.10],
          ["AF1500BU6","AFLT-9.26M160926PA1500","P",1500.0,"AFU6","AFLT","2026-09-16",1.0,1.0,0.98,105.87,0.02,0.10],
          ["BADTYPE","weird","X",1500.0,"AFU6","AFLT","2026-09-16",1.0,1.0,null,null,0,0],
          ["NOSTRIKE","no strike","C",null,"AFU6","AFLT","2026-09-16",1.0,1.0,null,null,0,0]
        ]
      }
    }`)

  test('parsesChainSkippingRowsWithoutTypeOrStrike', () => {
    const parsed = MoexOptionParsing.parseOptionChain(chain)
    expect(parsed.length).toBe(2)
    const call = parsed[0]
    expect(call.symbol).toBe('AF1500BI6')
    expect(call.type).toBe('CALL')
    expectDec(call.strike, '1500')
    expect(call.underlyingSymbol).toBe('AFU6')
    expect(call.underlyingFamily).toBe('AFLT')
    expectInstant(call.expiration, date('2026-09-16'))
    expectDec(call.minStep, '1')
    expectDec(call.stepPrice, '1')
    expectDec(call.marginBuy, '1002.02')
    expectDec(call.marginSell, '1049.41')
    expectDec(call.exchangeFeePerSide, '0.28')
    expectDec(call.exerciseFee, '0.10')

    const put = parsed[1]
    expect(put.type).toBe('PUT')
    expectDec(put.marginBuy, '0.98')
  })

  test('parsedOptionsFeedTheCoreCalculators', () => {
    const call = notNull(MoexOptionParsing.parseOptionChain(chain).find((it) => it.type === 'CALL'))
    // Size a purchase of this option using its exchange margin and fee.
    const sizing = OptionPositionSizing.long({
      deposit: d('100000'),
      riskPercent: d('0.05'),
      premiumPerContract: d('2006'),
      commissionRoundTripPerContract: call.exchangeFeePerSide.plus(call.exerciseFee).times(d('2')),
      marginPerContract: notNull(call.marginBuy),
    })
    expect(sizing.lotsByRisk).toBe(2)
    expect(sizing.recommendedLots).toBe(2)
  })

  test('emptyDocumentParsesToEmptyChain', () => {
    expect(MoexOptionParsing.parseOptionChain(iss('{}'))).toEqual([])
  })

  // Shaped like the real single-security FORTS document (verified live 2026-07-06): marketdata
  // carries LAST, securities the settlement prices.
  test('underlyingPricePrefersLiveLastOverSettlement', () => {
    const document = iss(`
      {
        "securities": { "columns": ["SECID","LASTSETTLEPRICE","PREVSETTLEPRICE"], "data": [["SiU6", 79134, 79130]] },
        "marketdata": { "columns": ["SECID","LAST"], "data": [["SiU6", 78104]] }
      }`)
    expectDec(MoexOptionParsing.parseUnderlyingPrice(document), '78104')
  })

  test('aNullLastFallsBackToSettlement', () => {
    const document = iss(`
      {
        "securities": { "columns": ["SECID","LASTSETTLEPRICE","PREVSETTLEPRICE"], "data": [["SiU6", null, 79130]] },
        "marketdata": { "columns": ["SECID","LAST"], "data": [["SiU6", null]] }
      }`)
    expectDec(MoexOptionParsing.parseUnderlyingPrice(document), '79130')
  })

  test('noPriceAnywhereParsesToNull', () => {
    expect(MoexOptionParsing.parseUnderlyingPrice(iss('{}'))).toBeNull()
  })

  // Premium-style options sit on SPOT underlyings; those documents use CURRENTVALUE (indices) or
  // PREVPRICE (shares/currency) instead.
  test('anIndexDocumentReadsCurrentValue', () => {
    const document = iss(`
      {
        "securities": { "columns": ["SECID","BOARDID"], "data": [["IMOEX", "SNDX"]] },
        "marketdata": { "columns": ["SECID","BOARDID","CURRENTVALUE"], "data": [["IMOEX", "SNDX", 2189.6]] }
      }`)
    expectDec(MoexOptionParsing.parseUnderlyingPrice(document), '2189.6')
  })

  test('aSpotDocumentSkipsNullRowsAndFallsBackToPrevPrice', () => {
    const document = iss(`
      {
        "securities": {
          "columns": ["SECID","BOARDID","PREVPRICE"],
          "data": [["USD000UTSTOM", "LICU", null], ["USD000UTSTOM", "CETS", 78.32]]
        },
        "marketdata": { "columns": ["SECID","BOARDID","LAST"], "data": [["USD000UTSTOM", "LICU", null]] }
      }`)
    expectDec(MoexOptionParsing.parseUnderlyingPrice(document), '78.32')
  })

  const option = (symbol: string, family: string, expiration: Temporal.Instant): OptionSummary => ({
    symbol, displayName: symbol, type: 'CALL', strike: d('100'),
    underlyingSymbol: family, underlyingFamily: family, expiration,
    minStep: d('1'), stepPrice: d('1'), marginBuy: null, marginSell: null,
    exchangeFeePerSide: d('0'), exerciseFee: d('0'),
  })
  const epochSecond = (s: number) => Temporal.Instant.fromEpochMilliseconds(s * 1000)

  test('boardGroupsFamiliesByOptionCountWithNearestLiveSeries', () => {
    const now = epochSecond(1_780_000_000)
    const past = epochSecond(1_770_000_000)
    const near = epochSecond(1_790_000_000)
    const far = epochSecond(1_800_000_000)
    const underlyings = MoexOptionParsing.underlyings(
      [option('SI1', 'Si', near), option('SI2', 'Si', far), option('SI0', 'Si', past), option('RI1', 'RTS', far)],
      now,
    )
    expect(underlyings.map((it) => it.family)).toEqual(['Si', 'RTS'])
    expect(underlyings[0].optionCount).toBe(3)
    expect(underlyings[0].expirationCount).toBe(3)
    expectInstant(underlyings[0].nearestExpiration, near) // the past series is skipped
    expect(underlyings[1].optionCount).toBe(1)
  })

  test('equalCountsOrderByFamilyCode', () => {
    const at = epochSecond(1_790_000_000)
    const underlyings = MoexOptionParsing.underlyings([option('B', 'B', at), option('A', 'A', at)], epochSecond(1_780_000_000))
    expect(underlyings[0].family).not.toBe('B')
  })
})
