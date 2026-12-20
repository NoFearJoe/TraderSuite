import { Temporal } from 'temporal-polyfill'
import { afterEach, beforeEach, expect } from 'vitest'
import { TraderSuiteDatabase } from './TraderSuiteDatabase'

export { d, expectDec } from '../test/support'

export function at(seconds: number): Temporal.Instant {
  return Temporal.Instant.fromEpochMilliseconds(seconds * 1000)
}

/** Instant equality (`assertEquals` on `Instant`). */
export function expectInstant(actual: Temporal.Instant | null | undefined, expected: Temporal.Instant) {
  expect(actual?.epochMilliseconds).toBe(expected.epochMilliseconds)
}

/** A database with a unique name: a fresh, empty store per test. */
export function freshDatabase(): TraderSuiteDatabase {
  return new TraderSuiteDatabase(`test-${crypto.randomUUID()}`)
}

/** Each test gets its own empty database (Android's `StoreTest`). Read `.database` inside a test. */
export function useStoreTest(): { readonly database: TraderSuiteDatabase } {
  const holder: { database: TraderSuiteDatabase } = { database: undefined as unknown as TraderSuiteDatabase }
  beforeEach(() => {
    holder.database = freshDatabase()
  })
  afterEach(async () => {
    await holder.database.delete()
  })
  return holder
}
