import type { Decimal } from '../decimal'
import { d } from '../decimal'
import type { TradeDirection } from '../TradeDirection'
import { Black76 } from './Black76'
import { type OptionLeg, OptionLegKind } from './OptionInstrument'
import { type PayoffBound, OptionPayoff } from './OptionPayoff'
import { OptionPositionSizing } from './OptionPositionSizing'
import { OptionScenario } from './OptionScenario'
import { expectApprox, expectCalculationError, expectDec, expectDecs } from '../../test/support'

function leg(kind: OptionLegKind, side: TradeDirection, premium: Decimal, quantity = 1): OptionLeg {
  return { kind, side, premium, quantity }
}

const call = (strike: number) => OptionLegKind.option('CALL', d(strike))
const put = (strike: number) => OptionLegKind.option('PUT', d(strike))
const underlying = (entry: number) => OptionLegKind.underlying(d(entry))

function expectAmount(bound: PayoffBound, expected: number) {
  expect(bound.kind).toBe('amount')
  if (bound.kind === 'amount') expectDec(bound.value, expected)
}

describe('OptionPayoff', () => {
  const straddle = [leg(call(100), 'LONG', d(5)), leg(put(100), 'LONG', d(4))]

  it('Long straddle - worst case at the strike, wings recover', () => {
    expectDec(OptionPayoff.profit(straddle, d(100)), -9)
    expectDec(OptionPayoff.profit(straddle, d(120)), 11)
    expectDec(OptionPayoff.profit(straddle, d(80)), 11)
  })

  it('Long straddle - breakevens at strike plus-minus total premium', () => {
    expectDecs(OptionPayoff.breakevens(straddle), [91, 109])
  })

  it('Long straddle - bounded loss, unlimited profit', () => {
    expectAmount(OptionPayoff.maxLoss(straddle), -9)
    expect(OptionPayoff.maxProfit(straddle).kind).toBe('unlimited')
  })

  it('Bull call spread - capped on both sides', () => {
    const spread = [leg(call(100), 'LONG', d(6)), leg(call(110), 'SHORT', d(2))]
    expectDecs(OptionPayoff.breakevens(spread), [104])
    expectAmount(OptionPayoff.maxProfit(spread), 6)
    expectAmount(OptionPayoff.maxLoss(spread), -4)
    expectDec(OptionPayoff.profit(spread, d(150)), 6)
  })

  it('Covered call - underlying leg caps the upside, keeps downside', () => {
    const covered = [leg(underlying(100), 'LONG', d(0)), leg(call(110), 'SHORT', d(3))]
    const breakevens = OptionPayoff.breakevens(covered)
    expect(breakevens.length).toBe(1)
    expectApprox(breakevens[0], 97, '0.000000000001')
    expectAmount(OptionPayoff.maxProfit(covered), 13)
    expectAmount(OptionPayoff.maxLoss(covered), -97) // at S = 0
  })

  it('Short put - premium is the cap, floor at S = 0', () => {
    const short = [leg(put(90), 'SHORT', d(4))]
    const breakevens = OptionPayoff.breakevens(short)
    expect(breakevens.length).toBe(1)
    expectApprox(breakevens[0], 86, '0.000000000001')
    expectAmount(OptionPayoff.maxProfit(short), 4)
    expectAmount(OptionPayoff.maxLoss(short), -86)
  })

  it('Naked short call - unlimited loss', () => {
    const naked = [leg(call(100), 'SHORT', d(5))]
    expect(OptionPayoff.maxLoss(naked).kind).toBe('unlimited')
    expectAmount(OptionPayoff.maxProfit(naked), 5)
    expectDecs(OptionPayoff.breakevens(naked), [105])
  })

  it('Quantity scales the payoff linearly', () => {
    const tripled = [leg(call(100), 'LONG', d(5), 3), leg(put(100), 'LONG', d(4), 3)]
    expectDec(OptionPayoff.profit(tripled, d(100)), -27)
  })

  it('Profile spans the range inclusively', () => {
    const points = OptionPayoff.profile({ legs: straddle, from: d(80), to: d(120), steps: 4 })
    expect(points.length).toBe(5)
    expectDec(points[0].underlying, 80)
    expectDec(points[2].underlying, 100)
    expectDec(points[2].profit, -9)
    expectDec(points[4].underlying, 120)
  })

  it('Profile validates its range', () => {
    expectCalculationError(() => OptionPayoff.profile({ legs: straddle, from: d(100), to: d(80), steps: 4 }))
    expectCalculationError(() => OptionPayoff.profile({ legs: straddle, from: d(80), to: d(120), steps: 0 }))
  })

  it('Strikes differing only in scale are one kink and one breakeven', () => {
    const legs = [
      leg(OptionLegKind.option('CALL', d('100.0')), 'LONG', d(5)),
      leg(OptionLegKind.option('PUT', d('100.00')), 'LONG', d(4)),
    ]
    expectDecs(OptionPayoff.breakevens(legs), [91, 109])
  })

  it('A payoff touching zero exactly at a kink is one breakeven, not two', () => {
    // Long 100 call for 0 premium: profit is 0 on [0, 100] — only the kinks themselves are roots.
    const free = [leg(call(100), 'LONG', d(0))]
    expectDecs(OptionPayoff.breakevens(free), [0, 100])
  })
})

describe('OptionScenario', () => {
  it('At expiry the scenario equals the payoff', () => {
    const legs = [leg(call(100), 'LONG', d(5))]
    const scenario = OptionScenario.profit({ legs, futures: d(112), timeToExpiryYears: d(0), volatility: d('0.2') })
    expectDec(scenario, OptionPayoff.profit(legs, d(112)))
  })

  it('Buying at the model price and changing nothing is P-L zero', () => {
    const premium = Black76.price({ type: 'CALL', futures: d(100), strike: d(100), timeToExpiryYears: d(1), volatility: d('0.2') })
    const legs = [leg(call(100), 'LONG', premium)]
    const profit = OptionScenario.profit({ legs, futures: d(100), timeToExpiryYears: d(1), volatility: d('0.2') })
    expectApprox(profit, 0, '0.000000001')
  })

  it('A rally helps the long call, time decay hurts it', () => {
    const legs = [leg(call(100), 'LONG', d('7.97'))]
    const rally = OptionScenario.profit({ legs, futures: d(115), timeToExpiryYears: d('0.5'), volatility: d('0.2') })
    expect(rally.gt(0)).toBe(true)
    const decay = OptionScenario.profit({ legs, futures: d(100), timeToExpiryYears: d('0.1'), volatility: d('0.2') })
    expect(decay.lt(0)).toBe(true)
  })

  it('Underlying legs are linear in the scenario', () => {
    const legs = [leg(underlying(100), 'LONG', d(0), 2)]
    const profit = OptionScenario.profit({ legs, futures: d(105), timeToExpiryYears: d('0.5'), volatility: d('0.2') })
    expectDec(profit, 10)
  })
})

describe('OptionPositionSizing', () => {
  it('Long options - the premium is the risk', () => {
    const result = OptionPositionSizing.long({
      deposit: d(1_000_000), riskPercent: d('0.02'), premiumPerContract: d(4000), commissionRoundTripPerContract: d(20),
    })
    // Risk budget 20,000 / (4000 + 20) = 4 contracts.
    expectDec(result.riskPerLot, 4020)
    expect(result.lotsByRisk).toBe(4)
    expect(result.recommendedLots).toBe(4)
    expect(result.limitedByMargin).toBe(false)
    expectDec(result.totalRisk, 16_080)
  })

  it("Margined options cap by the buyer's margin", () => {
    const result = OptionPositionSizing.long({
      deposit: d(10_000), riskPercent: d('0.5'), premiumPerContract: d(1000), marginPerContract: d(3000),
    })
    expect(result.lotsByRisk).toBe(5)
    expect(result.lotsByMargin).toBe(3)
    expect(result.recommendedLots).toBe(3)
    expect(result.limitedByMargin).toBe(true)
  })

  it('Short options size against a premium stop', () => {
    const result = OptionPositionSizing.short({
      deposit: d(1_000_000), riskPercent: d('0.02'),
      premiumReceivedPerContract: d(3000),
      stopPremiumPerContract: d(5000),
      commissionRoundTripPerContract: d(20),
      marginPerContract: d(15_000),
    })
    // Risk per contract = 2000 + 20; budget 20,000 -> 9 contracts.
    expect(result.lotsByRisk).toBe(9)
    expect(result.lotsByMargin).toBe(66)
    expect(result.recommendedLots).toBe(9)
  })

  it('Short sizing validates the stop and the margin', () => {
    expectCalculationError(
      () =>
        OptionPositionSizing.short({
          deposit: d(1_000_000), riskPercent: d('0.02'),
          premiumReceivedPerContract: d(3000), stopPremiumPerContract: d(2000),
          marginPerContract: d(15_000),
        }),
      'stopOnWrongSide',
    )
    expectCalculationError(() =>
      OptionPositionSizing.short({
        deposit: d(1_000_000), riskPercent: d('0.02'),
        premiumReceivedPerContract: d(3000), stopPremiumPerContract: d(5000),
        marginPerContract: d(0),
      }),
    )
  })
})
