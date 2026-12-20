import { Temporal } from 'temporal-polyfill'
import { InstantRange, JournalPeriod } from './JournalPeriod'

const day = (text: string) => Temporal.PlainDate.from(text)

describe('JournalPeriod', () => {
  it('starts a week on Monday and a month on the 1st', () => {
    expect(JournalPeriod.of('week', day('2026-11-22')).start?.toString()).toBe('2026-11-16') // a Sunday
    expect(JournalPeriod.of('week', day('2026-11-23')).start?.toString()).toBe('2026-11-23') // a Monday
    expect(JournalPeriod.of('month', day('2026-11-23')).start?.toString()).toBe('2026-11-01')
    expect(JournalPeriod.of('all', day('2026-11-23'))).toBe(JournalPeriod.ALL)
  })

  it('steps by weeks and months, across years', () => {
    const week = JournalPeriod.of('week', day('2026-01-01'))
    expect(week.start?.toString()).toBe('2025-12-29')
    expect(JournalPeriod.shift(week, -1).start?.toString()).toBe('2025-12-22')
    expect(JournalPeriod.lastDay(week)?.toString()).toBe('2026-01-04')
    const month = JournalPeriod.of('month', day('2026-01-15'))
    expect(JournalPeriod.shift(month, -1).start?.toString()).toBe('2025-12-01')
    expect(JournalPeriod.lastDay(JournalPeriod.shift(month, 1))?.toString()).toBe('2026-02-28')
    expect(JournalPeriod.shift(JournalPeriod.ALL, 1)).toBe(JournalPeriod.ALL)
  })

  it('knows the current period: nothing after it to step to', () => {
    const today = day('2026-11-23')
    const month = JournalPeriod.of('month', today)
    expect(JournalPeriod.isCurrent(month, today)).toBe(true)
    expect(JournalPeriod.isCurrent(JournalPeriod.shift(month, -1), today)).toBe(false)
    expect(JournalPeriod.isCurrent(JournalPeriod.ALL, today)).toBe(true)
  })

  it('covers Moscow days, end exclusive', () => {
    const range = JournalPeriod.range(JournalPeriod.of('month', day('2026-11-05')))!
    const at = (text: string) => InstantRange.contains(range, Temporal.Instant.from(text))
    expect(at('2026-11-01T00:00:00+03:00')).toBe(true)
    expect(at('2026-10-31T23:59:59+03:00')).toBe(false)
    expect(at('2026-11-30T23:59:59+03:00')).toBe(true)
    expect(at('2026-12-01T00:00:00+03:00')).toBe(false)
    expect(JournalPeriod.range(JournalPeriod.ALL)).toBeNull()
  })

  it('reads today in Moscow', () => {
    expect(JournalPeriod.today(Temporal.Instant.from('2026-11-22T22:30:00Z')).toString()).toBe('2026-11-23')
  })
})
