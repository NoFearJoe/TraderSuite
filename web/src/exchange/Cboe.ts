import { Temporal } from 'temporal-polyfill'
import { Decimal, ONE, ZERO } from '../core/decimal'
import type { OptionType } from '../core/options/OptionInstrument'
import type { OptionChainProviding, OptionSummary, OptionUnderlying } from './Capabilities'
import { ExchangeError } from './ExchangeTypes'
import {
  asObject,
  buildUrl,
  decoding,
  defaultBaseUrl,
  FetchTransport,
  intOrNull,
  lenientDecimal,
  parseExactJson,
  plainText,
  requireSuccess,
} from './Http'
import type { HttpTransport } from './Http'

/**
 * One option row from Cboe's delayed-quotes chain feed. The instrument is encoded as an OCC symbol
 * ("SPX260717C04575000"); quote fields are ~15-minute-delayed. A malformed quote cell is null: a
 * bad cell must lose only its own value, not the whole ~13 MB chain.
 */
export interface CboeOptionRow {
  readonly option: string
  readonly bid?: Decimal | null
  readonly ask?: Decimal | null
  readonly lastTradePrice?: Decimal | null
}

/** The chain document: every listed option of one underlying. */
export interface CboeChainDocument {
  readonly data: { readonly options: CboeOptionRow[] }
}

/** Decodes a chain document; a missing `data.options` is a decoding error, a bad row is skipped. */
export function decodeCboeChain(json: string): CboeChainDocument {
  const options = asObject(asObject(parseExactJson(json))?.data)?.options
  if (!Array.isArray(options)) throw ExchangeError.decoding('Cboe chain without data.options')
  const rows: CboeOptionRow[] = []
  for (const raw of options) {
    const row = asObject(raw)
    if (row == null || typeof row.option !== 'string') continue
    rows.push({
      option: row.option,
      bid: lenientDecimal(row.bid),
      ask: lenientDecimal(row.ask),
      lastTradePrice: lenientDecimal(row.last_trade_price),
    })
  }
  return { data: { options: rows } }
}

/** The quote document's `data.current_price`; null when absent or malformed. */
export function decodeCboeQuote(json: string): Decimal | null {
  const data = asObject(asObject(parseExactJson(json))?.data)
  if (data == null) throw ExchangeError.decoding('Cboe quote without data')
  return lenientDecimal(data.current_price)
}

/** One parsed OCC symbol. */
export interface OCCSymbol {
  readonly root: string
  readonly expiration: Temporal.Instant
  readonly type: OptionType
  readonly strike: Decimal
}

/** US equity/index options expire on their date's New York close. */
const CBOE_ZONE = 'America/New_York'
const CLOSE_HOUR = 16
const HALF = new Decimal('0.5')
const MIN_STEP = new Decimal('0.01')

// A chain is 30k rows over a few dozen dates, and zone math costs real time per row.
const expirations = new Map<string, Temporal.Instant | null>()
const expirationLabels = new Map<string, string>()

function expirationOf(datePart: string): Temporal.Instant | null {
  const cached = expirations.get(datePart)
  if (cached !== undefined) return cached
  let result: Temporal.Instant | null
  try {
    result = Temporal.PlainDateTime.from(
      {
        year: 2000 + Number(datePart.slice(0, 2)),
        month: Number(datePart.slice(2, 4)),
        day: Number(datePart.slice(4, 6)),
        hour: CLOSE_HOUR,
      },
      { overflow: 'reject' },
    )
      .toZonedDateTime(CBOE_ZONE)
      .toInstant()
  } catch {
    result = null
  }
  expirations.set(datePart, result)
  return result
}

const isDigits = (s: string) => /^\d+$/.test(s)

/**
 * Pure functions mapping Cboe delayed-quotes documents to domain types.
 *
 * OCC symbol anatomy, parsed FROM THE END (the root's length varies: "SPX" vs weekly "SPXW"):
 * …root + yymmdd + C|P + strike×1000 in 8 digits, e.g. "SPXW260717C04575000" = SPXW, 2026-07-17,
 * call, strike 4575.
 */
export const CboeParsing = {
  /**
   * Cboe has no "list all underlyings" endpoint — the board is a curated list of the most liquid
   * option underlyings. Indices carry the feed's "_" prefix; the display name is what the row shows.
   */
  curatedUnderlyings: [
    { family: '_SPX', displayName: 'S&P 500 Index (SPX)' },
    { family: '_XSP', displayName: 'Mini-SPX Index (XSP)' },
    { family: 'SPY', displayName: 'SPDR S&P 500 ETF' },
    { family: 'QQQ', displayName: 'Invesco Nasdaq-100 ETF' },
    { family: 'IWM', displayName: 'iShares Russell 2000 ETF' },
    { family: 'GLD', displayName: 'SPDR Gold Shares' },
    { family: 'AAPL', displayName: 'Apple' },
    { family: 'MSFT', displayName: 'Microsoft' },
    { family: 'NVDA', displayName: 'NVIDIA' },
    { family: 'TSLA', displayName: 'Tesla' },
    { family: 'AMZN', displayName: 'Amazon' },
    { family: 'META', displayName: 'Meta Platforms' },
    { family: 'GOOGL', displayName: 'Alphabet' },
  ] as readonly OptionUnderlying[],

  zone: CBOE_ZONE,

  /** Parse an OCC option symbol from the end (variable-length root). */
  parseOCC(symbol: string): OCCSymbol | null {
    if (symbol.length <= 15) return null
    const strikePart = symbol.slice(-8)
    const datePart = symbol.slice(0, -9).slice(-6)
    const root = symbol.slice(0, -15)
    if (!isDigits(strikePart) || !isDigits(datePart)) return null
    let type: OptionType
    switch (symbol[symbol.length - 9]) {
      case 'C': type = 'CALL'; break
      case 'P': type = 'PUT'; break
      default: return null
    }
    const expiration = expirationOf(datePart)
    if (expiration == null) return null
    // Thousandths by definition: exact without a division.
    const thousandths = intOrNull(strikePart)
    if (thousandths == null) return null
    return { root, expiration, type, strike: new Decimal(thousandths).div(1000) }
  },

  /**
   * The chain of one underlying. Premiums are quoted in USD per share with a 100× contract
   * multiplier — minStep 0.01 / stepPrice 1 makes the app's point value (stepPrice/minStep)
   * exactly 100. No margins: these are premium-style options (buyers pay the premium upfront;
   * short sizing is honestly unavailable without a margin figure).
   */
  summaries(underlying: string, document: CboeChainDocument): OptionSummary[] {
    const result: OptionSummary[] = []
    for (const row of document.data.options) {
      const occ = CboeParsing.parseOCC(row.option)
      if (occ == null) continue
      result.push({
        symbol: row.option,
        displayName: CboeParsing.displayName(occ),
        type: occ.type,
        strike: occ.strike,
        underlyingSymbol: underlying,
        underlyingFamily: underlying,
        expiration: occ.expiration,
        minStep: MIN_STEP,
        stepPrice: ONE,
        marginBuy: null,
        marginSell: null,
        exchangeFeePerSide: ZERO,
        exerciseFee: ZERO,
        referencePremium: CboeParsing.referencePremium(row),
      })
    }
    return result
  },

  /** "SPXW 4575 C · 2026-07-17" — locale-neutral, built from the OCC parts. */
  displayName(occ: OCCSymbol): string {
    const key = occ.expiration.toString()
    let date = expirationLabels.get(key)
    if (date == null) {
      date = occ.expiration.toZonedDateTimeISO(CBOE_ZONE).toPlainDate().toString()
      expirationLabels.set(key, date)
    }
    const letter = occ.type === 'CALL' ? 'C' : 'P'
    return `${occ.root} ${plainText(occ.strike)} ${letter} · ${date}`
  },

  /**
   * Delayed mid of bid/ask, else the last trade; null when the row has neither (zeros mean
   * "no quote" in this feed).
   */
  referencePremium(row: CboeOptionRow): Decimal | null {
    const { bid, ask } = row
    if (bid != null && ask != null && bid.gt(0) && ask.gt(0)) return bid.plus(ask).times(HALF)
    const last = row.lastTradePrice
    return last != null && last.gt(0) ? last : null
  },
}

/**
 * Thin client over Cboe's public delayed-quotes CDN (`cdn.cboe.com/api/global/delayed_quotes/`).
 * Free and unauthenticated; data is delayed ~15 minutes. Served by Cboe itself and stable for
 * years, but NOT a documented API — parse defensively.
 *
 * The CDN sends no CORS headers: in a browser the default base is the same-origin proxy path
 * `/api/cboe/` (see `proxy/worker.ts`); Node and tests call the CDN directly.
 *
 * Symbols: indices are prefixed with "_" ("_SPX", "_XSP"), equities/ETFs are plain tickers. A chain
 * document for SPX is ~13 MB (~30k rows) — always fetch per underlying, never in bulk.
 */
export class CboeClient {
  static readonly BASE_URL = 'https://cdn.cboe.com/api/global/delayed_quotes/'
  static readonly PROXY_BASE_URL = '/api/cboe/'

  private readonly transport: HttpTransport
  private readonly baseUrl: string

  constructor(
    transport: HttpTransport = FetchTransport.shared,
    baseUrl: string = defaultBaseUrl(CboeClient.BASE_URL, CboeClient.PROXY_BASE_URL),
  ) {
    this.transport = transport
    this.baseUrl = baseUrl
  }

  /** The full option chain of one underlying. */
  async fetchChain(symbol: string): Promise<CboeChainDocument> {
    return decodeCboeChain(await this.fetch(`options/${symbol}.json`))
  }

  /** The underlying's delayed price alone — a tiny document. */
  async fetchQuote(symbol: string): Promise<Decimal | null> {
    return decodeCboeQuote(await this.fetch(`quotes/${symbol}.json`))
  }

  private async fetch(path: string): Promise<string> {
    const response = await this.transport.get(buildUrl(this.baseUrl, path), { Accept: 'application/json' })
    // 404 = Cboe doesn't serve this underlying.
    if (response.status === 404) throw ExchangeError.instrumentNotFound(path)
    return requireSuccess(response).body
  }
}

/**
 * US index/equity options over Cboe's public delayed-quotes CDN. The board is a curated list of
 * liquid underlyings; each chain is one per-underlying fetch. Quotes are only REFERENCE material —
 * premiums stay typed manually, the app's native mode.
 */
export class CboeOptions implements OptionChainProviding {
  private readonly client: CboeClient

  constructor(client: CboeClient) {
    this.client = client
  }

  /** Static and instant: no "list everything" endpoint, and counts load with the chain instead. */
  async fetchOptionUnderlyings(): Promise<OptionUnderlying[]> {
    return [...CboeParsing.curatedUnderlyings]
  }

  async fetchOptionChain(underlyingAsset: string): Promise<OptionSummary[]> {
    const document = await this.client.fetchChain(underlyingAsset)
    return decoding(() => CboeParsing.summaries(underlyingAsset, document))
  }

  async fetchUnderlyingPrice(symbol: string): Promise<Decimal | null> {
    const price = await this.client.fetchQuote(symbol)
    return price != null && price.gt(0) ? price : null
  }
}
