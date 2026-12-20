import { TradeEntity } from '../persistence/Entities'
import { expectDec } from '../test/support'
import { Deposits } from './Deposits'

describe('Deposits', () => {
  it('reads the balance and the default risk, tolerant of a comma and spaces', () => {
    const deposit = Deposits.make({ balanceText: '1 500 000,5', riskText: '1,5' })
    expectDec(Deposits.balance(deposit)!, '1500000.5')
    expectDec(Deposits.riskPercent(deposit)!, '1.5')
    expect(Deposits.balance(Deposits.make())).toBeNull()
    expect(Deposits.riskPercent(Deposits.make({ riskText: '150' }))).toBeNull()
  })

  it('needs a name; a balance and a risk are optional but must read', () => {
    expect(Deposits.validate({ name: 'ИИС', balanceText: '', riskText: '' })).toEqual({})
    expect(Deposits.validate({ name: ' ', balanceText: '-5', riskText: '101' })).toEqual({ name: 'empty', balance: 'invalid', risk: 'invalid' })
  })

  it('survives a round trip and drops what it cannot read', () => {
    const list = [Deposits.make({ name: 'A', balanceText: '10', riskText: '1' }), Deposits.make()]
    expect(Deposits.decode(Deposits.encode(list))).toEqual(list)
    expect(Deposits.decode('[{"name":"no id"}, 5]')).toEqual([])
    expect(Deposits.decode('not json')).toEqual([])
  })

  it('gives a trade with no (or a deleted) deposit to the first one', () => {
    const [first, second] = [Deposits.make(), Deposits.make()]
    const list = [first, second]
    expect(Deposits.owns(list, first, TradeEntity({ depositID: null }))).toBe(true)
    expect(Deposits.owns(list, second, TradeEntity({ depositID: second.id }))).toBe(true)
    expect(Deposits.owns(list, first, TradeEntity({ depositID: second.id }))).toBe(false)
    expect(Deposits.owns(list, first, TradeEntity({ depositID: 'gone' }))).toBe(true)
  })
})
