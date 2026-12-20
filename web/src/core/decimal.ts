import DecimalJs from 'decimal.js'

/**
 * All monetary math uses this exact decimal type, never `number` (see ../../../CLAUDE.md).
 *
 * Configured like the Android `MoneyContext`: 38 significant digits, banker's rounding. Unlike Java's
 * BigDecimal, decimal.js keeps no scale: `1.0` and `1.00` are the same value, so `.eq()` compares
 * values and formatting decides the number of decimals. Exponent notation is pushed out of reach so
 * `toString()` always prints plain digits.
 */
export const Decimal = DecimalJs.clone({
  precision: 38,
  rounding: DecimalJs.ROUND_HALF_EVEN,
  toExpNeg: -60,
  toExpPos: 60,
})
export type Decimal = InstanceType<typeof Decimal>

export const ZERO = new Decimal(0)
export const ONE = new Decimal(1)

/** Exact decimal from a literal string or an integer (`d("0.01")`, `d(2)`). */
export function d(value: string | number | Decimal): Decimal {
  if (typeof value === 'number' && !Number.isInteger(value)) {
    throw new Error(`d(${value}): pass fractional literals as strings to stay exact`)
  }
  return new Decimal(value)
}

/** Division; a zero divisor is a calculation error, as Android's `over`. */
export function over(dividend: Decimal, divisor: Decimal): Decimal {
  if (divisor.isZero()) throw CalculationError.invalidInput('division by zero')
  return dividend.div(divisor)
}

/**
 * Crosses the model boundary from `number` back to decimal (the documented exception: model math
 * runs in floating point). NaN or infinity has no meaningful answer and surfaces as an error.
 * Uses the shortest round-trip representation, as Java's `BigDecimal.valueOf(double)`.
 */
export function toModelDecimal(value: number): Decimal {
  if (!Number.isFinite(value)) throw CalculationError.invalidInput('model output is not finite')
  return new Decimal(String(value))
}

/** Floors to a non-negative whole number of lots; negative inputs clamp to 0. */
export function floorLots(value: Decimal): number {
  if (value.lte(0)) return 0
  const floored = value.toDecimalPlaces(0, Decimal.ROUND_DOWN)
  return floored.gt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : floored.toNumber()
}

export type CalculationErrorKind =
  | 'nonPositiveDeposit'
  | 'invalidSpec'
  | 'stopOnWrongSide'
  | 'invalidInput'
  | 'noSolution'

/** Mirrors Android's sealed `CalculationError`: check `kind` instead of the subclass. */
export class CalculationError extends Error {
  readonly kind: CalculationErrorKind
  constructor(kind: CalculationErrorKind, message: string) {
    super(message)
    this.name = 'CalculationError'
    this.kind = kind
  }
  static nonPositiveDeposit() { return new CalculationError('nonPositiveDeposit', 'deposit must be > 0') }
  static invalidSpec(detail: string) { return new CalculationError('invalidSpec', detail) }
  static stopOnWrongSide() { return new CalculationError('stopOnWrongSide', 'stop is not on the loss side of the entry') }
  static invalidInput(detail: string) { return new CalculationError('invalidInput', detail) }
  static noSolution(detail: string) { return new CalculationError('noSolution', detail) }
}
