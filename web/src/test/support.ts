import { expect } from 'vitest'
import { CalculationError, type CalculationErrorKind, Decimal, d } from '../core/decimal'

export { d }

/** Value equality for decimals (`1.0` matches `1.00`), as Android's `assertDec`. */
export function expectDec(actual: Decimal | null | undefined, expected: string | number | Decimal) {
  const want = d(expected)
  expect(actual != null && actual.eq(want), `expected ${want}, got ${actual}`).toBe(true)
}

export function expectDecs(actual: Decimal[], expected: (string | number)[]) {
  expect(actual.map(String)).toEqual(expected.map((e) => d(e).toString()))
}

export function expectApprox(actual: Decimal, expected: string | number | Decimal, tolerance: string) {
  const diff = actual.minus(d(expected)).abs()
  expect(diff.lte(d(tolerance)), `expected ${expected} ± ${tolerance}, got ${actual}`).toBe(true)
}

/** Kotlin's `assertFailsWith<CalculationError.X>`: throws a CalculationError, of [kind] when given. */
export function expectCalculationError(block: () => unknown, kind?: CalculationErrorKind) {
  let thrown: unknown
  try {
    block()
  } catch (error) {
    thrown = error
  }
  expect(thrown, 'expected a CalculationError').toBeInstanceOf(CalculationError)
  if (kind !== undefined) expect((thrown as CalculationError).kind).toBe(kind)
}
