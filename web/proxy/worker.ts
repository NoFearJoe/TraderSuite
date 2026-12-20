/**
 * The web app's CORS proxy: a stateless, standard Fetch-API handler (Cloudflare Workers, Deno Deploy,
 * Vercel/Netlify edge, Bun — `export default { fetch }`). It stores nothing.
 *
 * The public sources a browser can't call directly go through it: three send no CORS headers
 * (checked 2026-11-06), and MOEX serves a certificate browsers don't trust (2026-11-25, see
 * `moexTls.ts`). The Bundesbank is called from the browser directly:
 *
 *   /api/moex/{ISS path}?…                     -> https://iss.moex.com/iss/{ISS path}?…
 *   /api/cboe/{options|quotes}/{SYMBOL}.json   -> https://cdn.cboe.com/api/global/delayed_quotes/…
 *   /api/treasury/securities/search?…          -> https://www.treasurydirect.gov/TA_WS/securities/search?…
 *   /api/firds/esma_registers_firds/select?…   -> https://registers.esma.europa.eu/solr/esma_registers_firds/select?…
 *
 * Rules: GET only (OPTIONS answers a preflight), exactly those upstream paths and query parameters,
 * no client headers or cookies forwarded (only `Accept`), no upstream cookies returned, a cache TTL
 * per source, permissive CORS (public data, no credentials).
 *
 * Cboe chains and TreasuryDirect searches are cut down to the fields the app reads: the SPX chain is
 * ~13 MB as published and ~2.4 MB cut, the Notes search ~13 MB and ~0.3 MB (measured 2026-11-08;
 * Yandex Cloud Functions answer at most 3.5 MB, API Gateway 2.5 MB), and the browser downloads far
 * less. The production deployment is Yandex Cloud (`yandex.ts`, `deploy/`).
 *
 * MOEX needs an upstream `fetch` that trusts the Russian Trusted Root CA for MOEX hosts: `handle`
 * takes it as its second argument (`yandex.ts` passes `moexTrustingFetch`); with the plain global
 * fetch the MOEX route answers 502. Its answers are not cut: ISS is asked for the columns the app
 * reads already, and re-encoding would lose the exact number text the app parses. The options board
 * is ~5.2 MB plain and ~0.65 MB gzipped (2026-11-25), so it fits Yandex's limits only gzipped,
 * which every browser accepts.
 *
 * The same prefixes are mapped by the Vite dev server (`vite.config.ts` `server.proxy`) for
 * `npm run dev`.
 */

interface Route {
  /** Upstream URL for the path after the route prefix, or null when the path is not allowed. */
  upstream(rest: string): string | null
  /** Query parameter names passed through; anything else is rejected. */
  params: ReadonlySet<string>
  /** Edge/browser cache lifetime of a successful answer, per path when it varies. */
  ttlSeconds: number | ((rest: string) => number)
  /** Rewrites a successful JSON answer; the path is the one after the route prefix. */
  transform?(rest: string, json: unknown): unknown
}

/** The chain row fields `decodeCboeChain` reads (`src/exchange/Cboe.ts`). */
const CBOE_ROW_FIELDS = ['option', 'bid', 'ask', 'last_trade_price']
/** The record fields `decodeTDSecurityRecords` reads (`src/exchange/Treasury.ts`). */
const TREASURY_FIELDS = ['cusip', 'securityType', 'interestRate', 'maturityDate', 'datedDate', 'issueDate', 'tips']

/** Each object row reduced to [fields]; anything else is left as is for the app's parser to judge. */
function pick(rows: unknown[], fields: readonly string[]): unknown[] {
  return rows.map((row) => {
    if (row == null || typeof row !== 'object' || Array.isArray(row)) return row
    const trimmed: Record<string, unknown> = {}
    for (const key of fields) {
      if (key in row) trimmed[key] = (row as Record<string, unknown>)[key]
    }
    return trimmed
  })
}

/** Keeps the chain document whole except the row fields the app never reads. */
export function trimCboeChain(json: unknown): unknown {
  const data = (json as { data?: { options?: unknown } } | null)?.data
  if (data == null || !Array.isArray(data.options)) return json
  return { ...(json as object), data: { ...data, options: pick(data.options, CBOE_ROW_FIELDS) } }
}

export function trimTreasurySearch(json: unknown): unknown {
  return Array.isArray(json) ? pick(json, TREASURY_FIELDS) : json
}

/** An ISS security id: letters, digits, `_` and `-` (SiZ6, SU26238RMFS4, USD000UTSTOM); no dots. */
const SECID = '[A-Za-z0-9_-]{1,40}'

/** The ISS documents the app reads (`src/exchange/MoexAdapter.ts`), and how long each keeps. */
const MOEX_PATHS: readonly (readonly [RegExp, number])[] = [
  // The contract lists: a new contract is listed a few times a month; option margins change daily.
  [/^engines\/futures\/markets\/(forts|options)\/securities\.json$/, 3600],
  // The bond list with its prices, and the favorites' prices (`securities=`): delayed 15 min anyway.
  [/^engines\/stock\/markets\/bonds\/securities\.json$/, 300],
  [new RegExp(`^securities/${SECID}/bondization\\.json$`), 6 * 3600],
  // The issuer of a bond (`securities.json?q=<SECID>`) and the ОФЗ zero-coupon curve (once a day).
  [/^securities\.json$/, 6 * 3600],
  [/^engines\/stock\/zcyc\.json$/, 3600],
  // One security: a futures spec (margins move intraday), a bond, an option's underlying price.
  [new RegExp(`^engines/(futures/markets/forts|stock/markets/bonds|stock/markets/index)/securities/${SECID}\\.json$`), 60],
  [new RegExp(`^engines/(stock/markets/shares/boards/TQBR|currency/markets/selt/boards/CETS)/securities/${SECID}\\.json$`), 60],
]

const moexPath = (rest: string) => MOEX_PATHS.find(([pattern]) => pattern.test(rest))

const ROUTES: Readonly<Record<string, Route>> = {
  '/api/moex/': {
    upstream: (rest) => (moexPath(rest) ? `https://iss.moex.com/iss/${rest}` : null),
    params: new Set([
      'iss.meta', 'iss.only', 'securities.columns', 'marketdata.columns', 'marketdata_yields.columns', 'securities', 'limit',
      'start', 'q',
    ]),
    ttlSeconds: (rest) => moexPath(rest)?.[1] ?? 60,
  },
  // Cboe's delayed quotes: ~15-min delayed anyway, a minute of caching costs nothing. The CDN
  // 307-redirects to cdn-api.cboe.com; fetch follows it.
  '/api/cboe/': {
    upstream: (rest) =>
      /^(options|quotes)\/_?[A-Z0-9.]{1,12}\.json$/.test(rest)
        ? `https://cdn.cboe.com/api/global/delayed_quotes/${rest}`
        : null,
    params: new Set(),
    ttlSeconds: 60,
    transform: (rest, json) => (rest.startsWith('options/') ? trimCboeChain(json) : json),
  },
  // Auction history: changes a few times a week.
  '/api/treasury/': {
    upstream: (rest) =>
      rest === 'securities/search' ? 'https://www.treasurydirect.gov/TA_WS/securities/search' : null,
    params: new Set(['type', 'cusip', 'format']),
    ttlSeconds: 6 * 3600,
    transform: (_, json) => trimTreasurySearch(json),
  },
  // Reference data: changes daily at most.
  '/api/firds/': {
    upstream: (rest) =>
      rest === 'esma_registers_firds/select'
        ? 'https://registers.esma.europa.eu/solr/esma_registers_firds/select'
        : null,
    params: new Set(['q', 'rows', 'fl', 'group', 'group.field', 'group.limit', 'sort', 'wt']),
    ttlSeconds: 6 * 3600,
  },
}

const CORS_HEADERS: Readonly<Record<string, string>> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Accept',
  'Access-Control-Max-Age': '86400',
}

function plain(status: number, message: string): Response {
  return new Response(message, {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}

/** Maps a proxy request to its upstream URL and cache TTL, or an error response. */
export function resolve(
  url: URL,
): { upstream: string; ttlSeconds: number; transform?: (json: unknown) => unknown } | Response {
  const prefix = Object.keys(ROUTES).find((it) => url.pathname.startsWith(it))
  if (prefix == null) return plain(404, 'Not found')
  const route = ROUTES[prefix]
  let rest: string
  try {
    rest = decodeURIComponent(url.pathname.slice(prefix.length))
  } catch {
    return plain(400, 'Bad path')
  }
  const upstream = route.upstream(rest)
  if (upstream == null) return plain(404, 'Not found')
  for (const name of url.searchParams.keys()) {
    if (!route.params.has(name)) return plain(400, `Query parameter not allowed: ${name}`)
  }
  const transform = route.transform
  return {
    upstream: upstream + url.search,
    ttlSeconds: typeof route.ttlSeconds === 'number' ? route.ttlSeconds : route.ttlSeconds(rest),
    transform: transform == null ? undefined : (json: unknown) => transform(rest, json),
  }
}

/**
 * The whole proxy as a Fetch handler; runtimes adapt their request/response types to it. [upstreamFetch]
 * reaches the sources: the runtime's `fetch` unless it needs more (see MOEX above).
 */
export async function handle(request: Request, upstreamFetch: typeof fetch = (input, init) => fetch(input, init)): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS })
  if (request.method !== 'GET') {
    return new Response('Method not allowed', { status: 405, headers: { ...CORS_HEADERS, Allow: 'GET, OPTIONS' } })
  }
  const target = resolve(new URL(request.url))
  if (target instanceof Response) return target

  let upstream: Response
  try {
    upstream = await upstreamFetch(target.upstream, {
      // Nothing of the client's request is forwarded: no cookies, no auth, no client IP headers.
      headers: { Accept: request.headers.get('Accept') ?? 'application/json', 'User-Agent': 'TraderSuite-Web-Proxy' },
      redirect: 'follow',
      // Cloudflare's edge cache; other runtimes ignore the field.
      cf: { cacheTtl: target.ttlSeconds, cacheEverything: true },
      signal: AbortSignal.timeout(30_000),
    } as RequestInit)
  } catch {
    return plain(502, 'Upstream unreachable')
  }

  const headers = new Headers(CORS_HEADERS)
  for (const name of ['Content-Type', 'Last-Modified', 'ETag']) {
    const value = upstream.headers.get(name)
    if (value != null) headers.set(name, value)
  }
  headers.set('Cache-Control', upstream.ok ? `public, max-age=${target.ttlSeconds}` : 'no-store')
  if (upstream.ok && target.transform != null) {
    let json: unknown
    try {
      json = await upstream.json()
    } catch {
      return plain(502, 'Upstream answered malformed JSON')
    }
    headers.set('Content-Type', 'application/json; charset=utf-8')
    headers.delete('ETag') // the body is no longer the upstream's
    return new Response(JSON.stringify(target.transform(json)), { status: upstream.status, headers })
  }
  return new Response(upstream.body, { status: upstream.status, headers })
}

export default { fetch: handle }
