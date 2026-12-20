import { Black76 } from './Black76'
import { ImpliedVolatility } from './ImpliedVolatility'
import { d } from '../decimal'
import { expectApprox, expectCalculationError } from '../../test/support'

describe('Black76', () => {
  // Price

  it('ATM call reference value (F=K=100, T=1, vol=20 pct, r=0)', () => {
    const price = Black76.price({ type: 'CALL', futures: d(100), strike: d(100), timeToExpiryYears: d(1), volatility: d('0.2') })
    // Textbook value: 100 * (N(0.1) - N(-0.1)) = 7.965567.
    expectApprox(price, '7.965567', '0.0001')
  })

  it('ATM put equals the ATM call when r=0', () => {
    const call = Black76.price({ type: 'CALL', futures: d(100), strike: d(100), timeToExpiryYears: d(1), volatility: d('0.2') })
    const put = Black76.price({ type: 'PUT', futures: d(100), strike: d(100), timeToExpiryYears: d(1), volatility: d('0.2') })
    expectApprox(call, put, '0.000000001')
  })

  it('Put-call parity - C - P = e^(-rT)(F - K)', () => {
    const args = { futures: d(110), strike: d(100), timeToExpiryYears: d('0.5'), volatility: d('0.25'), rate: d('0.05') }
    const call = Black76.price({ type: 'CALL', ...args })
    const put = Black76.price({ type: 'PUT', ...args })
    // e^{-0.025} * 10 = 9.7530991.
    expectApprox(call.minus(put), '9.7530991', '0.000001')
  })

  it('Price is increasing in volatility and above intrinsic', () => {
    const lowVol = Black76.price({ type: 'CALL', futures: d(120), strike: d(100), timeToExpiryYears: d('0.25'), volatility: d('0.1') })
    const highVol = Black76.price({ type: 'CALL', futures: d(120), strike: d(100), timeToExpiryYears: d('0.25'), volatility: d('0.4') })
    expect(highVol.gt(lowVol)).toBe(true)
    expect(lowVol.gt(20)).toBe(true) // above intrinsic F - K
  })

  it('Invalid inputs throw', () => {
    expectCalculationError(() =>
      Black76.price({ type: 'CALL', futures: d(100), strike: d(100), timeToExpiryYears: d(0), volatility: d('0.2') }),
    )
    expectCalculationError(() =>
      Black76.price({ type: 'CALL', futures: d(100), strike: d(100), timeToExpiryYears: d(1), volatility: d(0) }),
    )
    expectCalculationError(() =>
      Black76.price({ type: 'CALL', futures: d(-5), strike: d(100), timeToExpiryYears: d(1), volatility: d('0.2') }),
    )
  })

  // Greeks

  it('ATM greeks reference values', () => {
    const greeks = Black76.greeks({ type: 'CALL', futures: d(100), strike: d(100), timeToExpiryYears: d(1), volatility: d('0.2') })
    expectApprox(greeks.delta, '0.539828', '0.0001')
    expectApprox(greeks.gamma, '0.0198476', '0.00001')
    expectApprox(greeks.vega, '39.6953', '0.001')
    // Theta per year = -3.96953 -> per day.
    expectApprox(greeks.thetaPerDay, '-0.0108754', '0.00001')
    // r = 0: rho = -T * price.
    expectApprox(greeks.rho, '-7.965567', '0.001')
  })

  it('Put delta is negative and mirrors the call', () => {
    const call = Black76.greeks({ type: 'CALL', futures: d(100), strike: d(100), timeToExpiryYears: d(1), volatility: d('0.2') })
    const put = Black76.greeks({ type: 'PUT', futures: d(100), strike: d(100), timeToExpiryYears: d(1), volatility: d('0.2') })
    expect(put.delta.lt(0)).toBe(true)
    // With r = 0: delta_call - delta_put = 1.
    expectApprox(call.delta.minus(put.delta), 1, '0.000001')
    // Gamma and vega are side-independent.
    expectApprox(call.gamma, put.gamma, '0.000000001')
    expectApprox(call.vega, put.vega, '0.000000001')
  })

  // Implied volatility

  it('Implied volatility round-trips the model price', () => {
    const price = Black76.price({ type: 'PUT', futures: d(90), strike: d(100), timeToExpiryYears: d('0.25'), volatility: d('0.35') })
    const vol = ImpliedVolatility.solve({
      type: 'PUT', futures: d(90), strike: d(100), timeToExpiryYears: d('0.25'), optionPrice: price,
    })
    expectApprox(vol, '0.35', '0.0001')
  })

  it('Price outside no-arbitrage bounds throws noSolution', () => {
    // Above the discounted futures price — no vol can produce it.
    expectCalculationError(() =>
      ImpliedVolatility.solve({ type: 'CALL', futures: d(100), strike: d(100), timeToExpiryYears: d(1), optionPrice: d(200) }),
    )
    // Below intrinsic (F=120, K=100, intrinsic 20).
    expectCalculationError(() =>
      ImpliedVolatility.solve({ type: 'CALL', futures: d(120), strike: d(100), timeToExpiryYears: d(1), optionPrice: d(15) }),
    )
  })
})
