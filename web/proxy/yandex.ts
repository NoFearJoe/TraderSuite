/**
 * The proxy as a Yandex Cloud Function (runtime nodejs22), invoked by the API Gateway in
 * `deploy/api-gateway.yaml` with `payload_format_version: "1.0"` (the AWS v1.0 event shape). It adapts
 * the event to a Fetch `Request`, runs the same `handle` as every other runtime and turns the
 * `Response` back into the function's answer.
 *
 * Function answers are capped at 3.5 MB and the gateway's at 2.5 MB, so a body goes out gzipped when
 * the browser accepts it (every browser does): the cut SPX chain is ~2.4 MB plain, ~0.35 MB gzipped.
 *
 * A warm instance keeps successful answers for their TTL, so a burst of visitors costs one upstream
 * request (the Workers deployment has Cloudflare's edge cache for this).
 *
 * Built by `npm run build:proxy` into `dist-proxy/index.js`.
 */
import { gzipSync } from 'node:zlib'
import { moexTrustingFetch } from './moexTls'
import { handle } from './worker'

/** The fields of the v1.0 event this adapter reads. */
export interface GatewayEvent {
  httpMethod: string
  path: string
  headers?: Record<string, string> | null
  multiValueQueryStringParameters?: Record<string, string[]> | null
}

export interface FunctionAnswer {
  statusCode: number
  headers: Record<string, string>
  body: string
  isBase64Encoded: boolean
}

interface Cached {
  status: number
  headers: [string, string][]
  body: Uint8Array
  /** [body] gzipped, made once on the first request that accepts it (the options board is ~5 MB). */
  gzipped?: Uint8Array
  expires: number
}

const CACHE_ENTRIES = 24
const cache = new Map<string, Cached>()

/** Base for the request URL: only the path and query matter to `handle`. */
const ORIGIN = 'https://proxy.invalid'

function requestUrl(event: GatewayEvent): string {
  const url = new URL(event.path, ORIGIN)
  for (const [name, values] of Object.entries(event.multiValueQueryStringParameters ?? {})) {
    for (const value of values) url.searchParams.append(name, value)
  }
  return url.toString()
}

function header(event: GatewayEvent, name: string): string | undefined {
  const entry = Object.entries(event.headers ?? {}).find(([key]) => key.toLowerCase() === name.toLowerCase())
  return entry?.[1]
}

function maxAge(cacheControl: string | null): number {
  const match = /max-age=(\d+)/.exec(cacheControl ?? '')
  return match == null ? 0 : Number(match[1])
}

async function fetchThroughCache(url: string, accept: string | undefined, now: number): Promise<Cached> {
  const key = `${accept ?? ''} ${url}`
  const hit = cache.get(key)
  if (hit != null && hit.expires > now) return hit

  const response = await handle(new Request(url, { headers: accept == null ? {} : { Accept: accept } }), moexTrustingFetch)
  const entry: Cached = {
    status: response.status,
    headers: [...response.headers.entries()],
    body: new Uint8Array(await response.arrayBuffer()),
    expires: now + maxAge(response.headers.get('Cache-Control')) * 1000,
  }
  if (response.status === 200 && entry.expires > now) {
    cache.delete(key)
    cache.set(key, entry)
    while (cache.size > CACHE_ENTRIES) cache.delete(cache.keys().next().value!)
  }
  return entry
}

/** The function's entry point; the runtime's second argument (the invocation context) is unused. */
export async function handler(event: GatewayEvent): Promise<FunctionAnswer> {
  let answer: Cached
  if (event.httpMethod === 'GET') {
    answer = await fetchThroughCache(requestUrl(event), header(event, 'Accept'), Date.now())
  } else {
    const response = await handle(new Request(requestUrl(event), { method: event.httpMethod }))
    answer = {
      status: response.status,
      headers: [...response.headers.entries()],
      body: new Uint8Array(await response.arrayBuffer()),
      expires: 0,
    }
  }

  const headers = Object.fromEntries(answer.headers)
  let body = answer.body
  if (body.length > 1024 && /\bgzip\b/.test(header(event, 'Accept-Encoding') ?? '')) {
    answer.gzipped ??= gzipSync(body)
    body = answer.gzipped
    headers['Content-Encoding'] = 'gzip'
    headers['Vary'] = 'Accept-Encoding'
  }
  return {
    statusCode: answer.status,
    headers,
    body: Buffer.from(body).toString('base64'),
    isBase64Encoded: true,
  }
}

/** Test seam. */
export function clearCache() {
  cache.clear()
}
