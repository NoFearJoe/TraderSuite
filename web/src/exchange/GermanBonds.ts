import { Temporal } from 'temporal-polyfill'
import type { BondCashFlow } from '../core/bonds/BondCashFlow'
import type { YieldCompounding } from '../core/bonds/BondMath'
import { Decimal, over, ZERO } from '../core/decimal'
import type { BondIssuer, BondPrice, BondProviding, BondSchedule, BondSummary } from './Capabilities'
import { compareExpirations, ExchangeError } from './ExchangeTypes'
import {
  asObject,
  buildUrl,
  decimalOrNull,
  decoding,
  defaultBaseUrl,
  FetchTransport,
  getRetrying,
  JsonNumber,
  lenientDecimal,
  parseExactJson,
  plainText,
  requireSuccess,
} from './Http'
import type { HttpTransport } from './Http'

/**
 * One instrument-reference document from ESMA FIRDS (one exists per trading venue and publication
 * snapshot — dedupe by ISIN, newest publication wins).
 *
 * GOTCHA: the index is schema-loose — `bnd_fixed_rate` arrives as a JSON NUMBER on some documents
 * and a STRING on others, so every field decodes leniently (a malformed field drops that doc, never
 * the whole response).
 */
export interface FIRDSBondDoc {
  readonly isin?: string | null
  readonly fullName?: string | null
  readonly maturityDate?: string | null
  /** Coupon rate in percent. */
  readonly fixedRate?: Decimal | null
  readonly publicationDate?: string | null
}

/** Kotlin `FIRDSBondDocSerializer`: one decoded JSON doc, every field lenient. */
export function decodeFIRDSBondDoc(value: unknown): FIRDSBondDoc {
  const fields = asObject(value)
  if (fields == null) return {}
  const text = (name: string) => (typeof fields[name] === 'string' ? (fields[name] as string) : null)
  const rate = fields.bnd_fixed_rate
  return {
    isin: text('isin'),
    fullName: text('gnr_full_name'),
    maturityDate: text('bnd_maturity_date'),
    fixedRate: rate instanceof JsonNumber || typeof rate === 'string' ? lenientDecimal(rate) : null,
    publicationDate: text('publication_date'),
  }
}

/** A JSON array of docs (for tests and callers holding raw docs). */
export function decodeFIRDSBondDocs(json: string): FIRDSBondDoc[] {
  const root = parseExactJson(json)
  if (!Array.isArray(root)) throw ExchangeError.decoding('FIRDS docs are not an array')
  return root.map(decodeFIRDSBondDoc)
}

/** The Bund's issuer LEI — the FIRDS list query key. */
const BUND_LEI = '529900AQBND3S6YJLY83'
const FACE = new Decimal(100)
const DAY_MS = 86_400_000

/** Name markers of instruments that are NOT plain fixed-coupon bonds. */
const EXCLUDED_MARKERS = [
  'DBRR', 'DBRS', 'DBRI', // STRIPS bodies/coupons, linkers
  'BUBILL', 'UNV.SCHATZ', // discount money-market paper
  'O.ZINSSCH', 'KUPONS PER', // stripped principal / coupon lines
  'STRIP', // "Bund STRIP 27", "Bund Kapitalstrip 40"
  'INFLATIONSINDEX',
]

/** First words of the names plain federal bonds actually carry. */
const FEDERAL_NAMES = new Set(['DBR', 'OBL', 'BKO'])

/**
 * Long-form names. Only with a coupon: at zero they are STRIPS in this feed
 * ("Bundesrepublik Deutschland  Bond", rate 0), while real zero-coupon issues are named
 * "DBR 0 15/08/30".
 */
const FEDERAL_NAMES_WITH_COUPON = new Set(['BUND', 'BUNDESREP', 'BUNDESREPUBLIK', 'BUNDESOBL', 'BUNDESSCHATZANW'])

const isAfter = (a: Temporal.Instant, b: Temporal.Instant) => Temporal.Instant.compare(a, b) > 0

/** Java `ChronoUnit.DAYS.between(Instant, Instant)`: whole 24-hour days, truncated. */
const daysBetween = (from: Temporal.Instant, to: Temporal.Instant) =>
  Math.trunc((to.epochMilliseconds - from.epochMilliseconds) / DAY_MS)

const minusOneYearUtc = (instant: Temporal.Instant) =>
  instant.toZonedDateTimeISO('UTC').subtract({ years: 1 }).toInstant()

/**
 * Pure functions mapping ESMA FIRDS reference docs and Bundesbank BBSSY price rows to domain types
 * for German federal securities.
 *
 * Bund/Bobl/Schatz pay ONE annual coupon on the maturity anniversary and have no amortization or
 * offers, so the schedule is generated locally. STRIPS, inflation linkers and discount bills are
 * excluded — different math. The issuer query also returns paper of other issuers (NRW, KfW,
 * corporates with maturity 9999-12-31; verified live 2026-11-04), so the name must also identify a
 * federal bond: see `isPlainFederalBond`.
 */
export const GermanBondParsing = {
  BUND_LEI,

  /** FIRDS instants are UTC midnights, with or without fractional seconds. */
  parseDate(raw: string | null | undefined): Temporal.Instant | null {
    if (raw == null || raw === '') return null
    try {
      return Temporal.Instant.from(raw)
    } catch {
      return null
    }
  },

  isExcluded(name: string): boolean {
    const upper = name.toUpperCase()
    return EXCLUDED_MARKERS.some((marker) => upper.includes(marker))
  },

  /** A plain fixed-coupon bond of the Federal Republic, judged by its name. */
  isPlainFederalBond(name: string, rate: Decimal): boolean {
    if (GermanBondParsing.isExcluded(name)) return false
    const word = /^\p{L}*/u.exec(name.toUpperCase())![0]
    return FEDERAL_NAMES.has(word) || (rate.gt(0) && FEDERAL_NAMES_WITH_COUPON.has(word))
  },

  /**
   * Outstanding fixed-coupon issues: per-venue docs deduped by ISIN (newest publication wins),
   * matured and non-vanilla rows dropped.
   */
  summaries(docs: readonly FIRDSBondDoc[], now: Temporal.Instant): BondSummary[] {
    const newestByIsin = new Map<string, FIRDSBondDoc>()
    for (const doc of docs) {
      const isin = doc.isin
      if (!isin) continue
      const name = doc.fullName
      const rate = doc.fixedRate
      if (name == null || rate == null) continue
      if (!GermanBondParsing.isPlainFederalBond(name, rate)) continue
      const maturity = GermanBondParsing.parseDate(doc.maturityDate)
      if (maturity == null || !isAfter(maturity, now)) continue
      const current = newestByIsin.get(isin)
      if (current != null && (current.publicationDate ?? '') >= (doc.publicationDate ?? '')) continue
      newestByIsin.set(isin, doc)
    }
    return [...newestByIsin.values()]
      .map((doc) => GermanBondParsing.summary(doc, now))
      .filter((summary): summary is BondSummary => summary != null)
      .sort((a, b) => compareExpirations(a.maturityDate, b.maturityDate))
  },

  summary(doc: FIRDSBondDoc, now: Temporal.Instant): BondSummary | null {
    const isin = doc.isin
    if (isin == null) return null
    const maturity = GermanBondParsing.parseDate(doc.maturityDate)
    if (maturity == null) return null
    const rate = doc.fixedRate
    if (rate == null) return null
    const schedule = GermanBondParsing.schedule(maturity, rate, now)
    const paysCoupons = rate.gt(0)
    return {
      symbol: isin,
      isin,
      displayName: GermanBondParsing.displayName(doc.fullName ?? '', rate, maturity),
      faceValue: FACE,
      currencyCode: 'EUR',
      couponValue: paysCoupons ? rate : null, // one annual coupon per 100 face
      couponPercent: rate,
      couponPeriodDays: paysCoupons ? 365 : null,
      nextCouponDate: schedule.flows.find((it) => it.kind === 'COUPON' && isAfter(it.date, now))?.date ?? null,
      maturityDate: maturity,
      offerDate: null,
      buybackPrice: null,
      accruedInterest: GermanBondParsing.accrued(schedule, rate, now),
      listingLevel: null,
      category: 'GOVERNMENT',
      couponType: 'FIXED',
      isAmortizing: false,
    }
  },

  /**
   * "Bund 2.5% · 08/2046" — built from reference data (the feed's names are inconsistent:
   * "DBR 0 15/11/27", "Bund 41", "Bundesobl.Ser.193…").
   */
  displayName(fullName: string, rate: Decimal, maturity: Temporal.Instant): string {
    const upper = fullName.toUpperCase()
    const kind = upper.includes('OBL')
      ? 'Bobl'
      : upper.includes('BKO') || upper.includes('SCHATZANW')
        ? 'Schatz'
        : 'Bund'
    const date = maturity.toZonedDateTimeISO('UTC')
    return `${kind} ${plainText(rate)}% · ${String(date.month).padStart(2, '0')}/${date.year}`
  },

  /**
   * The schedule, generated: ONE coupon of the rate per 100 face each year on the maturity
   * anniversary, plus the principal. Reaches ~400 days into the past so НКД always has the
   * previous coupon to anchor on.
   */
  schedule(maturity: Temporal.Instant, ratePercent: Decimal, now: Temporal.Instant): BondSchedule {
    const flows: BondCashFlow[] = []
    if (ratePercent.gt(0)) {
      const earlier = Temporal.Instant.compare(now, maturity) <= 0 ? now : maturity
      const floor = earlier.subtract({ hours: 400 * 24 })
      const dates: Temporal.Instant[] = []
      let cursor = maturity.toZonedDateTimeISO('UTC')
      while (isAfter(cursor.toInstant(), floor)) {
        dates.push(cursor.toInstant())
        cursor = cursor.subtract({ years: 1 })
      }
      dates.sort(Temporal.Instant.compare)
      for (const date of dates) flows.push({ date, amount: ratePercent, kind: 'COUPON' })
    }
    flows.push({ date: maturity, amount: FACE, kind: 'PRINCIPAL' })
    return { flows, hasUndeterminedCoupons: false }
  },

  /**
   * НКД per 100 face at [now]: the elapsed fraction of the running annual coupon, actual/actual
   * in whole calendar days (the ICMA convention).
   */
  accrued(schedule: BondSchedule, ratePercent: Decimal, now: Temporal.Instant): Decimal | null {
    if (ratePercent.lte(0)) return ZERO
    const next = schedule.flows.find((it) => it.kind === 'COUPON' && isAfter(it.date, now))?.date
    if (next == null) return null
    const previous = minusOneYearUtc(next)
    if (isAfter(previous, now)) return ZERO
    const periodDays = daysBetween(previous, next)
    if (periodDays <= 0) return ZERO
    const elapsedDays = daysBetween(previous, now)
    return over(ratePercent.times(elapsedDays), new Decimal(periodDays))
  },

  /**
   * Latest clean price (percent of face) + relative day change per ISIN from a BBSSY CSV.
   * Holiday observations ("." values) are skipped.
   */
  parsePrices(csv: string): Map<string, BondPrice> {
    // Kotlin's lineSequence splits on \n, \r\n and \r.
    const lines = csv.split(/\r\n|\n|\r/).filter((line) => line.length > 0)
    const result = new Map<string, BondPrice>()
    const header = lines[0]
    if (header == null) return result
    // German responses use ';', English ones (a browser sends its Accept-Language) ',' with quoted
    // titles that contain commas, so detect the delimiter and honour quotes.
    const delimiter = header.includes(';') ? ';' : ','
    const columns = splitCsvLine(header, delimiter).map((it) => it.replace(/^[﻿" ]+|[﻿" ]+$/g, ''))
    const isinIndex = columns.indexOf('BBK_SEIS_ISIN')
    const itemIndex = columns.indexOf('BBK_SEIS_ITEM')
    const dateIndex = columns.indexOf('TIME_PERIOD')
    const valueIndex = columns.indexOf('OBS_VALUE')
    if (Math.min(isinIndex, itemIndex, dateIndex, valueIndex) < 0) return result
    const maxIndex = Math.max(isinIndex, itemIndex, dateIndex, valueIndex)

    const seriesByIsin = new Map<string, [string, Decimal][]>()
    for (const line of lines.slice(1)) {
      const cells = splitCsvLine(line, delimiter)
      if (cells.length <= maxIndex || cells[itemIndex] !== 'KCP') continue
      const value = decimalOrNull(cells[valueIndex])
      if (value == null || value.lte(0)) continue
      const series = seriesByIsin.get(cells[isinIndex])
      if (series) series.push([cells[dateIndex], value])
      else seriesByIsin.set(cells[isinIndex], [[cells[dateIndex], value]])
    }

    for (const [isin, observations] of seriesByIsin) {
      const ordered = observations
        .slice()
        .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
        .map((it) => it[1])
      const last = ordered[ordered.length - 1]
      const previous = ordered.length >= 2 ? ordered[ordered.length - 2] : null
      const change = previous != null ? over(last.minus(previous), previous).times(FACE) : null
      result.set(isin, { percent: last, changePercent: change })
    }
    return result
  },
}

/** One CSV line split on [delimiter], quotes removed ("" inside quotes is a literal quote). */
function splitCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const char = line[i]
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') { cell += '"'; i++ }
      else if (char === '"') quoted = false
      else cell += char
    } else if (char === '"') quoted = true
    else if (char === delimiter) { cells.push(cell); cell = '' }
    else cell += char
  }
  cells.push(cell)
  return cells
}

const FIELDS = 'isin,gnr_full_name,bnd_maturity_date,bnd_fixed_rate,publication_date'

/**
 * Thin client over the public ESMA FIRDS Solr index — the EU's instrument reference register (exact
 * maturity dates and coupon rates per ISIN, which the Bundesbank price feed lacks). Free and
 * unauthenticated.
 *
 * The index sends no CORS headers: in a browser the default base is the same-origin proxy path
 * `/api/firds/` (see `proxy/worker.ts`); Node and tests call ESMA directly.
 *
 * GOTCHA (verified live 2026-07-07): the Solr `NOW` keyword matches nothing on this index — date
 * ranges must use explicit ISO instants.
 * GOTCHA: ESMA's Solr intermittently answers 5xx (504 under load even for queries that normally take
 * <1s) — transient failures are retried; do NOT "fix" this by reshaping the query.
 */
export class FIRDSClient {
  static readonly BASE_URL = 'https://registers.esma.europa.eu/solr/esma_registers_firds/select'
  static readonly PROXY_BASE_URL = '/api/firds/esma_registers_firds/select'

  private readonly transport: HttpTransport
  private readonly baseUrl: string

  constructor(
    transport: HttpTransport = FetchTransport.shared,
    baseUrl: string = defaultBaseUrl(FIRDSClient.BASE_URL, FIRDSClient.PROXY_BASE_URL),
  ) {
    this.transport = transport
    this.baseUrl = baseUrl
  }

  /**
   * Every not-yet-matured bond of one issuer (by LEI), one doc per ISIN (Solr grouping collapses
   * the per-venue duplicates server-side).
   */
  async fetchIssuerBonds(lei: string, maturedAfter: Temporal.Instant): Promise<FIRDSBondDoc[]> {
    const instant = maturedAfter.round({ smallestUnit: 'second', roundingMode: 'trunc' }).toString()
    const body = await this.fetch([
      ['q', `lei:${lei} AND type_s:parent AND bnd_maturity_date:[${instant} TO *]`],
      ['rows', '400'],
      ['fl', FIELDS],
      ['group', 'true'],
      ['group.field', 'isin'],
      ['group.limit', '1'],
      ['sort', 'publication_date desc'],
    ])
    return decoding(() => {
      const groups = asObject(asObject(asObject(parseExactJson(body))?.grouped)?.isin)?.groups
      if (!Array.isArray(groups)) throw ExchangeError.decoding('FIRDS answer without grouped.isin.groups')
      return groups.flatMap((group) => docList(asObject(group)?.doclist))
    })
  }

  /** Every venue/snapshot doc of one ISIN (caller picks the newest). */
  async fetchBond(isin: string): Promise<FIRDSBondDoc[]> {
    const body = await this.fetch([
      ['q', `isin:${isin} AND type_s:parent`],
      ['rows', '10'],
      ['fl', FIELDS],
      ['sort', 'publication_date desc'],
    ])
    return decoding(() => docList(asObject(parseExactJson(body))?.response))
  }

  private async fetch(query: [string, string][]): Promise<string> {
    const url = buildUrl(this.baseUrl, '', [...query, ['wt', 'json']])
    const response = await getRetrying(this.transport, {
      url,
      headers: { Accept: 'application/json' },
      attempts: 3,
      unavailable: 'FIRDS unavailable',
    })
    return requireSuccess(response).body
  }
}

function docList(value: unknown): FIRDSBondDoc[] {
  const docs = asObject(value)?.docs
  if (!Array.isArray(docs)) throw ExchangeError.decoding('FIRDS answer without docs')
  return docs.map(decodeFIRDSBondDoc)
}

/**
 * Thin client over the Bundesbank open statistics API (SDMX REST), dataset BBSSY — daily prices of
 * listed Federal securities by ISIN. Free and unauthenticated; sends CORS headers, so the browser
 * calls it directly.
 *
 * GOTCHAS (verified live 2026-07-07):
 * - The API is picky about `Accept`: anything but an exact SDMX media type gets HTTP 406.
 * - `lastNObservations` is ignored — bound the response with `startPeriod`.
 * - Series key: D.{ITEM}.EUR.{CLASS}.{ISIN}.{RATING}; ITEM `KCP` = clean price in percent of face,
 *   `KDP` = dirty price; `+` ORs values inside a dimension, an empty position wildcards it.
 * - Non-trading days come as observations with value "." — skip them.
 */
export class BundesbankClient {
  static readonly BASE_URL = 'https://api.statistiken.bundesbank.de/rest/data/BBSSY/'

  private readonly transport: HttpTransport
  private readonly baseUrl: string

  constructor(transport: HttpTransport = FetchTransport.shared, baseUrl = BundesbankClient.BASE_URL) {
    this.transport = transport
    this.baseUrl = baseUrl
  }

  /**
   * Raw CSV of daily CLEAN prices (percent of face) for the ISINs since [startPeriod] — one
   * batched request for the whole watch list. A 404 means none of the series exist (e.g. brand-new
   * ISINs the Bundesbank does not track yet): that's "no prices", not an error.
   */
  async fetchCleanPrices(isins: readonly string[], startPeriod: string): Promise<string> {
    const key = `D.KCP.EUR..${isins.join('+')}.`
    const response = await getRetrying(this.transport, {
      url: buildUrl(this.baseUrl, key, [['startPeriod', startPeriod]]),
      headers: { Accept: 'application/vnd.sdmx.data+csv;version=1.0.0' },
      attempts: 2,
      unavailable: 'Bundesbank unavailable',
    })
    return response.status === 404 ? '' : requireSuccess(response).body
  }
}

/**
 * German federal securities (Bund/Bobl/Schatz). Reference data comes from ESMA FIRDS (exact
 * maturities and coupons), daily prices from the Bundesbank BBSSY dataset. Yields follow the ICMA
 * effective-annual convention.
 */
export class GermanBonds implements BondProviding {
  readonly yieldCompounding: YieldCompounding = 'ANNUAL'
  private readonly firds: FIRDSClient
  private readonly bundesbank: BundesbankClient

  constructor(firds: FIRDSClient, bundesbank: BundesbankClient) {
    this.firds = firds
    this.bundesbank = bundesbank
  }

  async fetchBonds(): Promise<BondSummary[]> {
    const now = Temporal.Now.instant()
    return GermanBondParsing.summaries(await this.firds.fetchIssuerBonds(BUND_LEI, now), now)
  }

  async fetchBond(symbol: string): Promise<BondSummary | null> {
    return GermanBondParsing.summaries(await this.firds.fetchBond(symbol), Temporal.Now.instant())[0] ?? null
  }

  async fetchBondSchedule(symbol: string): Promise<BondSchedule> {
    const summary = await this.fetchBond(symbol)
    const maturity = summary?.maturityDate
    const rate = summary?.couponPercent
    if (maturity == null || rate == null) throw ExchangeError.instrumentNotFound(symbol)
    return GermanBondParsing.schedule(maturity, rate, Temporal.Now.instant())
  }

  async fetchBondPrices(symbols: readonly string[]): Promise<Map<string, BondPrice>> {
    if (symbols.length === 0) return new Map()
    // A ~10-day window guarantees a last price plus the prior trading day for the change,
    // across weekends and holidays.
    const start = Temporal.Now.instant().subtract({ hours: 240 }).toZonedDateTimeISO('UTC').toPlainDate()
    return GermanBondParsing.parsePrices(await this.bundesbank.fetchCleanPrices(symbols, start.toString()))
  }

  /** Every bond here is the Federal Republic's: no request. */
  async fetchBondIssuers(symbols: readonly string[]): Promise<Map<string, BondIssuer>> {
    return new Map(symbols.map((symbol) => [symbol, BUND_ISSUER]))
  }
}

/** The issuer of every German federal bond, as FIRDS names it. */
export const BUND_ISSUER: BondIssuer = { id: BUND_LEI, name: 'Bundesrepublik Deutschland' }
