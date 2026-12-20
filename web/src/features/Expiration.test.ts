import { Temporal } from 'temporal-polyfill'
import { ExpirationPolicy } from './Expiration'

const mskDay = (y: number, m: number, d: number) =>
  Temporal.PlainDate.from({ year: y, month: m, day: d }).toZonedDateTime('Europe/Moscow').toInstant()

describe('ExpirationPolicy', () => {
  const now = mskDay(2026, 6, 14)

  it('keeps an SGX contract alive through its last trading day', () => {
    const zone = 'Asia/Singapore'
    const expiration = Temporal.PlainDate.from('2026-03-12').toZonedDateTime(zone).toInstant()
    const lastDayNoon = Temporal.ZonedDateTime.from('2026-03-12T12:00[Asia/Singapore]').toInstant()
    expect(ExpirationPolicy.status(expiration, lastDayNoon, undefined, zone)).toEqual({ kind: 'expiringSoon', daysLeft: 0 })
    // The same instant in Moscow time wrongly reads as already past.
    expect(ExpirationPolicy.status(expiration, lastDayNoon)).toEqual({ kind: 'expired' })
    const nextDay = Temporal.PlainDate.from('2026-03-13').toZonedDateTime(zone).toInstant()
    expect(ExpirationPolicy.status(expiration, nextDay, undefined, zone)).toEqual({ kind: 'expired' })
  })

  it('maps days left to statuses', () => {
    expect(ExpirationPolicy.status(null, now)).toEqual({ kind: 'unknown' })
    expect(ExpirationPolicy.status(mskDay(2026, 6, 24), now)).toEqual({ kind: 'active', daysLeft: 10 })
    expect(ExpirationPolicy.status(mskDay(2026, 6, 17), now)).toEqual({ kind: 'expiringSoon', daysLeft: 3 })
    expect(ExpirationPolicy.status(mskDay(2026, 6, 14), now)).toEqual({ kind: 'expiringSoon', daysLeft: 0 })
    expect(ExpirationPolicy.status(mskDay(2026, 6, 13), now)).toEqual({ kind: 'expired' })
  })
})
