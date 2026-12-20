import type { Temporal } from 'temporal-polyfill'
import type { Decimal } from '../decimal'

/** `COUPON`: coupon payment. `PRINCIPAL`: amortization, final redemption or an offer buyback. */
export const BOND_CASH_FLOW_KINDS = ['COUPON', 'PRINCIPAL'] as const
export type BondCashFlowKind = (typeof BOND_CASH_FLOW_KINDS)[number]

/**
 * One future payment of a bond, per one bond (not per lot). Schedules come from an exchange
 * adapter (e.g. MOEX ISS `bondization`) or are generated locally; the math in `BondMath` is the
 * same either way.
 */
export interface BondCashFlow {
  readonly date: Temporal.Instant
  /** Money paid per bond on [date], in the bond's currency. */
  readonly amount: Decimal
  readonly kind: BondCashFlowKind
  /**
   * True when the amount is an estimate — e.g. a floater coupon the exchange hasn't set yet,
   * projected from the last known one. Estimated flows keep yield math meaningful but must be
   * marked in the UI. Absent means false (Kotlin default).
   */
  readonly isEstimated?: boolean
}
