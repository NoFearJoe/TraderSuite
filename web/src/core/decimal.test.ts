import { CalculationError, d, floorLots, over, toModelDecimal } from './decimal'
import { expectApprox, expectCalculationError, expectDec } from '../test/support'

describe('decimal', () => {
  it('divides exactly enough and rejects zero', () => {
    expectDec(over(d(1), d(4)), '0.25')
    expect(() => over(d(1), d(0))).toThrow(CalculationError)
  })
  it('floors lots and clamps negatives', () => {
    expect(floorLots(d('2.99'))).toBe(2)
    expect(floorLots(d('-1'))).toBe(0)
  })
  it('crosses the model boundary with the shortest representation', () => {
    expect(toModelDecimal(0.1).toString()).toBe('0.1')
    expect(() => toModelDecimal(Number.NaN)).toThrow(CalculationError)
  })
  it('prints plain digits', () => {
    expect(d('0.0000005').toString()).toBe('0.0000005')
  })
})

/** Port of Android's `DecimalMathTest`. */
describe('DecimalMath (Android parity)', () => {
  it('over keeps precision (Kotlin`s `/` would truncate to the dividend scale; decimal.js has no such trap)', () => {
    expectApprox(over(d(1), d(3)), '0.333333333333', '0.000000000001')
  })

  it('over rejects a zero divisor as a calculation error', () => {
    expectCalculationError(() => over(d(1), d('0.00')), 'invalidInput')
  })

  it('values ignore the scale: 1.0 equals 1.00 (decimal.js keeps no scale at all)', () => {
    expect(d('1.0').eq(d('1.00'))).toBe(true)
    expect(d('1.0').toString()).toBe(d('1.00').toString())
  })

  it('floorLots floors and clamps', () => {
    expect(floorLots(d('2.999'))).toBe(2)
    expect(floorLots(d('-2.5'))).toBe(0)
    // Android clamps to Int.MAX_VALUE; a JS number clamps to the largest safe integer.
    expect(floorLots(d('1e30'))).toBe(Number.MAX_SAFE_INTEGER)
  })

  it('non-finite model output is a calculation error', () => {
    expectCalculationError(() => toModelDecimal(Number.NaN), 'invalidInput')
    expectCalculationError(() => toModelDecimal(Number.POSITIVE_INFINITY), 'invalidInput')
  })
})
