import { Temporal } from 'temporal-polyfill'
import type { ContractSpec } from '../core/ContractSpec'

export type ExchangeErrorKind = 'network' | 'decoding' | 'instrumentNotFound'

/** Mirrors Android's sealed `ExchangeError`: check `kind` instead of the subclass. */
export class ExchangeError extends Error {
  readonly kind: ExchangeErrorKind
  /** The missing symbol, for `instrumentNotFound`. */
  readonly symbol: string | null

  constructor(kind: ExchangeErrorKind, message: string, symbol: string | null = null) {
    super(message)
    this.name = 'ExchangeError'
    this.kind = kind
    this.symbol = symbol
  }

  static network(message: string) { return new ExchangeError('network', message) }
  static decoding(message: string) { return new ExchangeError('decoding', message) }
  static instrumentNotFound(symbol: string) {
    return new ExchangeError('instrumentNotFound', `instrument not found: ${symbol}`, symbol)
  }
}

/** Supported exchanges. Adding one starts here plus a new `ExchangeAdapter`. */
export const EXCHANGE_IDS = ['CME', 'EUREX', 'MOEX', 'SGX'] as const
export type ExchangeID = (typeof EXCHANGE_IDS)[number]

export interface ExchangeInfo {
  /** Stable identifier for persistence; matches the iOS raw value. */
  readonly rawValue: string
  /** ISO-ish currency the exchange settles in (used for deposits & display). */
  readonly currencyCode: string
  readonly displayName: string
  /** Emoji flag of the exchange's home country, for compact display. */
  readonly flag: string
  /**
   * Where the exchange's contract dates are calendar days: futures expirations are midnights of
   * this zone, so that's the only zone they read correctly in.
   */
  readonly zone: string
}

const EXCHANGE_INFO: Readonly<Record<ExchangeID, ExchangeInfo>> = {
  /** CME Group: CME, CBOT, NYMEX, COMEX. */
  CME: { rawValue: 'cme', currencyCode: 'USD', displayName: 'CME', flag: '🇺🇸', zone: 'America/Chicago' },
  /** Eurex: the European derivatives exchange (Frankfurt). */
  EUREX: { rawValue: 'eurex', currencyCode: 'EUR', displayName: 'EUREX', flag: '🇪🇺', zone: 'Europe/Berlin' },
  /** Russian exchange. */
  MOEX: { rawValue: 'moex', currencyCode: 'RUB', displayName: 'MOEX', flag: '🇷🇺', zone: 'Europe/Moscow' },
  /** SGX: Singapore Exchange — pan-Asian international futures (USD settled). */
  SGX: { rawValue: 'sgx', currencyCode: 'USD', displayName: 'SGX', flag: '🇸🇬', zone: 'Asia/Singapore' },
}

/** Kotlin `ExchangeID` members and companion: `ExchangeID.MOEX`, `ExchangeID.info(id).zone`. */
export const ExchangeID = {
  CME: 'CME' as ExchangeID,
  EUREX: 'EUREX' as ExchangeID,
  MOEX: 'MOEX' as ExchangeID,
  SGX: 'SGX' as ExchangeID,
  entries: EXCHANGE_IDS,
  /** The Kotlin enum's properties (rawValue, currencyCode, displayName, flag, zone). */
  info(id: ExchangeID): ExchangeInfo {
    return EXCHANGE_INFO[id]
  },
  fromRawValue(raw: string): ExchangeID | null {
    return EXCHANGE_IDS.find((id) => EXCHANGE_INFO[id].rawValue === raw) ?? null
  },
}

/**
 * Lightweight description of a tradable instrument, returned when listing.
 * Full numeric specs are fetched separately as `ContractSpec`.
 */
export interface InstrumentSummary {
  /** E.g. "Si-3.25". */
  readonly symbol: string
  /** E.g. "Si" — what a watchlist tracks across rollovers. */
  readonly family: string
  readonly displayName: string
  readonly isPerpetual: boolean
  /** Null for perpetual contracts. */
  readonly expiration: Temporal.Instant | null
  /** Artwork, when the exchange supplies one; callers show no icon otherwise. */
  readonly iconUrl?: string | null
}

/** The seam every exchange integration must implement. */
export interface ExchangeAdapter {
  readonly exchangeID: ExchangeID

  /** List instruments available to trade on this exchange. */
  fetchInstruments(): Promise<InstrumentSummary[]>

  /** Numeric specification (tick size, step price, margin, fees) for one symbol. */
  fetchSpec(symbol: string): Promise<ContractSpec>

  /**
   * Current front (non-expired) contract for an instrument family — used to roll a watchlist
   * forward after expiration. Throws for perpetual families. Adapters without their own answer
   * delegate to `defaultResolveFrontContract` (the Kotlin interface default).
   */
  resolveFrontContract(family: string): Promise<ContractSpec>
}

/** The Kotlin interface's default `resolveFrontContract`. */
export async function defaultResolveFrontContract(adapter: ExchangeAdapter, family: string): Promise<ContractSpec> {
  return adapter.fetchSpec((await frontInstrument(adapter, family)).symbol)
}

/** Exchange-agnostic instrument selection used by watchlist/rollover. */
export const InstrumentSelection = {
  /**
   * The nearest non-expired contract for a family — the rollover target.
   * Perpetual instruments are excluded (they never roll).
   */
  frontContract(
    instruments: readonly InstrumentSummary[],
    family: string,
    now: Temporal.Instant,
  ): InstrumentSummary | null {
    let best: InstrumentSummary | null = null
    for (const it of instruments) {
      if (it.family !== family || it.isPerpetual) continue
      // A null expiration counts as the far future (Kotlin `Instant.MAX`).
      if (it.expiration != null && Temporal.Instant.compare(it.expiration, now) < 0) continue
      if (best == null || compareExpirations(it.expiration, best.expiration) < 0) best = it
    }
    return best
  },
}

/** Orders expirations ascending with null (no expiration) last. */
export function compareExpirations(a: Temporal.Instant | null | undefined, b: Temporal.Instant | null | undefined): number {
  if (a == null) return b == null ? 0 : 1
  if (b == null) return -1
  return Temporal.Instant.compare(a, b)
}

/** Resolve the current front instrument (symbol + expiration) for a family. */
export async function frontInstrument(
  adapter: ExchangeAdapter,
  family: string,
  now: Temporal.Instant = Temporal.Now.instant(),
): Promise<InstrumentSummary> {
  const front = InstrumentSelection.frontContract(await adapter.fetchInstruments(), family, now)
  if (front == null) throw ExchangeError.instrumentNotFound(family)
  return front
}
