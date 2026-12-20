import { Temporal } from 'temporal-polyfill'

/*
 * The span the journal's summary counts (product owner, 2026-11-23): a week, a month or all time (the
 * default). Only results booked inside it count: a completed trade by the day it completed, a part of a
 * trade in progress by the day that part closed. Weeks run Monday to Sunday. Days are read in Moscow
 * time, the zone the journal shows its dates in (`formatDate`).
 */

export type JournalPeriodKind = 'all' | 'week' | 'month'

export interface JournalPeriod {
  readonly kind: JournalPeriodKind
  /** The first day: a Monday for a week, the 1st for a month; null for all time. */
  readonly start: Temporal.PlainDate | null
}

/** [from, to): the instants a period covers. */
export interface InstantRange {
  readonly from: Temporal.Instant
  readonly to: Temporal.Instant
}

export const JOURNAL_ZONE = 'Europe/Moscow'

export const JournalPeriod = {
  ALL: { kind: 'all', start: null } as JournalPeriod,

  /** The week or month that holds [today]; all time for 'all'. */
  of(kind: JournalPeriodKind, today: Temporal.PlainDate): JournalPeriod {
    switch (kind) {
      case 'all': return JournalPeriod.ALL
      case 'week': return { kind, start: today.subtract({ days: today.dayOfWeek - 1 }) }
      case 'month': return { kind, start: today.with({ day: 1 }) }
    }
  },

  /** Today in the journal's zone. */
  today(now: Temporal.Instant = Temporal.Now.instant()): Temporal.PlainDate {
    return now.toZonedDateTimeISO(JOURNAL_ZONE).toPlainDate()
  },

  /** The period [by] weeks or months away; all time stays. */
  shift(period: JournalPeriod, by: number): JournalPeriod {
    if (period.start == null) return period
    return { kind: period.kind, start: period.start.add(period.kind === 'week' ? { weeks: by } : { months: by }) }
  },

  /** The last day of the period; null for all time. */
  lastDay(period: JournalPeriod): Temporal.PlainDate | null {
    return period.start == null ? null : JournalPeriod.shift(period, 1).start!.subtract({ days: 1 })
  },

  /** Whether the period holds [today]: there is nothing after it to step to. */
  isCurrent(period: JournalPeriod, today: Temporal.PlainDate): boolean {
    const last = JournalPeriod.lastDay(period)
    return last == null || Temporal.PlainDate.compare(today, last) <= 0
  },

  range(period: JournalPeriod): InstantRange | null {
    if (period.start == null) return null
    const instant = (day: Temporal.PlainDate) => day.toZonedDateTime({ timeZone: JOURNAL_ZONE }).toInstant()
    return { from: instant(period.start), to: instant(JournalPeriod.shift(period, 1).start!) }
  },
}

export const InstantRange = {
  contains(range: InstantRange, at: Temporal.Instant): boolean {
    return Temporal.Instant.compare(at, range.from) >= 0 && Temporal.Instant.compare(at, range.to) < 0
  },
}
