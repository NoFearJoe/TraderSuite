import { CalculationError, type Decimal, ZERO, toModelDecimal } from '../decimal'
import { erfc } from './Erfc'
import type { OptionType } from './OptionInstrument'

/** Sensitivities of one option contract (Black-76). */
export interface OptionGreeks {
  /** Price change per 1.0 move of the futures price. */
  readonly delta: Decimal
  /** Delta change per 1.0 move of the futures price. */
  readonly gamma: Decimal
  /** Price change per 1.00 (100 percentage points) of volatility; divide by 100 for "per 1 vol point". */
  readonly vega: Decimal
  /** Time decay per calendar day (negative for a bought option). */
  readonly thetaPerDay: Decimal
  /** Price change per 1.00 of the risk-free rate. */
  readonly rho: Decimal
}

/** Arguments of a Black-76 valuation. [rate] defaults to 0 — correct for MOEX margined options. */
export interface Black76Args {
  type: OptionType
  futures: Decimal
  strike: Decimal
  timeToExpiryYears: Decimal
  volatility: Decimal
  rate?: Decimal
}

/** Kotlin `Black76.Inputs`: number-domain internals shared with the implied-vol solver. */
export class Black76Inputs {
  readonly f: number
  readonly k: number
  readonly t: number
  readonly sigma: number
  readonly r: number
  readonly sqrtT: number
  readonly d1: number
  readonly d2: number
  readonly discount: number

  constructor(f: number, k: number, t: number, sigma: number, r: number) {
    this.f = f
    this.k = k
    this.t = t
    this.sigma = sigma
    this.r = r
    this.sqrtT = Math.sqrt(t)
    this.d1 = (Math.log(f / k) + (sigma * sigma * t) / 2) / (sigma * this.sqrtT)
    this.d2 = this.d1 - sigma * this.sqrtT
    this.discount = Math.exp(-r * t)
  }
}

function normCDF(x: number): number {
  return 0.5 * erfc(-x / Math.sqrt(2.0))
}

function normPDF(x: number): number {
  return Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI)
}

/**
 * Black-76: European options on futures — the model matching FORTS options. MOEX margined options
 * are American, but on futures without dividends the European price is the standard first-order
 * estimate.
 *
 * EXCEPTION to the "all money in decimal" rule: ln/exp/sqrt/normal CDF have no closed decimal
 * form, so internals run in `number`; only the API boundary is Decimal. A model price is an
 * estimate, not an accounting value.
 */
export const Black76 = {
  /** Theoretical premium per contract, in the same units as [futures]/[strike]. */
  price(args: Black76Args): Decimal {
    const { type, futures, strike, timeToExpiryYears, volatility, rate = ZERO } = args
    return toModelDecimal(
      Black76.priceDouble(type, Black76.inputs(futures, strike, timeToExpiryYears, volatility, rate)),
    )
  },

  greeks(args: Black76Args): OptionGreeks {
    const { type, futures, strike, timeToExpiryYears, volatility, rate = ZERO } = args
    const v = Black76.inputs(futures, strike, timeToExpiryYears, volatility, rate)
    const pdf = normPDF(v.d1)
    const price = Black76.priceDouble(type, v)

    const delta = type === 'CALL' ? v.discount * normCDF(v.d1) : -v.discount * normCDF(-v.d1)
    const gamma = (v.discount * pdf) / (v.f * v.sigma * v.sqrtT)
    const vega = v.f * v.discount * pdf * v.sqrtT
    const thetaPerYear = (-v.f * v.discount * pdf * v.sigma) / (2 * v.sqrtT) + v.r * price
    const rho = -v.t * price

    return {
      delta: toModelDecimal(delta),
      gamma: toModelDecimal(gamma),
      vega: toModelDecimal(vega),
      thetaPerDay: toModelDecimal(thetaPerYear / 365),
      rho: toModelDecimal(rho),
    }
  },

  // Number-domain internals (shared with the implied-vol solver)

  inputs(
    futures: Decimal,
    strike: Decimal,
    timeToExpiryYears: Decimal,
    volatility: Decimal,
    rate: Decimal,
  ): Black76Inputs {
    if (futures.lte(0) || strike.lte(0)) {
      throw CalculationError.invalidInput('futures and strike must be > 0')
    }
    if (timeToExpiryYears.lte(0)) {
      throw CalculationError.invalidInput('timeToExpiryYears must be > 0')
    }
    if (volatility.lte(0)) {
      throw CalculationError.invalidInput('volatility must be > 0')
    }
    return new Black76Inputs(
      futures.toNumber(),
      strike.toNumber(),
      timeToExpiryYears.toNumber(),
      volatility.toNumber(),
      rate.toNumber(),
    )
  },

  priceDouble(type: OptionType, v: Black76Inputs): number {
    return type === 'CALL'
      ? v.discount * (v.f * normCDF(v.d1) - v.k * normCDF(v.d2))
      : v.discount * (v.k * normCDF(-v.d2) - v.f * normCDF(-v.d1))
  },
}
