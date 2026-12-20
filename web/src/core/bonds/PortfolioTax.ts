import { Temporal } from 'temporal-polyfill'
import { CalculationError, Decimal, ZERO, toModelDecimal } from '../decimal'
import type { BondCashFlow } from './BondCashFlow'
import { BondMath, type YieldCompounding } from './BondMath'
import type { PositionMetrics } from './PortfolioAnalytics'

/**
 * The account a portfolio sits on (web; Russian personal income tax, НДФЛ):
 * `BROKERAGE` an ordinary brokerage account; `IIS_A` / `IIS_B` the old individual investment accounts
 * (A: a deduction on contributions, income taxed; B: income exempt); `IIS_3` the account opened since
 * 2024 (income exempt). The deductions on contributions are out of scope.
 */
export const TAX_ACCOUNTS = ['BROKERAGE', 'IIS_A', 'IIS_B', 'IIS_3'] as const
export type TaxAccount = (typeof TAX_ACCOUNTS)[number]

/** НДФЛ rates on investment income: 13 % up to 2.4 M ₽ a year, 15 % above. */
export const TAX_RATES = ['0.13', '0.15'] as const

/** The holding period that frees a price gain from tax (ЛДВ, Tax Code art. 219.1): three years. */
export const LDV_YEARS = 3
/** ЛДВ covers securities bought from 2014-01-01. */
const LDV_FROM = Temporal.Instant.from('2013-12-31T21:00:00Z')
const MOSCOW = 'Europe/Moscow'

export interface TaxSettings {
  readonly account: TaxAccount
  /** 0.13 or 0.15. */
  readonly rate: Decimal
}

/** One position's tax picture to its horizon (offer or maturity). */
export interface PositionTax {
  readonly symbol: string
  /** Coupons still to come, all lots. */
  readonly coupons: Decimal
  /** Principal still to come minus what the position cost; negative = a loss. */
  readonly priceResult: Decimal
  /** True when the cost basis is the current price because no purchase price was entered. */
  readonly costIsAssumed: boolean
  /** When three years of holding are reached. */
  readonly ldvDate: Temporal.Instant
  /** True when the gain is tax-free at the horizon thanks to ЛДВ. */
  readonly ldvApplies: boolean
  /** The yield after tax at the current price, a fraction; null when the model can't solve it. */
  readonly netYield: number | null
}

export interface PortfolioTaxResult {
  readonly positions: readonly PositionTax[]
  readonly coupons: Decimal
  readonly priceResult: Decimal
  /** Tax on the coupons alone. */
  readonly couponTax: Decimal
  /** The rest of the tax: on price gains net of losses (negative when losses lower the coupons' tax). */
  readonly priceTax: Decimal
  readonly totalTax: Decimal
  /** coupons + price result, before and after tax. */
  readonly grossIncome: Decimal
  readonly netIncome: Decimal
  /** Gains ЛДВ frees from tax, and the tax that saves. */
  readonly ldvExemptGain: Decimal
  readonly ldvSaving: Decimal
  /** Value-weighted yield after tax (fraction); null when no position has one. */
  readonly netYield: number | null
}

function couponsTaxed(account: TaxAccount): boolean {
  return account === 'BROKERAGE' || account === 'IIS_A'
}

function gainsTaxed(account: TaxAccount): boolean {
  return account === 'BROKERAGE' || account === 'IIS_A'
}

/** The day three years of holding are reached (calendar years in Moscow). */
function ldvDate(purchase: Temporal.Instant): Temporal.Instant {
  return purchase.toZonedDateTimeISO(MOSCOW).add({ years: LDV_YEARS }).toInstant()
}

/**
 * Simplified НДФЛ on a bond portfolio held to each bond's horizon:
 * - coupons are taxed at [TaxSettings.rate] on a brokerage account and an ИИС-А, exempt on ИИС-Б and ИИС-3;
 * - the price result (principal back minus cost) joins the same tax base, so a loss lowers the tax on
 *   coupons; ЛДВ (brokerage only, bought from 2014, held three years by the horizon) frees a GAIN;
 * - the whole base is taxed once, never below zero. Years are not split (the 2.4 M ₽ threshold is the
 *   user's choice of rate), deductions on contributions and currency revaluation are out of scope.
 */
export const PortfolioTax = {
  ldvDate,

  calculate(args: {
    metrics: readonly PositionMetrics[]
    settings: TaxSettings
    now: Temporal.Instant
    compounding?: YieldCompounding
  }): PortfolioTaxResult {
    const { metrics, settings, now, compounding = 'ANNUAL' } = args
    const rate = settings.rate
    const taxCoupons = couponsTaxed(settings.account)
    const taxGains = gainsTaxed(settings.account)
    const positions: PositionTax[] = []
    let coupons = ZERO
    let priceResult = ZERO
    let taxedResult = ZERO
    let ldvExemptGain = ZERO
    let weight = 0
    let weightedYield = 0
    for (const m of metrics) {
      const quantity = m.position.quantity
      const perBondCost = m.cost != null ? m.cost.div(quantity) : m.dirtyPrice
      const positionCoupons = sumKind(m.horizonFlows, 'COUPON').times(quantity)
      const principal = sumKind(m.horizonFlows, 'PRINCIPAL')
      // A perpetual returns no face to hold to: its price result is unknown, not a loss of the cost.
      const result = m.redeems ? principal.minus(perBondCost).times(quantity) : ZERO
      const ldv = ldvDate(m.position.purchaseDate)
      const ldvApplies = settings.account === 'BROKERAGE' &&
        m.position.purchaseDate.epochNanoseconds >= LDV_FROM.epochNanoseconds &&
        m.horizonDate != null && m.horizonDate.epochNanoseconds >= ldv.epochNanoseconds
      coupons = coupons.plus(positionCoupons)
      priceResult = priceResult.plus(result)
      if (taxGains) {
        if (ldvApplies && result.gt(0)) ldvExemptGain = ldvExemptGain.plus(result)
        else taxedResult = taxedResult.plus(result)
      }
      const netYield = netYieldOf(m, perBondCost, rate, taxCoupons, taxGains && !ldvApplies, now, compounding)
      if (netYield != null && m.value.gt(0)) {
        weight += m.value.toNumber()
        weightedYield += netYield * m.value.toNumber()
      }
      positions.push({
        symbol: m.position.symbol,
        coupons: positionCoupons,
        priceResult: result,
        costIsAssumed: m.cost == null,
        ldvDate: ldv,
        ldvApplies,
        netYield,
      })
    }
    const couponBase = taxCoupons ? coupons : ZERO
    const totalTax = Decimal.max(ZERO, couponBase.plus(taxedResult)).times(rate)
    const couponTax = couponBase.times(rate)
    const grossIncome = coupons.plus(priceResult)
    return {
      positions,
      coupons,
      priceResult,
      couponTax,
      priceTax: totalTax.minus(couponTax),
      totalTax,
      grossIncome,
      netIncome: grossIncome.minus(totalTax),
      ldvExemptGain,
      ldvSaving: ldvExemptGain.times(rate),
      netYield: weight > 0 ? weightedYield / weight : null,
    }
  },
}

function sumKind(flows: readonly BondCashFlow[], kind: BondCashFlow['kind']): Decimal {
  return flows.filter((f) => f.kind === kind).reduce((total, f) => total.plus(f.amount), ZERO)
}

/**
 * The yield at the current dirty price of the flows left after tax: each coupon less its tax, and the
 * tax on the gain over [costPerBond] taken from the last principal payment.
 */
function netYieldOf(
  m: PositionMetrics,
  costPerBond: Decimal,
  rate: Decimal,
  taxCoupons: boolean,
  taxGain: boolean,
  now: Temporal.Instant,
  compounding: YieldCompounding,
): number | null {
  const flows = m.horizonFlows
  if (!m.redeems || flows.length === 0 || m.dirtyPrice.lte(0)) return null
  const gain = sumKind(flows, 'PRINCIPAL').minus(costPerBond)
  const gainTax = taxGain && gain.gt(0) ? gain.times(rate) : ZERO
  const lastPrincipal = flows.map((f) => f.kind).lastIndexOf('PRINCIPAL')
  const net: BondCashFlow[] = flows.map((f, i) => {
    if (f.kind === 'COUPON') return taxCoupons ? { ...f, amount: f.amount.times(toModelDecimal(1).minus(rate)) } : f
    return i === lastPrincipal ? { ...f, amount: f.amount.minus(gainTax) } : f
  })
  try {
    return BondMath.yieldToMaturity({ dirtyPrice: m.dirtyPrice, flows: net, settlement: now, compounding }).toNumber()
  } catch (error) {
    if (error instanceof CalculationError) return null
    throw error
  }
}
