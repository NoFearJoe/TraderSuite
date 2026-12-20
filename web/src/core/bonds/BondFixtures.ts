import { Temporal } from 'temporal-polyfill'

/** Fixed settlement instant; offsets in whole days keep ACT/365 fractions exact (365 days = 1.0 years). */
export const settlement: Temporal.Instant = Temporal.Instant.fromEpochMilliseconds(1_750_000_000_000)

export function days(n: number): Temporal.Instant {
  return settlement.add({ hours: n * 24 })
}
