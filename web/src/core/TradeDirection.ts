import { type Decimal, over } from './decimal'

/** Direction of a futures position. */
export const TRADE_DIRECTIONS = ['LONG', 'SHORT'] as const
export type TradeDirection = (typeof TRADE_DIRECTIONS)[number]

/**
 * Signed adverse move from [entry] to [stop], expressed in ticks.
 *
 * Positive => the leg LOSES money at [stop] (stop is on the loss side of entry).
 * Negative => the leg is in PROFIT at [stop] (e.g. when averaging up).
 */
export function adverseTicks(args: {
  direction: TradeDirection
  entry: Decimal
  stop: Decimal
  minStep: Decimal
}): Decimal {
  const { direction, entry, stop, minStep } = args
  switch (direction) {
    case 'LONG':
      return over(entry.minus(stop), minStep)
    case 'SHORT':
      return over(stop.minus(entry), minStep)
  }
}
