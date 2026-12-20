import type { Decimal } from './decimal'

/**
 * The subset of a futures contract specification needed for sizing math.
 * Populated from an exchange adapter (e.g. MOEX ISS API) and cached.
 */
export interface ContractSpec {
  /** Instrument symbol, e.g. "Si-3.25". */
  readonly symbol: string
  /** Minimum price increment, in price points (MOEX: MINSTEP). */
  readonly minStep: Decimal
  /** Currency value of one [minStep] (MOEX: STEPPRICE), in exchange currency. */
  readonly stepPrice: Decimal
  /** Initial margin / guarantee (ГО) required per contract, in exchange currency. */
  readonly initialMargin: Decimal
  /** Exchange commission per contract, per side, in exchange currency. Absent means 0 (Kotlin default). */
  readonly exchangeFeePerSide?: Decimal
}
