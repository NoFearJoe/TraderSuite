import { adverseTicks } from './TradeDirection'
import { d } from './decimal'
import { expectDec } from '../test/support'

describe('TradeDirection.adverseTicks', () => {
  it('is positive on the loss side and negative in profit, for both directions', () => {
    expectDec(adverseTicks({ direction: 'LONG', entry: d(100), stop: d(99), minStep: d('0.25') }), 4)
    expectDec(adverseTicks({ direction: 'LONG', entry: d(100), stop: d(101), minStep: d('0.25') }), -4)
    expectDec(adverseTicks({ direction: 'SHORT', entry: d(100), stop: d(101), minStep: d('0.5') }), 2)
  })
})
