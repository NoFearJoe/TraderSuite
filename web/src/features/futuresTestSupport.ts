import { Temporal } from 'temporal-polyfill'
import type { ContractSpec } from '../core/ContractSpec'
import { d } from '../core/decimal'
import {
  ExchangeID, type ExchangeAdapter, type InstrumentSummary, defaultResolveFrontContract,
} from '../exchange/ExchangeTypes'

/* The futures-related parts of Android `features/TestSupport.kt`. */

export function at(seconds: number): Temporal.Instant {
  return Temporal.Instant.fromEpochMilliseconds(seconds * 1000)
}

/** Midnight of a Moscow calendar day. */
export function mskDay(y: number, m: number, day: number): Temporal.Instant {
  return Temporal.PlainDate.from({ year: y, month: m, day }).toZonedDateTime({ timeZone: 'Europe/Moscow' }).toInstant()
}

/** Tick 1 = 1 money unit. */
export function spec(symbol = 'X', margin = '5000', fee = '0'): ContractSpec {
  return { symbol, minStep: d(1), stepPrice: d(1), initialMargin: d(margin), exchangeFeePerSide: d(fee) }
}

/** Serves a fixed instrument list; relies on the default front-contract resolution. */
export class ListAdapter implements ExchangeAdapter {
  readonly exchangeID: ExchangeID
  private readonly list: InstrumentSummary[]
  fetches = 0

  constructor(instruments: InstrumentSummary[], exchangeID: ExchangeID = ExchangeID.MOEX) {
    this.list = instruments
    this.exchangeID = exchangeID
  }

  async fetchInstruments(): Promise<InstrumentSummary[]> {
    this.fetches += 1
    return this.list
  }

  async fetchSpec(symbol: string): Promise<ContractSpec> {
    return spec(symbol)
  }

  resolveFrontContract(family: string): Promise<ContractSpec> {
    return defaultResolveFrontContract(this, family)
  }
}

export function summary(symbol: string, family: string, displayName: string, expiration: Temporal.Instant | null): InstrumentSummary {
  return { symbol, family, displayName, isPerpetual: false, expiration }
}
