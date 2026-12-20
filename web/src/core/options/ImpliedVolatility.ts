import { CalculationError, type Decimal, ONE, ZERO, toModelDecimal } from '../decimal'
import { Black76, Black76Inputs } from './Black76'
import type { OptionType } from './OptionInstrument'

/**
 * Inverse of Black-76: the volatility that reproduces an observed premium
 * (e.g. a quote the trader read in their broker's terminal).
 */
export const ImpliedVolatility = {
  /** Solved by bisection on sigma in [0.01%, 500%] — the price is strictly increasing in volatility. */
  solve(args: {
    type: OptionType
    futures: Decimal
    strike: Decimal
    timeToExpiryYears: Decimal
    rate?: Decimal
    optionPrice: Decimal
  }): Decimal {
    const { type, futures, strike, timeToExpiryYears, rate = ZERO, optionPrice } = args
    if (optionPrice.lte(0)) {
      throw CalculationError.invalidInput('optionPrice must be > 0')
    }
    // Validates futures/strike/time; the probe volatility is arbitrary.
    const probe = Black76.inputs(futures, strike, timeToExpiryYears, ONE, rate)
    const target = optionPrice.toNumber()

    // No-arbitrage bounds: discounted intrinsic below, discounted F (call) or K (put) above.
    // Outside them no volatility can match the price.
    const intrinsic =
      type === 'CALL'
        ? probe.discount * Math.max(0.0, probe.f - probe.k)
        : probe.discount * Math.max(0.0, probe.k - probe.f)
    const upper = type === 'CALL' ? probe.discount * probe.f : probe.discount * probe.k
    if (!(target > intrinsic && target < upper)) {
      throw CalculationError.noSolution('price is outside no-arbitrage bounds')
    }

    const priceAt = (sigma: number) =>
      Black76.priceDouble(type, new Black76Inputs(probe.f, probe.k, probe.t, sigma, probe.r))

    let low = 0.0001
    let high = 5.0
    if (!(priceAt(low) <= target && priceAt(high) >= target)) {
      throw CalculationError.noSolution('implied volatility outside [0.01%, 500%]')
    }
    for (let i = 0; i < 200; i++) {
      const mid = (low + high) / 2
      if (priceAt(mid) < target) low = mid
      else high = mid
    }
    return toModelDecimal((low + high) / 2)
  },
}
