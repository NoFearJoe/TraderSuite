import { ExchangeAvailabilityPolicy } from './Availability'

describe('ExchangeAvailabilityPolicy', () => {
  it('picks the default exchange from the browser language', () => {
    expect(ExchangeAvailabilityPolicy.defaultExchange('ru')).toBe('MOEX')
    expect(ExchangeAvailabilityPolicy.defaultExchange('ru-KZ')).toBe('MOEX')
    expect(ExchangeAvailabilityPolicy.defaultExchange('en-RU')).toBe('MOEX')
    expect(ExchangeAvailabilityPolicy.defaultExchange('de-DE')).toBe('EUREX')
    expect(ExchangeAvailabilityPolicy.defaultExchange('fr')).toBe('EUREX')
    expect(ExchangeAvailabilityPolicy.defaultExchange('en-SG')).toBe('SGX')
    expect(ExchangeAvailabilityPolicy.defaultExchange('en-US')).toBe('CME')
    expect(ExchangeAvailabilityPolicy.defaultExchange(null)).toBe('CME')
  })
})
