import type { Decimal } from '../decimal'
import type { TradeDirection } from '../TradeDirection'

/** Call or put. */
export const OPTION_TYPES = ['CALL', 'PUT'] as const
export type OptionType = (typeof OPTION_TYPES)[number]

/** Kotlin `OptionLeg.Kind.Option`. */
export interface OptionLegKindOption {
  readonly kind: 'option'
  readonly type: OptionType
  readonly strike: Decimal
}

/**
 * Kotlin `OptionLeg.Kind.Underlying`: the underlying itself (e.g. a futures contract) at its
 * entry price — lets strategies like a covered call include the base position.
 */
export interface OptionLegKindUnderlying {
  readonly kind: 'underlying'
  readonly entryPrice: Decimal
}

/** Kotlin sealed `OptionLeg.Kind`, discriminated on `kind`. */
export type OptionLegKind = OptionLegKindOption | OptionLegKindUnderlying

export const OptionLegKind = {
  option(type: OptionType, strike: Decimal): OptionLegKindOption {
    return { kind: 'option', type, strike }
  },
  underlying(entryPrice: Decimal): OptionLegKindUnderlying {
    return { kind: 'underlying', entryPrice }
  },
}

/**
 * One leg of an option position or strategy.
 *
 * Prices, strikes and premiums are all in the same unit (price points of the underlying, or
 * money — the math does not care as long as they agree). For futures options in points, multiply
 * results by the contract's point value (stepPrice / minStep) to get money.
 */
export interface OptionLeg {
  readonly kind: OptionLegKind
  /** LONG = bought, SHORT = sold/written. */
  readonly side: TradeDirection
  /** Premium per contract: paid when long, received when short. 0 for underlying legs. */
  readonly premium: Decimal
  readonly quantity: number
}
