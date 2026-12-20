import { type Decimal, ZERO, over } from './decimal'
import type { TradeDirection } from './TradeDirection'

/*
 * Several take-profit levels on one position (web, product owner 2026-11-21): each level closes a part
 * of the lots, and the profit of the plan is the sum over the levels. Exact decimal money, the sizing
 * model's convention: price moves in ticks ([stepPrice] money per [minStep]) and the round-trip
 * commission is paid once per lot.
 */

/** A level as entered: its price and the lots closed there, or null to share the rest evenly. */
export interface TakeProfitTarget {
  readonly price: Decimal
  readonly lots: number | null
}

/** One level of a computed plan. */
export interface TakeProfitLeg {
  readonly price: Decimal
  /** Lots closed at this level: as typed, or this level's share of the rest. */
  readonly lots: number
  /** Money made when this level is hit, commission included for its lots. */
  readonly profit: Decimal
}

export interface TakeProfitPlan {
  readonly legs: readonly TakeProfitLeg[]
  /** Lots the levels close; at most the position's. */
  readonly assignedLots: number
  /** Lots no level closes: typed numbers that add up to less than the position, with no blank level. */
  readonly unassignedLots: number
  /** Money made when every level is hit, commission included. */
  readonly totalProfit: Decimal
}

/** Why a set of levels can't be planned; [index] is the level at fault. */
export type TakeProfitProblem =
  /** The level's price is at or behind the entry: hitting it makes no profit. */
  | { readonly kind: 'wrongSide'; readonly index: number }
  /** The typed lots add up to more than the position. */
  | { readonly kind: 'tooManyLots' }

export type TakeProfitOutcome =
  | { readonly kind: 'plan'; readonly plan: TakeProfitPlan }
  | { readonly kind: 'invalid'; readonly problem: TakeProfitProblem }

export const TakeProfits = {
  /**
   * Lots per level for a position of [totalLots]: typed numbers as they are, and what remains split
   * evenly between the blank levels, the first ones getting one more when it doesn't divide. Null when
   * the typed numbers exceed the position (or one is negative).
   */
  allocate(targets: readonly TakeProfitTarget[], totalLots: number): number[] | null {
    if (targets.some((it) => it.lots != null && it.lots < 0)) return null
    const typed = targets.reduce((sum, it) => sum + (it.lots ?? 0), 0)
    if (typed > totalLots) return null
    const blanks = targets.filter((it) => it.lots == null).length
    const rest = totalLots - typed
    const share = blanks === 0 ? 0 : Math.floor(rest / blanks)
    let extra = blanks === 0 ? 0 : rest - share * blanks
    return targets.map((it) => {
      if (it.lots != null) return it.lots
      const lots = share + (extra > 0 ? 1 : 0)
      if (extra > 0) extra--
      return lots
    })
  },

  /**
   * The plan for a [direction] position of [lots] at [entry] (an average price works: profit is then
   * relative to it, as the averaging calculator shows it). Every level must be beyond the entry.
   */
  plan(args: {
    direction: TradeDirection
    entry: Decimal
    lots: number
    targets: readonly TakeProfitTarget[]
    minStep: Decimal
    stepPrice: Decimal
    commissionRoundTripPerLot: Decimal
  }): TakeProfitOutcome {
    const { direction, entry, lots, targets, minStep, stepPrice, commissionRoundTripPerLot } = args
    const wrong = targets.findIndex((it) => !(direction === 'LONG' ? it.price.gt(entry) : it.price.lt(entry)))
    if (wrong >= 0) return { kind: 'invalid', problem: { kind: 'wrongSide', index: wrong } }
    const allocation = TakeProfits.allocate(targets, lots)
    if (allocation == null) return { kind: 'invalid', problem: { kind: 'tooManyLots' } }

    const legs = targets.map((target, index): TakeProfitLeg => {
      const legLots = allocation[index]
      const ticks = direction === 'LONG' ? over(target.price.minus(entry), minStep) : over(entry.minus(target.price), minStep)
      const profit = legLots === 0 ? ZERO : ticks.times(stepPrice).minus(commissionRoundTripPerLot).times(legLots)
      return { price: target.price, lots: legLots, profit }
    })
    const assignedLots = allocation.reduce((sum, it) => sum + it, 0)
    return {
      kind: 'plan',
      plan: {
        legs,
        assignedLots,
        unassignedLots: lots - assignedLots,
        totalProfit: legs.reduce((sum, it) => sum.plus(it.profit), ZERO),
      },
    }
  },

  /** Reward per unit of risk: [profit] / [risk]; null when there is no risk to divide by. */
  rewardToRisk(profit: Decimal, risk: Decimal): Decimal | null {
    return risk.gt(0) ? over(profit, risk) : null
  },
}
