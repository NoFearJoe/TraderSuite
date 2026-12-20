import { Temporal } from 'temporal-polyfill'
import type { BondCashFlow } from '../core/bonds/BondCashFlow'
import type { YieldCompounding } from '../core/bonds/BondMath'
import { Decimal, over, ZERO } from '../core/decimal'
import type { BondIssuer, BondPrice, BondProviding, BondSchedule, BondSummary } from './Capabilities'
import { compareExpirations, ExchangeError } from './ExchangeTypes'
import { buildUrl, decimalOrNull, decoding, defaultBaseUrl, FetchTransport, requireSuccess, plainText } from './Http'
import type { HttpTransport } from './Http'

/**
 * One auction record from the TreasuryDirect securities API. Every field the API sends is a string;
 * parsing to domain types happens in `TreasuryParsing`. A security that was reopened appears once
 * PER AUCTION with the same CUSIP.
 */
export interface TDSecurityRecord {
  readonly cusip: string
  readonly securityType: string
  readonly interestRate?: string | null
  readonly maturityDate?: string | null
  readonly datedDate?: string | null
  readonly issueDate?: string | null
  /** "Yes"/"No" — inflation-linked issues sneak into type queries; excluded explicitly. */
  readonly tips?: string | null
}

const optionalString = (value: unknown): string | null => (typeof value === 'string' ? value : null)

/** Decodes the API's JSON array; a record without a CUSIP or type is a decoding error, as on Android. */
export function decodeTDSecurityRecords(json: string): TDSecurityRecord[] {
  return decoding(() => {
    const root: unknown = JSON.parse(json)
    if (!Array.isArray(root)) throw ExchangeError.decoding('TreasuryDirect answer is not an array')
    return root.map((raw: unknown) => {
      const record = raw as Record<string, unknown> | null
      if (record == null || typeof record.cusip !== 'string' || typeof record.securityType !== 'string') {
        throw ExchangeError.decoding('TreasuryDirect record without cusip/securityType')
      }
      return {
        cusip: record.cusip,
        securityType: record.securityType,
        interestRate: optionalString(record.interestRate),
        maturityDate: optionalString(record.maturityDate),
        datedDate: optionalString(record.datedDate),
        issueDate: optionalString(record.issueDate),
        tips: optionalString(record.tips),
      }
    })
  })
}

/** Treasury dates are calendar days in US Eastern time. */
const TREASURY_ZONE = 'America/New_York'
const TWO = new Decimal(2)
const FACE = new Decimal(100)
const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?$/

const isAfter = (a: Temporal.Instant, b: Temporal.Instant) => Temporal.Instant.compare(a, b) > 0

/**
 * Pure functions mapping TreasuryDirect auction records to domain types.
 *
 * US Treasuries pay EXACT semiannual coupons of rate/2 per 100 face and have no amortization or
 * offers, so the full schedule is generated locally. НКД is computed from the schedule too (the
 * feed's accrued is as of the auction's issue date, stale by construction).
 */
export const TreasuryParsing = {
  zone: TREASURY_ZONE,

  /** "yyyy-MM-ddTHH:mm:ss" as US Eastern wall time (Java's `LocalDateTime.parse`). */
  parseDate(raw: string | null | undefined): Temporal.Instant | null {
    if (raw == null || raw === '' || !LOCAL_DATE_TIME.test(raw)) return null
    try {
      return Temporal.PlainDateTime.from(raw, { overflow: 'reject' }).toZonedDateTime(TREASURY_ZONE).toInstant()
    } catch {
      return null
    }
  },

  parseDecimal(raw: string | null | undefined): Decimal | null {
    return decimalOrNull(raw)
  },

  /**
   * Outstanding fixed-coupon issues from a pile of auction records: reopenings deduped by CUSIP
   * (latest issue wins — freshest reference), matured and inflation-linked rows dropped.
   */
  summaries(records: readonly TDSecurityRecord[], now: Temporal.Instant): BondSummary[] {
    const latestByCusip = new Map<string, TDSecurityRecord>()
    for (const record of records) {
      if (record.tips === 'Yes') continue
      const maturity = TreasuryParsing.parseDate(record.maturityDate)
      if (maturity == null) continue
      if (!isAfter(maturity, now) || TreasuryParsing.parseDecimal(record.interestRate) == null) continue
      const current = latestByCusip.get(record.cusip)
      if (current != null) {
        // A missing issue date counts as the distant past (Kotlin `Instant.MIN`).
        const currentIssue = TreasuryParsing.parseDate(current.issueDate)
        const candidateIssue = TreasuryParsing.parseDate(record.issueDate)
        if (candidateIssue == null || (currentIssue != null && !isAfter(candidateIssue, currentIssue))) continue
      }
      latestByCusip.set(record.cusip, record)
    }
    return [...latestByCusip.values()]
      .map((record) => TreasuryParsing.summary(record, now))
      .filter((summary): summary is BondSummary => summary != null)
      .sort((a, b) => compareExpirations(a.maturityDate, b.maturityDate))
  },

  summary(record: TDSecurityRecord, now: Temporal.Instant): BondSummary | null {
    const maturity = TreasuryParsing.parseDate(record.maturityDate)
    if (maturity == null) return null
    const rate = TreasuryParsing.parseDecimal(record.interestRate)
    if (rate == null) return null
    const dated = TreasuryParsing.parseDate(record.datedDate)
    const schedule = TreasuryParsing.schedule(maturity, dated, rate)
    return {
      symbol: record.cusip,
      isin: null,
      displayName: TreasuryParsing.displayName(record.securityType, rate, maturity),
      faceValue: FACE,
      currencyCode: 'USD',
      couponValue: over(rate, TWO), // per 100 face, exact by convention
      couponPercent: rate,
      couponPeriodDays: 182,
      nextCouponDate: schedule.flows.find((it) => it.kind === 'COUPON' && isAfter(it.date, now))?.date ?? null,
      maturityDate: maturity,
      offerDate: null,
      buybackPrice: null,
      accruedInterest: TreasuryParsing.accrued({ schedule, ratePercent: rate, dated, now }),
      listingLevel: null,
      category: 'GOVERNMENT',
      couponType: 'FIXED',
      isAmortizing: false,
    }
  },

  /** "T-Note 4.375% · 05/2036" — locale-neutral, built from reference data. */
  displayName(type: string, rate: Decimal, maturity: Temporal.Instant): string {
    const prefix = type === 'Bond' ? 'T-Bond' : 'T-Note'
    const date = maturity.toZonedDateTimeISO(TREASURY_ZONE)
    return `${prefix} ${plainText(rate)}% · ${String(date.month).padStart(2, '0')}/${date.year}`
  },

  /**
   * The full coupon schedule, generated: semiannual dates anchored at the maturity and stepped
   * back to the dated date, each paying rate/2 per 100 face; the principal (100) redeems at
   * maturity. A note maturing on the last day of a month pays on month ends, so every date is
   * computed from the maturity itself: stepping from the previous date would drift
   * (Aug 31 -> Feb 28 -> Aug 28).
   */
  schedule(maturity: Temporal.Instant, datedDate: Temporal.Instant | null, ratePercent: Decimal): BondSchedule {
    const maturityInZone = maturity.toZonedDateTimeISO(TREASURY_ZONE)
    const start = datedDate ?? maturityInZone.subtract({ years: 31 }).toInstant()
    const isMonthEnd = maturityInZone.day === maturityInZone.daysInMonth
    const dates: Temporal.Instant[] = []
    for (let monthsBack = 0; ; monthsBack += 6) {
      const stepped = maturityInZone.subtract({ months: monthsBack })
      const date = (isMonthEnd ? stepped.with({ day: stepped.daysInMonth }) : stepped).toInstant()
      if (!isAfter(date, start)) break
      dates.push(date)
    }
    const coupon = over(ratePercent, TWO)
    dates.sort(Temporal.Instant.compare)
    const flows: BondCashFlow[] = dates.map((date) => ({ date, amount: coupon, kind: 'COUPON' }))
    flows.push({ date: maturity, amount: FACE, kind: 'PRINCIPAL' })
    return { flows, hasUndeterminedCoupons: false }
  },

  /**
   * НКД per 100 face at [now]: the elapsed fraction of the running coupon, actual/actual within
   * the period (the UST street convention).
   */
  accrued(args: {
    schedule: BondSchedule
    ratePercent: Decimal
    dated: Temporal.Instant | null
    now: Temporal.Instant
  }): Decimal | null {
    const { schedule, ratePercent, dated, now } = args
    const coupons = schedule.flows.filter((it) => it.kind === 'COUPON')
    const next = coupons.find((it) => isAfter(it.date, now))
    if (next == null) return null
    const previous = coupons.findLast((it) => !isAfter(it.date, now))?.date ?? dated
    if (previous == null || isAfter(previous, now)) return ZERO
    // Whole calendar days, not raw time intervals — a DST transition inside the period would
    // otherwise skew the fraction by an hour.
    const previousInZone = previous.toZonedDateTimeISO(TREASURY_ZONE)
    const periodDays = wholeDays(previousInZone, next.date.toZonedDateTimeISO(TREASURY_ZONE))
    if (periodDays <= 0) return ZERO
    const elapsedDays = wholeDays(previousInZone, now.toZonedDateTimeISO(TREASURY_ZONE))
    return over(over(ratePercent, TWO).times(elapsedDays), new Decimal(periodDays))
  },
}

/** Java `ChronoUnit.DAYS.between` for zoned date-times: whole local days, truncated. */
function wholeDays(from: Temporal.ZonedDateTime, to: Temporal.ZonedDateTime): number {
  return from.until(to, { largestUnit: 'day' }).days
}

/**
 * Thin client over the official TreasuryDirect securities API. Free and unauthenticated.
 *
 * The API sends no CORS headers: in a browser the default base is the same-origin proxy path
 * `/api/treasury/` (see `proxy/worker.ts`); Node and tests call TreasuryDirect directly.
 *
 * GOTCHA (verified live 2026-07-07): the `days` query parameter is IGNORED — a type query returns
 * the FULL auction history of that type (Notes ≈ 2k rows), so outstanding issues are filtered and
 * reopenings deduped client-side (`TreasuryParsing`).
 */
export class TreasuryDirectClient {
  static readonly BASE_URL = 'https://www.treasurydirect.gov/TA_WS/securities/search'
  static readonly PROXY_BASE_URL = '/api/treasury/securities/search'

  private readonly transport: HttpTransport
  private readonly baseUrl: string

  constructor(
    transport: HttpTransport = FetchTransport.shared,
    baseUrl: string = defaultBaseUrl(TreasuryDirectClient.BASE_URL, TreasuryDirectClient.PROXY_BASE_URL),
  ) {
    this.transport = transport
    this.baseUrl = baseUrl
  }

  /** Every auction record of one security type ("Note", "Bond"). */
  fetchSecurities(type: string): Promise<TDSecurityRecord[]> {
    return this.fetch(['type', type])
  }

  /** Every auction record (reopenings included) of one CUSIP. */
  fetchSecurity(cusip: string): Promise<TDSecurityRecord[]> {
    return this.fetch(['cusip', cusip])
  }

  private async fetch(filter: readonly [string, string]): Promise<TDSecurityRecord[]> {
    const url = buildUrl(this.baseUrl, '', [filter, ['format', 'json']])
    const response = requireSuccess(await this.transport.get(url, { Accept: 'application/json' }))
    return decodeTDSecurityRecords(response.body)
  }
}

const latestIssue = (a: TDSecurityRecord, b: TDSecurityRecord) => {
  const issueA = TreasuryParsing.parseDate(a.issueDate)
  const issueB = TreasuryParsing.parseDate(b.issueDate)
  if (issueA == null) return issueB == null ? 0 : -1
  if (issueB == null) return 1
  return Temporal.Instant.compare(issueA, issueB)
}

/**
 * US Treasuries over the official TreasuryDirect API. Reference data and schedules are complete;
 * there are NO secondary-market prices in the feed — prices are typed manually.
 */
export class TreasuryBonds implements BondProviding {
  /** The US Treasury market quotes semiannual bond-equivalent yields. */
  readonly yieldCompounding: YieldCompounding = 'SEMIANNUAL'
  private readonly client: TreasuryDirectClient

  constructor(client: TreasuryDirectClient) {
    this.client = client
  }

  async fetchBonds(): Promise<BondSummary[]> {
    // Fixed-coupon Notes + Bonds; TIPS/FRNs are separate types and stay excluded (variable
    // base/coupon breaks the fixed-schedule math).
    const [notes, bonds] = await Promise.all([this.client.fetchSecurities('Note'), this.client.fetchSecurities('Bond')])
    return TreasuryParsing.summaries([...notes, ...bonds], Temporal.Now.instant())
  }

  async fetchBond(symbol: string): Promise<BondSummary | null> {
    return TreasuryParsing.summaries(await this.client.fetchSecurity(symbol), Temporal.Now.instant())[0] ?? null
  }

  async fetchBondSchedule(symbol: string): Promise<BondSchedule> {
    // Kotlin's maxByOrNull: the first of equal maxima wins.
    let record: TDSecurityRecord | null = null
    for (const candidate of await this.client.fetchSecurity(symbol)) {
      if (candidate.tips === 'Yes') continue
      if (record == null || latestIssue(candidate, record) > 0) record = candidate
    }
    const maturity = TreasuryParsing.parseDate(record?.maturityDate)
    const rate = TreasuryParsing.parseDecimal(record?.interestRate)
    if (maturity == null || !isAfter(maturity, Temporal.Now.instant()) || rate == null) {
      throw ExchangeError.instrumentNotFound(symbol)
    }
    return TreasuryParsing.schedule(maturity, TreasuryParsing.parseDate(record?.datedDate), rate)
  }

  /** TreasuryDirect carries auction results only, no secondary market. */
  async fetchBondPrices(_symbols: readonly string[]): Promise<Map<string, BondPrice>> {
    return new Map()
  }

  /** Every security here is the US Treasury's: no request. */
  async fetchBondIssuers(symbols: readonly string[]): Promise<Map<string, BondIssuer>> {
    return new Map(symbols.map((symbol) => [symbol, TREASURY_ISSUER]))
  }
}

/** The issuer of every Treasury note and bond. */
export const TREASURY_ISSUER: BondIssuer = { id: 'US-TREASURY', name: 'U.S. Department of the Treasury' }
