import { TradePerformance } from './TradePerformance'
import { d } from './decimal'
import { expectCalculationError, expectDec } from '../test/support'

describe('TradePerformance', () => {
  it('Long profit - favorable ticks times step price, minus round-trip commission', () => {
    // 10 points / 0.5 minStep = 20 ticks; 20 * 5 = 100 per lot, minus 4 commission.
    const profit = TradePerformance.profit({
      direction: 'LONG', entry: d(100), exit: d(110), lots: 2,
      minStep: d('0.5'), stepPrice: d(5), commissionRoundTripPerLot: d(4),
    })
    expectDec(profit, 192)
  })

  it('Short profits when the price falls', () => {
    const profit = TradePerformance.profit({
      direction: 'SHORT', entry: d(110), exit: d(100), lots: 1,
      minStep: d(1), stepPrice: d(10), commissionRoundTripPerLot: d(0),
    })
    expectDec(profit, 100)
  })

  it('Loss is negative and still pays commission', () => {
    const profit = TradePerformance.profit({
      direction: 'LONG', entry: d(100), exit: d(95), lots: 3,
      minStep: d(1), stepPrice: d(10), commissionRoundTripPerLot: d(2),
    })
    // -5 ticks * 10 = -50 per lot, minus 2 commission = -52 * 3 lots.
    expectDec(profit, -156)
  })

  it('Flat exit loses exactly the commission', () => {
    const profit = TradePerformance.profit({
      direction: 'SHORT', entry: d(100), exit: d(100), lots: 4,
      minStep: d(1), stepPrice: d(10), commissionRoundTripPerLot: d(3),
    })
    expectDec(profit, -12)
  })

  it('Invalid spec or lots throw', () => {
    expectCalculationError(() =>
      TradePerformance.profit({
        direction: 'LONG', entry: d(100), exit: d(110), lots: 1,
        minStep: d(0), stepPrice: d(10), commissionRoundTripPerLot: d(0),
      }),
    )
    expectCalculationError(() =>
      TradePerformance.profit({
        direction: 'LONG', entry: d(100), exit: d(110), lots: 0,
        minStep: d(1), stepPrice: d(10), commissionRoundTripPerLot: d(0),
      }),
    )
  })

  it('R-multiple normalizes by planned risk, null when risk is not positive', () => {
    expectDec(TradePerformance.rMultiple(d(300), d(100)), 3)
    expectDec(TradePerformance.rMultiple(d(-100), d(200)), '-0.5')
    expect(TradePerformance.rMultiple(d(100), d(0))).toBeNull()
  })
})
