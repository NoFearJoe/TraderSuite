import { type Decimal, ZERO } from '../decimal'
import { Black76 } from './Black76'
import type { OptionLeg } from './OptionInstrument'
import { OptionPayoff } from './OptionPayoff'

/**
 * "What if": model P/L of a multi-leg position at a future moment BEFORE expiration — the
 * underlying moved, time passed, volatility changed. Option legs are repriced with Black-76;
 * underlying legs are linear.
 */
export const OptionScenario = {
  /**
   * Profit of the whole position under the scenario. [volatility] applies to every option leg
   * (a single-vol simplification; reprice legs individually with `Black76.price` when per-leg
   * vols matter). With `timeToExpiryYears <= 0` this is exactly the expiration payoff.
   */
  profit(args: {
    legs: readonly OptionLeg[]
    futures: Decimal
    timeToExpiryYears: Decimal
    volatility: Decimal
    rate?: Decimal
  }): Decimal {
    const { legs, futures, timeToExpiryYears, volatility, rate = ZERO } = args
    if (timeToExpiryYears.lte(0)) return OptionPayoff.profit(legs, futures)
    let total = ZERO
    for (const leg of legs) {
      const kind = leg.kind
      const value =
        kind.kind === 'option'
          ? Black76.price({ type: kind.type, futures, strike: kind.strike, timeToExpiryYears, volatility, rate })
          : futures.minus(kind.entryPrice)
      const perContract = leg.side === 'LONG' ? value.minus(leg.premium) : leg.premium.minus(value)
      total = total.plus(perContract.times(leg.quantity))
    }
    return total
  },
}
