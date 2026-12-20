import { Temporal } from 'temporal-polyfill'
import { describe, expect, test } from 'vitest'
import { over } from '../core/decimal'
import { d, expectDec } from '../test/support'
import { CboeParsing, decodeCboeChain } from './Cboe'
import type { CboeChainDocument, OCCSymbol } from './Cboe'
import { notNull } from './testSupport'

describe('CboeParsingTest', () => {
  const expirationDay = (occ: OCCSymbol): string => occ.expiration.toZonedDateTimeISO(CboeParsing.zone).toPlainDate().toString()

  test('occSymbolsParseFromTheEnd', () => {
    const spx = notNull(CboeParsing.parseOCC('SPX260717C04575000'))
    expect(spx.root).toBe('SPX')
    expect(spx.type).toBe('CALL')
    expectDec(spx.strike, '4575')
    expect(expirationDay(spx)).toBe(Temporal.PlainDate.from('2026-07-17').toString())

    // Weekly root + fractional strike (SPXW, put, 200.500).
    const weekly = notNull(CboeParsing.parseOCC('SPXW261218P00200500'))
    expect(weekly.root).toBe('SPXW')
    expect(weekly.type).toBe('PUT')
    expectDec(weekly.strike, '200.5')
    expect(expirationDay(weekly)).toBe('2026-12-18')

    expect(CboeParsing.parseOCC('GARBAGE')).toBeNull()
    expect(CboeParsing.parseOCC('SPX260717X04575000')).toBeNull() // bad type
    expect(CboeParsing.parseOCC('SPX261317C04575000')).toBeNull() // month 13
  })

  test('aChainMapsToPremiumStyleSummariesWithA100xPointValue', () => {
    const document: CboeChainDocument = {
      data: {
        options: [
          { option: 'SPX260717C04575000', bid: d('2917.6'), ask: d('2925.3'), lastTradePrice: d('0') },
          { option: 'SPX260717P04575000', bid: d('0'), ask: d('0'), lastTradePrice: d('1.35') },
          { option: 'BROKEN', bid: d('1'), ask: d('2'), lastTradePrice: null },
        ],
      },
    }
    const summaries = CboeParsing.summaries('_SPX', document)
    expect(summaries.length).toBe(2) // the unparseable row drops

    const call = summaries[0]
    expect(call.underlyingFamily).toBe('_SPX')
    expect(call.underlyingSymbol).toBe('_SPX')
    expect(call.displayName).toBe('SPX 4575 C · 2026-07-17')
    // minStep 0.01 / stepPrice 1 -> point value (stepPrice/minStep) = 100.
    expectDec(over(call.stepPrice, call.minStep), '100')
    expect(call.marginBuy).toBeNull() // premium-style: no margins
    expect(call.marginSell).toBeNull()
    expectDec(call.referencePremium, '2921.45') // bid/ask mid

    expectDec(summaries[1].referencePremium, '1.35') // no bid/ask: the last trade
  })

  test('curatedBoardKeepsTheFeedPrefix', () => {
    const board = CboeParsing.curatedUnderlyings
    expect(board.length).toBeGreaterThan(0)
    expect(board[0].family).toBe('_SPX')
    expect(board.every((it) => it.optionCount == null)).toBe(true) // counts load with the chain
  })

  test('aMalformedQuoteCellLosesOnlyItsOwnValue', () => {
    const document = decodeCboeChain(`
      {"data":{"current_price":7503.85,"options":[
        {"option":"SPX260717C04575000","bid":"oops","ask":[1],"last_trade_price":1.5,"volume":10},
        {"option":"SPX260717P04575000","bid":null,"ask":"2.5"}
      ]}}`)
    const rows = document.data.options
    expect(rows[0].bid).toBeNull()
    expect(rows[0].ask).toBeNull()
    expectDec(rows[0].lastTradePrice, '1.5')
    expect(rows[1].bid).toBeNull()
    expectDec(rows[1].ask, '2.5')
  })
})
