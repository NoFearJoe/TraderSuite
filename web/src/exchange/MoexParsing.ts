import { Temporal } from 'temporal-polyfill'
import type { ContractSpec } from '../core/ContractSpec'
import type { BondCashFlow } from '../core/bonds/BondCashFlow'
import { ONE, ZERO } from '../core/decimal'
import type { Decimal } from '../core/decimal'
import type { OptionType } from '../core/options/OptionInstrument'
import type {
  BondCategory, BondCouponType, BondIssuer, BondPrice, BondSummary, OptionSummary, OptionUnderlying, YieldCurve,
} from './Capabilities'
import { ExchangeError, InstrumentSelection } from './ExchangeTypes'
import type { InstrumentSummary } from './ExchangeTypes'
import { intOrNull } from './Http'
import type { ISSDocument, ISSValue } from './ISS'

const MOSCOW = 'Europe/Moscow'

// The options board repeats a few dozen dates over ~36k rows; zone math per row costs real time.
const moscowDates = new Map<string, Temporal.Instant | null>()

/**
 * Pure functions that map ISS FORTS documents to domain types. Field mapping verified against the
 * FORTS `securities` block; see the root CLAUDE.md.
 */
export const MoexParsing = {
  moscow: MOSCOW,

  /** Parses "YYYY-MM-DD" as a Moscow-time date; null for anything else, "0000-00-00" included. */
  parseDate(string: string): Temporal.Instant | null {
    const cached = moscowDates.get(string)
    if (cached !== undefined) return cached
    const parts = string.split('-')
    let result: Temporal.Instant | null = null
    if (parts.length === 3) {
      const [year, month, day] = parts.map(intOrNull)
      if (year != null && month != null && day != null) {
        try {
          result = Temporal.PlainDate.from({ year, month, day }, { overflow: 'reject' })
            .toZonedDateTime({ timeZone: MOSCOW })
            .toInstant()
        } catch {
          result = null
        }
      }
    }
    if (moscowDates.size < 10_000) moscowDates.set(string, result)
    return result
  },

  parseInstruments(document: ISSDocument): InstrumentSummary[] {
    const block = document.get('securities')
    if (block == null) return []
    const result: InstrumentSummary[] = []
    for (const row of block.rows()) {
      const secid = row.get('SECID')?.stringValue
      if (!secid) continue
      const lastTradeDate = row.get('LASTTRADEDATE')?.stringValue
      result.push({
        symbol: secid,
        family: row.get('ASSETCODE')?.stringValue ?? secid,
        displayName: row.get('SHORTNAME')?.stringValue ?? secid,
        isPerpetual: false, // all MOEX FORTS contracts are dated
        expiration: lastTradeDate != null ? MoexParsing.parseDate(lastTradeDate) : null,
      })
    }
    return result
  },

  parseSpec(document: ISSDocument, symbol: string): ContractSpec {
    // INITIALMARGIN / STEPPRICE live in `securities`; merge with `marketdata` defensively in
    // case a field moves between blocks.
    const merged = new Map<string, ISSValue>()
    for (const blockName of ['securities', 'marketdata']) {
      const block = document.get(blockName)
      if (block == null) continue
      for (const row of block.rows()) {
        const rowSecid = row.get('SECID')?.stringValue
        if (rowSecid == null || rowSecid === symbol) {
          for (const [name, value] of row.nonNullCells()) merged.set(name, value)
        }
      }
    }
    const minStep = merged.get('MINSTEP')?.decimalValue
    const stepPrice = merged.get('STEPPRICE')?.decimalValue
    if (minStep == null || stepPrice == null) {
      throw ExchangeError.decoding(`Missing MINSTEP/STEPPRICE for ${symbol}`)
    }
    return {
      symbol,
      minStep,
      stepPrice,
      initialMargin: merged.get('INITIALMARGIN')?.decimalValue ?? ZERO,
      exchangeFeePerSide: merged.get('BUYSELLFEE')?.decimalValue ?? ZERO,
    }
  },

  /** Nearest non-expired contract for a family — the rollover target. */
  frontContract(instruments: readonly InstrumentSummary[], family: string, now: Temporal.Instant): InstrumentSummary | null {
    return InstrumentSelection.frontContract(instruments, family, now)
  },
}

/**
 * One page of a `bondization` document. [rowCount] is the raw row count (needed for paging).
 * Coupons with a not-yet-determined value (floaters) are counted in [undeterminedCoupons] and,
 * when an earlier coupon value is known, emitted as ESTIMATED flows carrying that value —
 * dropping them entirely hid the payments and understated yields.
 * [lastKnownCouponValue] carries the estimation seed to the next page.
 */
export interface CashFlowPage {
  readonly flows: BondCashFlow[]
  readonly rowCount: number
  readonly undeterminedCoupons: number
  readonly lastKnownCouponValue: Decimal | null
}

/**
 * Pure functions mapping ISS bond documents to domain types. The list contains one row per trading
 * board — the same SECID repeats — so rows are deduplicated by SECID keeping the first occurrence.
 * Schedules come from `securities/{secid}/bondization` (blocks `coupons` + `amortizations`,
 * lowercase columns).
 */
export const MoexBondParsing = {
  /**
   * Verified MOEX SECTYPE codes on the bonds market: 3 = ОФЗ, 4 = субфедеральные,
   * C = муниципальные, 6 = корпоративные, 7 = МФО, 8 = биржевые.
   */
  category(secType: string | null | undefined): BondCategory | null {
    switch (secType) {
      case '3': return 'GOVERNMENT'
      case '4': case 'C': return 'REGIONAL'
      case '6': case '7': case '8': return 'CORPORATE'
      default: return null
    }
  },

  /** ISS uses the legacy "SUR" code for the ruble — normalize to ISO "RUB". */
  normalizeCurrency(raw: string | null | undefined): string {
    return raw == null || raw === '' || raw === 'SUR' ? 'RUB' : raw
  },

  /** ISS marks "no date" as "0000-00-00" — treat those as null. */
  parseOptionalDate(value: ISSValue | null | undefined): Temporal.Instant | null {
    const string = value?.stringValue
    if (string == null) return null
    return string.startsWith('0000') ? null : MoexParsing.parseDate(string)
  },

  /**
   * Per-SECID market prices from the `marketdata` block (also one row per board — the first row
   * with a price wins). LAST = intraday last trade, MARKETPRICE = weighted average,
   * LASTTOPREVPRICE = day change in %.
   */
  parsePrices(document: ISSDocument): Map<string, BondPrice> {
    const prices = new Map<string, BondPrice>()
    const block = document.get('marketdata')
    if (block == null) return prices
    for (const row of block.rows()) {
      const secid = row.get('SECID')?.stringValue
      if (secid == null || prices.has(secid)) continue
      const price = row.get('LAST')?.decimalValue ?? row.get('MARKETPRICE')?.decimalValue
      if (price == null || price.lte(0)) continue
      prices.set(secid, { percent: price, changePercent: row.get('LASTTOPREVPRICE')?.decimalValue ?? null })
    }
    return prices
  },

  /**
   * How the coupon is set, from `COUPON_DETAILS` (verified live 2026-12-06: "Ключевая ставка",
   * "Ставка RUONIA", "Индекс RUONIA", "Срочная ставка RUONIA 3m", "ИПЦ", "Фиксированный …") and, when
   * that is empty, `BONDTYPE` ("Облигация с плавающим купоном", "Линкер/…"). Null when neither says.
   */
  couponType(details: string | null | undefined, bondType: string | null | undefined): BondCouponType | null {
    const d = details?.toLowerCase() ?? ''
    if (d.includes('ипц')) return 'INDEXED'
    if (d.includes('ruonia') || d.includes('ключев') || d.includes('ставк')) return 'FLOATING'
    if (d.includes('фикс')) return 'FIXED'
    const t = bondType?.toLowerCase() ?? ''
    if (t.includes('линкер') || t.includes('индексир')) return 'INDEXED'
    if (t.includes('плавающ')) return 'FLOATING'
    if (t.includes('фиксирован')) return 'FIXED'
    return null
  },

  /**
   * The exchange's quoted yield, duration and G-spread per SECID from `marketdata_yields` (one row per
   * board too: the first row wins). `YIELDDATETYPE` = "OFFER" when the yield runs to the offer.
   */
  parseYields(document: ISSDocument): Map<string, MarketYield> {
    const yields = new Map<string, MarketYield>()
    for (const row of document.get('marketdata_yields')?.rows() ?? []) {
      const secid = row.get('SECID')?.stringValue
      if (secid == null || yields.has(secid)) continue
      const effective = row.get('EFFECTIVEYIELD')?.decimalValue
      // Verified live 2026-12-06: a bond days from redemption at an off price quotes millions of
      // percent (СбКИБ1Р286: 18 246 350 %). Past the sane range the yield and its spread are noise.
      const sane = effective != null && !effective.isZero() && effective.abs().lte(MAX_SANE_YIELD_PERCENT)
      yields.set(secid, {
        yieldPercent: sane ? effective : null,
        yieldToOffer: row.get('YIELDDATETYPE')?.stringValue === 'OFFER',
        durationDays: positiveInt(row.get('DURATION')?.decimalValue),
        spreadBp: sane ? toInt(row.get('GSPREADBP')?.decimalValue) : null,
      })
    }
    return yields
  },

  /** Issuers by SECID from the `securities` search (`securities.json?q=`, lowercase columns). */
  parseIssuers(document: ISSDocument): Map<string, BondIssuer> {
    const issuers = new Map<string, BondIssuer>()
    for (const row of document.get('securities')?.rows() ?? []) {
      const secid = row.get('secid')?.stringValue
      const id = row.get('emitent_id')?.decimalValue
      const name = row.get('emitent_title')?.stringValue
      if (secid == null || id == null || name == null || name.trim() === '' || issuers.has(secid)) continue
      issuers.set(secid, { id: id.toFixed(), name: name.trim() })
    }
    return issuers
  },

  /** The G-curve's `yearyields` block (term `period` in years, `value` in percent), ascending. */
  parseYieldCurve(document: ISSDocument): YieldCurve | null {
    const points: { years: number; yieldPercent: number }[] = []
    let date: Temporal.PlainDate | null = null
    for (const row of document.get('yearyields')?.rows() ?? []) {
      const years = row.get('period')?.decimalValue
      const value = row.get('value')?.decimalValue
      if (years == null || value == null || years.lte(0)) continue
      points.push({ years: years.toNumber(), yieldPercent: value.toNumber() })
      const day = row.get('tradedate')?.stringValue
      if (date == null && day != null) {
        try { date = Temporal.PlainDate.from(day) } catch { date = null }
      }
    }
    if (points.length < 2) return null
    points.sort((a, b) => a.years - b.years)
    return { points, date }
  },

  parseBonds(document: ISSDocument): BondSummary[] {
    const block = document.get('securities')
    if (block == null) return []
    const prices = MoexBondParsing.parsePrices(document)
    const yields = MoexBondParsing.parseYields(document)
    const seen = new Set<string>()
    const result: BondSummary[] = []
    for (const row of block.rows()) {
      const secid = row.get('SECID')?.stringValue
      if (!secid || seen.has(secid)) continue
      seen.add(secid)
      const faceValue = row.get('FACEVALUE')?.decimalValue
      if (faceValue == null || faceValue.lte(0)) continue
      const price = prices.get(secid)
      result.push({
        symbol: secid,
        isin: row.get('ISIN')?.stringValue ?? null,
        displayName: row.get('SHORTNAME')?.stringValue ?? secid,
        faceValue,
        currencyCode: MoexBondParsing.normalizeCurrency(row.get('FACEUNIT')?.stringValue),
        couponValue: row.get('COUPONVALUE')?.decimalValue ?? null,
        couponPercent: row.get('COUPONPERCENT')?.decimalValue ?? null,
        couponPeriodDays: toInt(row.get('COUPONPERIOD')?.decimalValue),
        nextCouponDate: MoexBondParsing.parseOptionalDate(row.get('NEXTCOUPON')),
        maturityDate: MoexBondParsing.parseOptionalDate(row.get('MATDATE')),
        offerDate: MoexBondParsing.parseOptionalDate(row.get('OFFERDATE')),
        buybackPrice: row.get('BUYBACKPRICE')?.decimalValue ?? null,
        accruedInterest: row.get('ACCRUEDINT')?.decimalValue ?? null,
        listingLevel: toInt(row.get('LISTLEVEL')?.decimalValue),
        category: MoexBondParsing.category(row.get('SECTYPE')?.stringValue),
        lastPricePercent: price?.percent ?? null,
        priceChangePercent: price?.changePercent ?? null,
        ...yields.get(secid),
        couponType: MoexBondParsing.couponType(row.get('COUPON_DETAILS')?.stringValue, row.get('BONDTYPE')?.stringValue),
        isAmortizing: amortizing(row.get('BONDTYPE')?.stringValue),
      })
    }
    return result
  },

  parseCashFlows(document: ISSDocument, previousKnownCouponValue: Decimal | null = null): CashFlowPage {
    const flows: BondCashFlow[] = []
    let rowCount = 0
    let undetermined = 0
    let lastKnown = previousKnownCouponValue

    const coupons = document.get('coupons')?.rows()
    if (coupons != null) {
      rowCount = Math.max(rowCount, coupons.length)
      for (const row of coupons) {
        const date = MoexBondParsing.parseOptionalDate(row.get('coupondate'))
        if (date == null) continue
        const amount = (row.get('value_rub') ?? row.get('value'))?.decimalValue
        if (amount != null) {
          lastKnown = amount
          flows.push({ date, amount, kind: 'COUPON' })
        } else {
          undetermined += 1
          if (lastKnown != null) flows.push({ date, amount: lastKnown, kind: 'COUPON', isEstimated: true })
        }
      }
    }
    const amortizations = document.get('amortizations')?.rows()
    if (amortizations != null) {
      rowCount = Math.max(rowCount, amortizations.length)
      for (const row of amortizations) {
        const date = MoexBondParsing.parseOptionalDate(row.get('amortdate'))
        if (date == null) continue
        const amount = (row.get('value_rub') ?? row.get('value'))?.decimalValue
        if (amount == null) continue
        flows.push({ date, amount, kind: 'PRINCIPAL' })
      }
    }
    return { flows, rowCount, undeterminedCoupons: undetermined, lastKnownCouponValue: lastKnown }
  },
}

/** A bond's quoted yield figures (`marketdata_yields`). */
/** Quoted yields beyond this (in percent, either sign) are dropped as noise. */
const MAX_SANE_YIELD_PERCENT = 200

export interface MarketYield {
  readonly yieldPercent: Decimal | null
  readonly yieldToOffer: boolean
  readonly durationDays: number | null
  readonly spreadBp: number | null
}

/** `BONDTYPE` names amortizing bonds "Амортизируемая облигация"; null when the column is absent. */
function amortizing(bondType: string | null | undefined): boolean | null {
  return bondType == null ? null : bondType.toLowerCase().includes('амортиз')
}

function positiveInt(value: Decimal | null | undefined): number | null {
  const n = toInt(value)
  return n != null && n > 0 ? n : null
}

/** Kotlin `BigDecimal.toInt()`: truncates toward zero. */
function toInt(value: Decimal | null | undefined): number | null {
  return value == null ? null : value.trunc().toNumber()
}

function optionType(raw: string | null | undefined): OptionType | null {
  switch (raw) {
    case 'C': return 'CALL'
    case 'P': return 'PUT'
    default: return null
  }
}

/** Pure functions mapping ISS FORTS option documents to domain types. See the root CLAUDE.md. */
export const MoexOptionParsing = {
  /**
   * The underlying price from a single-security document of ANY market (futures, TQBR share,
   * CETS pair, index): the live trade/value first, else yesterday's settlement/close. Rows are
   * scanned in order, so pass board-scoped documents when a market lists several boards.
   */
  parseUnderlyingPrice(document: ISSDocument): Decimal | null {
    for (const row of document.get('marketdata')?.rows() ?? []) {
      const live = row.get('LAST')?.decimalValue ?? row.get('CURRENTVALUE')?.decimalValue
      if (live != null && live.gt(0)) return live
    }
    for (const row of document.get('securities')?.rows() ?? []) {
      const settled =
        row.get('LASTSETTLEPRICE')?.decimalValue ??
        row.get('PREVSETTLEPRICE')?.decimalValue ??
        row.get('PREVPRICE')?.decimalValue
      if (settled != null && settled.gt(0)) return settled
    }
    return null
  },

  parseOptionChain(document: ISSDocument): OptionSummary[] {
    const block = document.get('securities')
    if (block == null) return []
    const result: OptionSummary[] = []
    for (const row of block.rows()) {
      const secid = row.get('SECID')?.stringValue
      if (!secid) continue
      const type = optionType(row.get('OPTIONTYPE')?.stringValue)
      if (type == null) continue
      const strike = row.get('STRIKE')?.decimalValue
      if (strike == null || strike.lte(0)) continue
      const underlying = row.get('UNDERLYINGASSET')?.stringValue
      if (underlying == null) continue
      const lastTradeDate = row.get('LASTTRADEDATE')?.stringValue
      result.push({
        symbol: secid,
        displayName: row.get('SHORTNAME')?.stringValue ?? secid,
        type,
        strike,
        underlyingSymbol: underlying,
        underlyingFamily: row.get('ASSETCODE')?.stringValue ?? underlying,
        expiration: lastTradeDate != null ? MoexParsing.parseDate(lastTradeDate) : null,
        minStep: row.get('MINSTEP')?.decimalValue ?? ONE,
        stepPrice: row.get('STEPPRICE')?.decimalValue ?? ONE,
        marginBuy: row.get('IMBUY')?.decimalValue ?? null,
        marginSell: row.get('IMNP')?.decimalValue ?? null,
        exchangeFeePerSide: row.get('BUYSELLFEE')?.decimalValue ?? ZERO,
        exerciseFee: row.get('EXERCISEFEE')?.decimalValue ?? ZERO,
      })
    }
    return result
  },

  /**
   * The board grouped by underlying family, most-traded first (the busiest underlyings list the
   * most strikes), then by code for a stable order.
   */
  underlyings(board: readonly OptionSummary[], now: Temporal.Instant): OptionUnderlying[] {
    const byFamily = new Map<string, OptionSummary[]>()
    for (const option of board) {
      const group = byFamily.get(option.underlyingFamily)
      if (group) group.push(option)
      else byFamily.set(option.underlyingFamily, [option])
    }
    const result: OptionUnderlying[] = []
    for (const [family, options] of byFamily) {
      const expirations = new Map<string, Temporal.Instant>()
      for (const option of options) if (option.expiration) expirations.set(option.expiration.toString(), option.expiration)
      let nearest: Temporal.Instant | null = null
      for (const expiration of expirations.values()) {
        if (Temporal.Instant.compare(expiration, now) < 0) continue
        if (nearest == null || Temporal.Instant.compare(expiration, nearest) < 0) nearest = expiration
      }
      result.push({
        family,
        displayName: family,
        optionCount: options.length,
        expirationCount: expirations.size,
        nearestExpiration: nearest,
      })
    }
    return result.sort(
      (a, b) => (b.optionCount ?? 0) - (a.optionCount ?? 0) || (a.family < b.family ? -1 : a.family > b.family ? 1 : 0),
    )
  },
}
