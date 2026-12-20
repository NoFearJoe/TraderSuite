import { Temporal } from 'temporal-polyfill'
import { expect } from 'vitest'
import { ExchangeError } from './ExchangeTypes'
import type { ExchangeErrorKind } from './ExchangeTypes'
import { parseISSDocument } from './ISS'
import type { ISSDocument } from './ISS'

/** Midnight of a calendar day in [zone]. */
export function day(zone: string, year: number, month: number, dayOfMonth: number): Temporal.Instant {
  return Temporal.PlainDate.from({ year, month, day: dayOfMonth }).toZonedDateTime({ timeZone: zone }).toInstant()
}

export function iss(json: string): ISSDocument {
  return parseISSDocument(json)
}

/** Instant equality (Temporal objects compare by value only through `.equals`). */
export function expectInstant(actual: Temporal.Instant | null | undefined, expected: Temporal.Instant | null | undefined) {
  expect(actual?.toString() ?? null).toBe(expected?.toString() ?? null)
}

export function expectInstants(actual: (Temporal.Instant | null | undefined)[], expected: Temporal.Instant[]) {
  expect(actual.map((it) => it?.toString() ?? null)).toEqual(expected.map(String))
}

/** Kotlin `assertNotNull`: fails on null/undefined and narrows. */
export function notNull<T>(value: T | null | undefined, message = 'expected a value'): T {
  expect(value, message).not.toBeNull()
  expect(value, message).not.toBeUndefined()
  return value as T
}

/** Kotlin `assertFailsWith<ExchangeError.X>` for a synchronous block. */
export function expectExchangeError(block: () => unknown, kind?: ExchangeErrorKind): ExchangeError {
  try {
    block()
  } catch (e) {
    expect(e).toBeInstanceOf(ExchangeError)
    if (kind) expect((e as ExchangeError).kind).toBe(kind)
    return e as ExchangeError
  }
  throw new Error('expected an ExchangeError')
}

/** Kotlin `assertFailsWith<ExchangeError.X>` for a suspending block. */
export async function expectExchangeErrorAsync(block: () => Promise<unknown>, kind?: ExchangeErrorKind): Promise<ExchangeError> {
  try {
    await block()
  } catch (e) {
    expect(e).toBeInstanceOf(ExchangeError)
    if (kind) expect((e as ExchangeError).kind).toBe(kind)
    return e as ExchangeError
  }
  throw new Error('expected an ExchangeError')
}
