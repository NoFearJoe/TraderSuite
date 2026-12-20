import { d } from '../core/decimal'
import { Strings, loadTable } from '../i18n/i18n'
import { TradeEntity, TradeStatus } from '../persistence/Entities'
import { setFormattingLocale } from './Formatting'
import { TradePrompt } from './TradePrompt'

const trade = (init: Partial<TradeEntity> = {}) => TradeEntity({
  exchangeIDRaw: 'moex', family: 'Si', symbol: 'SiZ6', directionRaw: 'long',
  entryPrice: d(100), stopPrice: d(90), lots: 4, plannedRisk: d(40),
  minStep: d(1), stepPrice: d(1), initialMargin: d(50), statusRaw: TradeStatus.OPEN,
  takeProfits: [{ price: d(110), lots: null }],
  ...init,
})

describe('TradePrompt', () => {
  it('lists every trade with its figures, the totals, both outcomes and the tasks, in the UI language', async () => {
    setFormattingLocale('ru')
    const strings = new Strings('ru', await loadTable('ru'))
    const text = TradePrompt.build({
      strings,
      exchange: 'MOEX',
      currency: 'RUB',
      deposit: d(1000),
      scope: 'all',
      trades: [trade(), trade({ symbol: 'BRZ6', family: 'BR', directionRaw: 'short', entryPrice: d(80), stopPrice: d(85), takeProfits: [], statusRaw: TradeStatus.PLANNED })],
      familyName: (family) => (family === 'Si' ? 'Доллар / рубль' : family),
    })
    expect(text).toContain('биржа MOEX')
    expect(text).toContain('Депозит: 1 000 RUB.')
    expect(text).toContain('1. Доллар / рубль (SiZ6) · Покупка · В работе')
    expect(text).toContain('2. BR (BRZ6) · Продажа · Запланирована')
    expect(text).toContain('Риск: 40 RUB (4 % депозита)')
    expect(text).toContain('110 × 4 лота')
    expect(text).toContain('+40 RUB')
    // Both at their stops: 1 000 − 80; the first at its take-profit (+40), the second without levels (0).
    expect(text).toContain('депозит станет 920 RUB; если до тейк-профитов — 1 040 RUB')
    expect(text).toContain('Что нужно сделать:')
    expect(text).not.toMatch(/web_|%\d|%s|%d/)
  })

  it('leaves the shares out without a deposit', async () => {
    const strings = new Strings('en', await loadTable('en'))
    const text = TradePrompt.build({
      strings, exchange: 'CME', currency: 'USD', deposit: null, scope: 'open', trades: [trade()], familyName: (it) => it,
    })
    expect(text).toContain('Deposit: not given.')
    expect(text).toContain('Only trades in progress count.')
    expect(text).not.toContain('% of the deposit')
    expect(text).not.toContain('Outcomes')
  })
})
