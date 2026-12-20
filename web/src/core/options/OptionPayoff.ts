import { CalculationError, Decimal, ZERO, d, over } from '../decimal'
import type { OptionLeg, OptionLegKind } from './OptionInstrument'

/** Kotlin `PayoffBound.Amount`. */
export interface PayoffBoundAmount {
  readonly kind: 'amount'
  readonly value: Decimal
}

/** Kotlin `PayoffBound.Unlimited`. */
export interface PayoffBoundUnlimited {
  readonly kind: 'unlimited'
}

/** A payoff extreme that may be unbounded (e.g. a naked short call's loss). */
export type PayoffBound = PayoffBoundAmount | PayoffBoundUnlimited

export const PayoffBound = {
  amount(value: Decimal): PayoffBoundAmount {
    return { kind: 'amount', value }
  },
  Unlimited: { kind: 'unlimited' } as PayoffBoundUnlimited,
}

/** One point of a payoff chart. */
export interface PayoffPoint {
  readonly underlying: Decimal
  readonly profit: Decimal
}

/** Expiration value of one contract at underlying price [s] (before premium). */
function intrinsic(kind: OptionLegKind, s: Decimal): Decimal {
  switch (kind.kind) {
    case 'option':
      return kind.type === 'CALL'
        ? Decimal.max(s.minus(kind.strike), ZERO)
        : Decimal.max(kind.strike.minus(s), ZERO)
    case 'underlying':
      return s.minus(kind.entryPrice)
  }
}

/**
 * Adds [value] to a sorted, value-deduplicated list — Kotlin's `TreeSet<BigDecimal>`, which dedupes
 * by `compareTo` (100 and 100.0 are one price).
 */
function addSorted(set: Decimal[], value: Decimal): void {
  let index = 0
  while (index < set.length && set[index].lt(value)) index++
  if (index < set.length && set[index].eq(value)) return
  set.splice(index, 0, value)
}

/**
 * 0 plus every strike, deduplicated and sorted. Underlying legs are linear everywhere and add
 * no kink. Evaluating the payoff at these points (plus the tail slopes) fully determines the
 * piecewise-linear curve on S >= 0.
 */
function kinkPoints(legs: readonly OptionLeg[]): Decimal[] {
  const points: Decimal[] = []
  addSorted(points, ZERO)
  for (const leg of legs) {
    if (leg.kind.kind === 'option') addSorted(points, leg.kind.strike)
  }
  return points
}

/** d(profit)/dS above the highest strike: calls and underlying legs move 1:1, puts are flat. */
function rightSlope(legs: readonly OptionLeg[]): Decimal {
  let slope = 0
  for (const leg of legs) {
    const kind = leg.kind
    const moves = kind.kind === 'underlying' || (kind.kind === 'option' && kind.type === 'CALL')
    if (moves) slope += leg.side === 'LONG' ? leg.quantity : -leg.quantity
  }
  return d(slope)
}

function maxBy(values: Decimal[]): Decimal {
  return values.reduce((best, v) => (v.gt(best) ? v : best))
}

function minBy(values: Decimal[]): Decimal {
  return values.reduce((best, v) => (v.lt(best) ? v : best))
}

/**
 * Expiration payoff of a multi-leg option strategy. The payoff is piecewise linear with kinks only
 * at strikes, so everything here is exact decimal math.
 */
export const OptionPayoff = {
  /** Total profit of the strategy if the underlying settles at [underlying]. */
  profit(legs: readonly OptionLeg[], underlying: Decimal): Decimal {
    return legs.reduce((total, leg) => {
      const value = intrinsic(leg.kind, underlying)
      const perContract = leg.side === 'LONG' ? value.minus(leg.premium) : leg.premium.minus(value)
      return total.plus(perContract.times(leg.quantity))
    }, ZERO)
  },

  /** Underlying prices where the strategy crosses zero at expiration, sorted. */
  breakevens(legs: readonly OptionLeg[]): Decimal[] {
    const points = kinkPoints(legs)
    const values = points.map((p) => OptionPayoff.profit(legs, p))
    const roots: Decimal[] = []

    for (let index = 0; index < points.length; index++) {
      if (values[index].isZero()) addSorted(roots, points[index])
      if (index + 1 >= points.length) continue
      const y0 = values[index]
      const y1 = values[index + 1]
      if (y0.s * y1.s < 0 && !y0.isZero() && !y1.isZero()) {
        const x0 = points[index]
        const x1 = points[index + 1]
        const fraction = over(y0.neg(), y1.minus(y0))
        addSorted(roots, x0.plus(x1.minus(x0).times(fraction)))
      }
    }

    // Right tail: linear with slope `rightSlope` beyond the last kink.
    const slope = rightSlope(legs)
    if (!slope.isZero()) {
      const lastX = points[points.length - 1]
      const root = lastX.minus(over(values[values.length - 1], slope))
      if (root.gt(lastX)) addSorted(roots, root)
    }
    return roots
  },

  /** Best possible outcome at expiration (the underlying cannot go below 0). */
  maxProfit(legs: readonly OptionLeg[]): PayoffBound {
    if (rightSlope(legs).gt(0)) return PayoffBound.Unlimited
    return PayoffBound.amount(maxBy(kinkPoints(legs).map((p) => OptionPayoff.profit(legs, p))))
  },

  /** Worst possible outcome at expiration, as a (usually negative) profit. */
  maxLoss(legs: readonly OptionLeg[]): PayoffBound {
    if (rightSlope(legs).lt(0)) return PayoffBound.Unlimited
    return PayoffBound.amount(minBy(kinkPoints(legs).map((p) => OptionPayoff.profit(legs, p))))
  },

  /** Evenly spaced chart points over [[from], [to]]. */
  profile(args: { legs: readonly OptionLeg[]; from: Decimal; to: Decimal; steps: number }): PayoffPoint[] {
    const { legs, from, to, steps } = args
    if (steps < 1) throw CalculationError.invalidInput('steps must be >= 1')
    if (to.lte(from)) throw CalculationError.invalidInput('to must be > from')
    const width = over(to.minus(from), d(steps))
    const points: PayoffPoint[] = []
    for (let step = 0; step <= steps; step++) {
      const s = from.plus(width.times(step))
      points.push({ underlying: s, profit: OptionPayoff.profit(legs, s) })
    }
    return points
  },
}
