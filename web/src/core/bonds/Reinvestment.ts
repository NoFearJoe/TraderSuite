import type { Temporal } from 'temporal-polyfill'
import { CalculationError, type Decimal, ONE, ZERO, d, floorLots, over, toModelDecimal } from '../decimal'
import type { BondCashFlow } from './BondCashFlow'
import { BondMath } from './BondMath'

/** Outcome of holding a bond to the end of its schedule while every payout buys more of the same bond. */
export interface BondReinvestmentResult {
  /** quantity × dirtyPrice — what the position cost on day one. */
  readonly initialInvestment: Decimal
  /** Cash at the end of the schedule: redemptions plus uninvested remainder. */
  readonly finalCapital: Decimal
  /** Bonds held at the end (initial + bought with coupons). */
  readonly finalQuantity: number
  /** How many bonds the coupons bought along the way. */
  readonly purchasedQuantity: number
  /** Annualized rate that turns the investment into [finalCapital] (model estimate — `number` internals). */
  readonly effectiveAnnualYield: Decimal
  /** Final capital if the payouts had just piled up as idle cash. */
  readonly finalCapitalWithoutReinvestment: Decimal
}

/**
 * Simulation of coupon reinvestment INTO THE SAME BOND, walked through the bond's actual payment
 * schedule: each payout date adds `quantity × amount` of cash, and between payouts the cash buys
 * whole extra bonds at `dirtyPrice`. Assumes the purchase price stays constant — a deliberate
 * simplification the UI must disclose.
 */
export const BondReinvestment = {
  simulate(args: {
    quantity: number
    dirtyPrice: Decimal
    flows: readonly BondCashFlow[]
    settlement: Temporal.Instant
  }): BondReinvestmentResult {
    const { quantity, dirtyPrice, flows, settlement } = args
    if (quantity <= 0) throw CalculationError.invalidInput('quantity must be > 0')
    if (dirtyPrice.lte(0)) throw CalculationError.invalidInput('dirtyPrice must be > 0')
    const future = BondMath.futureFlows(flows, settlement)
    const last = future.at(-1)
    if (last == null) throw CalculationError.invalidInput('no cash flows after settlement')

    // Payments on one date act together (coupon + redemption). `future` is sorted by date.
    const byDate = new Map<bigint, Decimal>()
    for (const flow of future) {
      const key = flow.date.epochNanoseconds
      byDate.set(key, (byDate.get(key) ?? ZERO).plus(flow.amount))
    }
    const amountsPerBond = [...byDate.values()]

    let held = quantity
    let cash = ZERO
    amountsPerBond.forEach((amountPerBond, index) => {
      cash = cash.plus(d(held).times(amountPerBond))
      // After the final date the bond is gone — nothing left to buy.
      if (index < amountsPerBond.length - 1) {
        const bought = floorLots(over(cash, dirtyPrice))
        if (bought > 0) {
          held += bought
          cash = cash.minus(d(bought).times(dirtyPrice))
        }
      }
    })

    const initial = d(quantity).times(dirtyPrice)
    const years = BondMath.yearFraction(settlement, last.date)
    const ratio = cash.toNumber() / initial.toNumber()
    const effective = years > 0 && ratio > 0 ? toModelDecimal(Math.pow(ratio, 1 / years) - 1) : ZERO

    return {
      initialInvestment: initial,
      finalCapital: cash,
      finalQuantity: held,
      purchasedQuantity: held - quantity,
      effectiveAnnualYield: effective,
      finalCapitalWithoutReinvestment: future.reduce((sum, f) => sum.plus(f.amount), ZERO).times(quantity),
    }
  },
}

function futureValueOverPeriods(principal: Decimal, ratePerPeriod: Decimal, periods: number): Decimal {
  if (principal.lte(0)) throw CalculationError.invalidInput('principal must be > 0')
  if (periods < 0) throw CalculationError.invalidInput('periods must be >= 0')
  if (ratePerPeriod.lte(-1)) throw CalculationError.invalidInput('rate must be > -100%')
  return principal.times(ONE.plus(ratePerPeriod).pow(periods))
}

/**
 * Kotlin's two `futureValue` overloads as one function: three positional arguments
 * `(principal, ratePerPeriod, periods)`, or the four-argument annual-rate convenience as one object.
 */
function futureValue(principal: Decimal, ratePerPeriod: Decimal, periods: number): Decimal
function futureValue(args: {
  principal: Decimal
  annualRate: Decimal
  compoundingsPerYear: number
  years: number
}): Decimal
function futureValue(
  first: Decimal | { principal: Decimal; annualRate: Decimal; compoundingsPerYear: number; years: number },
  ratePerPeriod?: Decimal,
  periods?: number,
): Decimal {
  if (ratePerPeriod !== undefined && periods !== undefined) {
    return futureValueOverPeriods(first as Decimal, ratePerPeriod, periods)
  }
  const { principal, annualRate, compoundingsPerYear, years } = first as {
    principal: Decimal
    annualRate: Decimal
    compoundingsPerYear: number
    years: number
  }
  if (compoundingsPerYear <= 0) {
    throw CalculationError.invalidInput('compoundingsPerYear must be > 0')
  }
  return futureValueOverPeriods(principal, over(annualRate, d(compoundingsPerYear)), compoundingsPerYear * years)
}

/**
 * Compound-interest math for "what if I reinvest the coupons" projections.
 * Exact decimal — the exponent is a whole number of periods.
 */
export const Reinvestment = {
  /**
   * Future value after [periods] compounding periods at [ratePerPeriod]; or, given an object, an
   * annual rate compounded [compoundingsPerYear] times (2 for the typical semi-annual coupon) over
   * a whole number of years.
   */
  futureValue,
}
