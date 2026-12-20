import { d } from '../core/decimal'
import { TradeEntity, TradeStatus, WatchlistEntity } from '../persistence/Entities'
import { expectDec } from '../test/support'
import { at, mskDay } from './futuresTestSupport'
import { AssetGroups, type Insight, InsightEntries, InsightThresholds, TradeInsights } from './TradeInsights'
import { PlanningBoard } from './TradeJournal'

/** An open trade: tick 1 = 1 money, margin 1 000 per lot, risk 10 unless given. */
function trade(init: Partial<TradeEntity> = {}): TradeEntity {
  return TradeEntity({
    exchangeIDRaw: 'moex', family: 'Si', symbol: 'SiU6', directionRaw: 'long',
    entryPrice: d(100), stopPrice: d(90), lots: 1, plannedRisk: d(10),
    minStep: d(1), stepPrice: d(1), initialMargin: d(1000), statusRaw: TradeStatus.OPEN,
    ...init,
  })
}

function insights(trades: TradeEntity[], deposit: number | null = 1_000_000, watchlist: WatchlistEntity[] = [], thresholds?: InsightThresholds): Insight[] {
  const board = PlanningBoard.build({ exchange: 'MOEX', trades, watchlist, scope: 'open' })
  return TradeInsights.of({ exchange: 'MOEX', board, scope: 'open', deposit: deposit == null ? null : d(deposit), now: at(0), thresholds })
}

const kinds = (list: Insight[]) => list.map((it) => it.kind)
/** A level 900 points away: 900 money per lot, well over each test trade's risk. */
const withTakeProfit = { takeProfits: [{ price: d(1000), lots: null }] }

describe('AssetGroups', () => {
  it('groups contracts that move together, reading Si by exchange', () => {
    expect(AssetGroups.of('moex', 'Si')).toBe('rubFx')
    expect(AssetGroups.of('moex', 'CNY')).toBe('rubFx')
    expect(AssetGroups.of('cme', 'SI')).toBe('preciousMetals')
    expect(AssetGroups.of('moex', 'GOLD')).toBe('preciousMetals')
    expect(AssetGroups.of('cme', 'NQ')).toBe('usEquity')
    expect(AssetGroups.of('moex', 'XYZ')).toBeNull()
  })
})

describe('TradeInsights', () => {
  it('has nothing to say about a modest plan', () => {
    expect(insights([trade(withTakeProfit)])).toEqual([])
    expect(insights([])).toEqual([])
  })

  it('flags the deposit-wide risk and margin, critical first', () => {
    // 3 trades × 30 000 = 9 % at the stops; 3 × 300 000 margin = 90 % of 1 000 000.
    const list = insights([
      trade({ ...withTakeProfit, family: 'BR', symbol: 'BRU6', plannedRisk: d(30000), lots: 300 }),
      trade({ ...withTakeProfit, family: 'GOLD', symbol: 'GDU6', plannedRisk: d(30000), lots: 300 }),
      trade({ ...withTakeProfit, family: 'SBRF', symbol: 'SRU6', plannedRisk: d(30000), lots: 300 }),
    ])
    expect(list[0]).toMatchObject({ kind: 'margin', severity: 'critical' })
    expectDec((list[0] as Extract<Insight, { kind: 'margin' }>).share, 90)
    const total = list.find((it) => it.kind === 'totalRisk') as Extract<Insight, { kind: 'totalRisk' }>
    expect(total.severity).toBe('warning')
    expectDec(total.share, 9)
    // Each trade risks 3 % of the deposit, over the 2 % rule.
    expect(list.filter((it) => it.kind === 'tradeRisk')).toHaveLength(3)
  })

  it('skips the deposit-based ones without a deposit', () => {
    expect(insights([trade({ ...withTakeProfit, plannedRisk: d(500000), lots: 900 })], null)).toEqual([])
  })

  it('finds a trade risking far more than the others', () => {
    const big = trade({ ...withTakeProfit, family: 'BR', symbol: 'BRU6', plannedRisk: d(5000), lots: 10 })
    const list = insights([
      trade({ ...withTakeProfit, family: 'GOLD', symbol: 'GDU6', plannedRisk: d(2000), lots: 10 }),
      trade({ ...withTakeProfit, family: 'SBRF', symbol: 'SRU6', plannedRisk: d(2000), lots: 10 }),
      big,
    ])
    expect(kinds(list)).toEqual(['riskOutlier'])
    const outlier = list[0] as Extract<Insight, { kind: 'riskOutlier' }>
    expect(outlier.trade.id).toBe(big.id)
    expectDec(outlier.times, '2.5')
    expectDec(outlier.typical, 2000)
  })

  it('a trade with its stop at breakeven is no measure of the others', () => {
    // Breakeven risks next to nothing: against it, an ordinary trade would read as an outlier.
    const safe = trade({ ...withTakeProfit, family: 'GOLD', symbol: 'GDU6', plannedRisk: d(2000), lots: 10, stopAtBreakeven: true, commissionRoundTripPerLot: d(1) })
    const list = insights([safe, trade({ ...withTakeProfit, family: 'BR', symbol: 'BRU6', plannedRisk: d(2000), lots: 10 })])
    expect(kinds(list)).toEqual([])
  })

  it('flags take-profits worth less than the stop, and trades without any', () => {
    // Entry 100, stop 90 (risk 10), the level at 105 makes 5: 1 : 0.5.
    const list = insights([trade({ plannedRisk: d(10), takeProfits: [{ price: d(105), lots: null }] }), trade({ family: 'BR', symbol: 'BRU6', plannedRisk: d(10) })])
    expect(kinds(list)).toEqual(['lowRewardToRisk', 'noTakeProfit'])
    expectDec((list[0] as Extract<Insight, { kind: 'lowRewardToRisk' }>).ratio, '0.5')
  })

  it('sees the same bet on currencies that move together, and the opposite directions that cancel', () => {
    const si = trade({ ...withTakeProfit, symbol: 'SiU6' })
    const cny = trade({ ...withTakeProfit, family: 'CNY', symbol: 'CRU6' })
    const oil = trade({ ...withTakeProfit, family: 'BR', symbol: 'BRU6' })
    const same = insights([si, cny, oil])
    expect(kinds(same)).toEqual(['concentration'])
    const bet = same[0] as Extract<Insight, { kind: 'concentration' }>
    expect([bet.group, bet.direction, bet.trades.length]).toEqual(['rubFx', 'LONG', 2])
    expectDec(bet.share.toDecimalPlaces(2), '66.67')
    expect(bet.severity).toBe('warning')
    // A small part of the risk is still worth a note.
    const small = insights([si, cny, { ...oil, plannedRisk: d(100) }])
    expect(small.find((it) => it.kind === 'concentration')).toMatchObject({ severity: 'info' })

    const hedged = insights([si, { ...cny, directionRaw: 'short', stopPrice: d(110), takeProfits: [{ price: d(50), lots: null }] }])
    expect(kinds(hedged)).toEqual(['offsetting'])
    // Two trades on one contract are averaging, not a correlated bet.
    expect(insights([si, trade({ ...withTakeProfit, entryPrice: d(101) })])).toEqual([])
  })

  it('warns about a contract that expires soon', () => {
    const favorite = WatchlistEntity({ exchangeIDRaw: 'moex', family: 'Si', activeSymbol: 'SiU6', displayName: 'SiU6', activeExpiration: mskDay(1970, 1, 3) })
    const list = insights([trade(withTakeProfit)], 1_000_000, [favorite])
    expect(list).toEqual([expect.objectContaining({ kind: 'expiring', severity: 'warning', symbol: 'SiU6', daysLeft: 2 })])
  })
})

describe('InsightThresholds', () => {
  it('reads typed values, blanks as the defaults, with a comma', () => {
    const parsed = InsightThresholds.parse({ tradeRisk: '1,5', totalRiskWarning: '', expiringDays: '10' })
    if (parsed.kind !== 'value') throw new Error('invalid')
    expectDec(parsed.value.tradeRisk, '1.5')
    expectDec(parsed.value.totalRiskWarning, 6)
    expect(parsed.value.expiringDays).toBe(10)
  })

  it('rejects what is not a positive number, fractional days, a ratio of 1 and a critical level under its warning', () => {
    const parsed = InsightThresholds.parse({
      tradeRisk: 'abc', lowRewardToRisk: '0', expiringDays: '2.5', outlierTimes: '1', marginWarning: '90', marginCritical: '80',
    })
    if (parsed.kind !== 'invalid') throw new Error('valid')
    expect(parsed.problems).toEqual({
      tradeRisk: { kind: 'invalid' },
      lowRewardToRisk: { kind: 'invalid' },
      expiringDays: { kind: 'invalid' },
      outlierTimes: { kind: 'invalid' },
      marginCritical: { kind: 'notAbove', other: 'marginWarning' },
    })
  })

  it('stores only what differs from the defaults and reads it back', () => {
    expect(InsightThresholds.encode(InsightThresholds.DEFAULTS)).toBeNull()
    const changed = { ...InsightThresholds.DEFAULTS, tradeRisk: d(1), expiringDays: 3 }
    const stored = InsightThresholds.encode(changed)
    expect(JSON.parse(stored!)).toEqual({ tradeRisk: '1', expiringDays: '3' })
    expect(InsightThresholds.decode(stored)).toEqual(changed)
    expect(InsightThresholds.decode('not json')).toEqual(InsightThresholds.DEFAULTS)
    expect(InsightThresholds.decode(null)).toEqual(InsightThresholds.DEFAULTS)
  })

  it('moves the insights with the thresholds', () => {
    // 15 000 on 1 000 000 is 1.5 %: fine by the 2 % rule, too much at 1 %.
    const one = [trade({ ...withTakeProfit, plannedRisk: d(15000), lots: 100 })]
    expect(insights(one)).toEqual([])
    const strict = { ...InsightThresholds.DEFAULTS, tradeRisk: d(1) }
    expect(kinds(insights(one, 1_000_000, [], strict))).toEqual(['tradeRisk'])
    // An expiration 2 days away is not "soon" with a 1-day warning.
    const favorite = WatchlistEntity({ exchangeIDRaw: 'moex', family: 'Si', activeSymbol: 'SiU6', displayName: 'SiU6', activeExpiration: mskDay(1970, 1, 3) })
    expect(insights([trade(withTakeProfit)], 1_000_000, [favorite], { ...InsightThresholds.DEFAULTS, expiringDays: 1 })).toEqual([])
  })
})

describe('InsightEntries', () => {
  it('lists everything about a trade together, and the trades with only a missing take-profit apart', () => {
    // BR: 5 000 risk with a level making 50 (low R/R) next to two 100s (an outlier); GOLD: no levels.
    const br = trade({ family: 'BR', symbol: 'BRU6', plannedRisk: d(5000), takeProfits: [{ price: d(150), lots: null }] })
    const si = trade({ ...withTakeProfit, plannedRisk: d(100) })
    const gold = trade({ family: 'GOLD', symbol: 'GDU6', plannedRisk: d(100) })
    const entries = InsightEntries.of(insights([si, gold, br]))
    expect(entries.map((it) => (it.kind === 'trade' ? `trade:${it.trade.symbol}:${it.insights.map((f) => f.kind).join('+')}` : it.insight.kind)))
      .toEqual(['trade:BRU6:riskOutlier+lowRewardToRisk', 'noTakeProfit'])
    expect(entries[0].severity).toBe('warning')
    const rest = entries[1]
    expect(rest.kind === 'general' && rest.insight.kind === 'noTakeProfit' && rest.insight.trades.map((it) => it.symbol)).toEqual(['GDU6'])

    // Without levels the outlier gets its missing take-profit in its own entry.
    const bare = InsightEntries.of(insights([si, { ...br, takeProfits: [] }]))
    expect(bare).toHaveLength(1)
    expect(bare[0].kind === 'trade' && bare[0].insights.map((it) => it.kind)).toEqual(['riskOutlier', 'noTakeProfit'])
  })
})

