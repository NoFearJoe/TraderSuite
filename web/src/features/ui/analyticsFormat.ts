import { toModelDecimal } from '../../core/decimal'
import { formatDecimal, formatPercentOfFraction } from '../Formatting'

/** A model fraction as a percent: 0.1538 -> "15,38 %". */
export const pct = (fraction: number | null | undefined) =>
  fraction == null || !Number.isFinite(fraction) ? '—' : formatPercentOfFraction(toModelDecimal(fraction))

/** Years with one decimal: 2.46 -> "2,5". */
export const years = (value: number | null | undefined) =>
  value == null || !Number.isFinite(value) ? '—' : formatDecimal(toModelDecimal(Math.round(value * 10) / 10))
