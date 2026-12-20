import { Temporal } from 'temporal-polyfill'

/**
 * How close a tracked contract is to its last trading day (Android `Expiration.kt`). The website has
 * no reminders (product owner, 2026-11-07), so only the status math is ported.
 */
export type ExpirationStatus =
  /** No expiration known yet (front contract not resolved). */
  | { kind: 'unknown' }
  /** Comfortably far from expiry. */
  | { kind: 'active'; daysLeft: number }
  /** Within the warning window: time to consider rolling. */
  | { kind: 'expiringSoon'; daysLeft: number }
  /** Last trading day has passed. */
  | { kind: 'expired' }

const MOSCOW = 'Europe/Moscow'
const SOON_THRESHOLD_DAYS = 5

/**
 * Pure expiration math. Dates compare in the exchange's zone (`ExchangeID.info(id).zone`), where its
 * last trading days are calendar days; the default fits MOEX `LASTTRADEDATE`.
 */
function daysLeft(now: Temporal.Instant, expiration: Temporal.Instant, zone: string = MOSCOW): number {
  const from = now.toZonedDateTimeISO(zone).toPlainDate()
  const to = expiration.toZonedDateTimeISO(zone).toPlainDate()
  return from.until(to, { largestUnit: 'days' }).days
}

export const ExpirationPolicy = {
  /** Contracts within this many days of expiry are flagged "expiring soon". */
  SOON_THRESHOLD_DAYS,

  /** Whole calendar days from [now] to [expiration] (negative if already past). */
  daysLeft,

  status(
    expiration: Temporal.Instant | null | undefined,
    now: Temporal.Instant,
    soonThreshold: number = SOON_THRESHOLD_DAYS,
    zone: string = MOSCOW,
  ): ExpirationStatus {
    if (expiration == null) return { kind: 'unknown' }
    const days = daysLeft(now, expiration, zone)
    if (days < 0) return { kind: 'expired' }
    if (days <= soonThreshold) return { kind: 'expiringSoon', daysLeft: days }
    return { kind: 'active', daysLeft: days }
  },
}
