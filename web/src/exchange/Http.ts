import { Decimal } from '../core/decimal'
import { ExchangeError } from './ExchangeTypes'

export interface HttpResponse {
  readonly status: number
  readonly body: string
}

/** Kotlin `HttpResponse.isSuccess`. */
export function isSuccess(response: HttpResponse): boolean {
  return response.status >= 200 && response.status <= 299
}

/**
 * The only door to the network. Implementations answer every HTTP status with a response and
 * throw `ExchangeError.network` when no response arrived.
 */
export interface HttpTransport {
  get(url: string, headers?: Readonly<Record<string, string>>): Promise<HttpResponse>
}

/**
 * `fetch`-based transport (Android's `OkHttpTransport`). The 60 s timeout matches the apps': ISS's
 * full bond list takes ~12 s to start. No cookies are sent: every source is public.
 */
export class FetchTransport implements HttpTransport {
  readonly timeoutMs: number
  private readonly fetcher: typeof fetch

  /** [fetcher]: the global `fetch` unless given (the live tests pass one that trusts MOEX's root). */
  constructor(timeoutMs = 60_000, fetcher: typeof fetch = (input, init) => fetch(input, init)) {
    this.timeoutMs = timeoutMs
    this.fetcher = fetcher
  }

  async get(url: string, headers: Readonly<Record<string, string>> = {}): Promise<HttpResponse> {
    let response: Response
    try {
      response = await this.fetcher(url, {
        headers,
        credentials: 'omit',
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch (e) {
      // A caller's cancellation is not a network failure: let it through untouched.
      if (e instanceof DOMException && e.name === 'AbortError') throw e
      throw ExchangeError.network(String(e))
    }
    try {
      return { status: response.status, body: await response.text() }
    } catch (e) {
      throw ExchangeError.network(String(e))
    }
  }

  /** One transport for the whole app. */
  static readonly shared: FetchTransport = new FetchTransport()
}

export function requireSuccess(response: HttpResponse): HttpResponse {
  if (!isSuccess(response)) throw ExchangeError.network(`HTTP ${response.status}`)
  return response
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * GET that retries transient failures (no response, or 5xx) with a growing backoff, for the public
 * statistics services that hiccup. Any other status goes back to the caller to interpret.
 */
export async function getRetrying(
  transport: HttpTransport,
  args: {
    url: string
    headers: Readonly<Record<string, string>>
    attempts: number
    unavailable: string
  },
): Promise<HttpResponse> {
  let lastError = ExchangeError.network(args.unavailable)
  for (let attempt = 0; attempt < args.attempts; attempt++) {
    if (attempt > 0) await sleep(attempt * 800)
    try {
      const response = await transport.get(args.url, args.headers)
      if (response.status < 500 || response.status > 599) return response
      lastError = ExchangeError.network(`HTTP ${response.status}`)
    } catch (e) {
      if (!(e instanceof ExchangeError) || e.kind !== 'network') throw e
      lastError = e
    }
  }
  throw lastError
}

/** Path characters that stay literal, as OkHttp leaves them: `+` must reach the Bundesbank unescaped. */
function encodePathSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/%(2B|2C|3A|40|21|24|26|27|28|29|2A|3B|3D)/gi, (_, hex: string) =>
    String.fromCharCode(parseInt(hex, 16)),
  )
}

/**
 * Builds a URL, percent-encoding the path and query values. [base] may be relative (a same-origin
 * proxy path such as `/api/cboe/`).
 */
export function buildUrl(base: string, path = '', query: ReadonlyArray<readonly [string, string]> = []): string {
  let url = base
  if (path.length > 0) {
    if (!url.endsWith('/')) url += '/'
    url += path.split('/').map(encodePathSegment).join('/')
  }
  if (query.length > 0) {
    url += '?' + query.map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`).join('&')
  }
  return url
}

/**
 * Picks the base URL for a source without CORS headers: the same-origin proxy path in a browser,
 * the real host elsewhere (Node, tests).
 */
export function defaultBaseUrl(direct: string, proxied: string): string {
  return typeof document !== 'undefined' ? proxied : direct
}

/** A JSON number with its exact source text, so money never passes through a double. */
export class JsonNumber {
  readonly source: string
  constructor(source: string) {
    this.source = source
  }
}

type SourceReviver = (key: string, value: unknown, context?: { source?: string }) => unknown

const exactNumbers: SourceReviver = (_key, value, context) =>
  typeof value === 'number' ? new JsonNumber(context?.source ?? String(value)) : value

/**
 * `JSON.parse` that keeps every number's exact source text as a [JsonNumber] (engines without
 * JSON source-text access fall back to the shortest round-trip text, exact for up to 15 digits).
 * Throws `ExchangeError.decoding` on malformed JSON.
 */
export function parseExactJson(json: string): unknown {
  return decoding(() => JSON.parse(json, exactNumbers as (key: string, value: unknown) => unknown))
}

/** Runs [decode]; a malformed document surfaces as `ExchangeError.decoding`. */
export function decoding<T>(decode: () => T): T {
  try {
    return decode()
  } catch (e) {
    if (e instanceof ExchangeError) throw e
    throw ExchangeError.decoding(String(e))
  }
}

const DECIMAL_TEXT = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/

/** Kotlin `String.toBigDecimalOrNull()`: plain or exponent decimal text, nothing else. */
export function decimalOrNull(text: string | null | undefined): Decimal | null {
  if (text == null || !DECIMAL_TEXT.test(text)) return null
  return new Decimal(text)
}

/** Kotlin `String.toIntOrNull()`. */
export function intOrNull(text: string): number | null {
  if (!/^[+-]?\d+$/.test(text)) return null
  const value = Number(text)
  return Number.isSafeInteger(value) ? value : null
}

/** A number for a display name: "2.5", not "2.50" or "1E+2". */
export function plainText(value: Decimal): string {
  return value.toString()
}

/** A lenient decimal from a JSON cell: a number or a numeric string; anything else is null. */
export function lenientDecimal(value: unknown): Decimal | null {
  if (value instanceof JsonNumber) return decimalOrNull(value.source)
  if (typeof value === 'number') return Number.isFinite(value) ? decimalOrNull(String(value)) : null
  if (typeof value === 'string') return decimalOrNull(value)
  return null
}

/** A JSON object as a record, else null. */
export function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof JsonNumber)
    ? (value as Record<string, unknown>)
    : null
}
