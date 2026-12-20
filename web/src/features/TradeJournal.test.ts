import { Temporal } from 'temporal-polyfill'
import { d } from '../core/decimal'
import { ExchangeRegistry } from '../exchange/ExchangeRegistry'
import { TradeEntity, TradeStatus, WatchlistEntity } from '../persistence/Entities'
import { InMemoryKeyValueStore } from '../persistence/KeyValueStore'
import { useStoreTest } from '../persistence/StoreTestSupport'
import { expectDec } from '../test/support'
import { AppEnvironment } from './AppEnvironment'
import { AveragingCalcDraft, LotCalcDraft, LotCalcInputs } from './Calculators'
import { JournalPeriod } from './JournalPeriod'
import { ListAdapter, at, mskDay, spec, summary } from './futuresTestSupport'
import {
  JournalBoard, JournalSummary, PlanningBoard, PlanningScope, PnLSimulation, TradeFigures, TradeJournal, TradePlan, TradeTotals, remainingTakeProfits,
} from './TradeJournal'
import { AveragingViewModel, type InstrumentDetail, LotCalcViewModel, TradeEditorViewModel } from './ViewModels'

const detail: InstrumentDetail = { exchange: 'MOEX', family: 'Si', symbol: 'SiU6', expiration: mskDay(2030, 9, 18), iconUrl: null }

/** A long SiU6 plan on the test spec (tick 1 = 1, margin 5 000, no fee). */
function plan(init: Partial<TradePlan> = {}): TradePlan {
  return {
    exchange: 'MOEX', family: 'Si', symbol: 'SiU6', direction: 'LONG',
    entry: d(100), stop: d(90), lots: 4, riskPercent: d('0.01'), plannedRisk: d(40),
    spec: spec('SiU6'), takeProfits: [],
    ...init,
  }
}

function trade(init: Partial<TradeEntity> = {}): TradeEntity {
  return TradeEntity({
    exchangeIDRaw: 'moex', family: 'Si', symbol: 'SiU6', directionRaw: 'long',
    entryPrice: d(100), stopPrice: d(90), lots: 4, plannedRisk: d(40),
    minStep: d(1), stepPrice: d(1), initialMargin: d(5000), statusRaw: TradeStatus.PLANNED,
    ...init,
  })
}

describe('calculator take-profits', () => {
  const sized = (configure: (inputs: LotCalcInputs) => void) => {
    const inputs = new LotCalcInputs()
    inputs.entryText = '100'
    inputs.stopText = '90'
    configure(inputs)
    // Risk 1 % of 100 000 = 1 000 / 10 per lot = 100 lots; margin 5 000 caps at 20.
    const outcome = inputs.outcome(d(100000), spec('SiU6'))
    if (outcome.kind !== 'value') throw new Error(outcome.kind)
    return outcome.value
  }

  it('shows nothing without levels', () => {
    expect(sized(() => undefined).takeProfit).toEqual({ kind: 'none' })
  })

  it('splits the lots between the levels and compares the profit to the loss at the stop', () => {
    const result = sized((it) => {
      it.commitTakeProfit(null, '110', '')
      it.commitTakeProfit(null, '130', '')
    })
    if (result.takeProfit.kind !== 'plan') throw new Error(result.takeProfit.kind)
    // 10 lots × 10 + 10 lots × 30 = 400 against 20 lots × 10 = 200 at the stop.
    expect(result.takeProfit.plan.legs.map((it) => it.lots)).toEqual([10, 10])
    expectDec(result.takeProfit.plan.totalProfit, 400)
    expectDec(result.takeProfit.rewardToRisk!, 2)
  })

  it('names a level on the wrong side and too many lots', () => {
    expect(sized((it) => it.commitTakeProfit(null, '95', '')).takeProfit)
      .toEqual({ kind: 'invalid', message: 'web_error_tp_below_entry_long', args: [1] })
    expect(sized((it) => it.commitTakeProfit(null, '110', '25')).takeProfit)
      .toEqual({ kind: 'invalid', message: 'web_error_tp_too_many_lots', args: [20] })
    expect(sized((it) => it.commitTakeProfit(null, 'abc', '')).takeProfit).toEqual({ kind: 'incomplete' })
  })

  it('previews the level being typed: its profit, and the lots the other levels leave', () => {
    const inputs = new LotCalcInputs()
    inputs.entryText = '100'
    inputs.stopText = '90'
    inputs.commitTakeProfit(null, '110', '5')
    const preview = (id: string | null, price: string, lots: string) => inputs.takeProfitPreview(id, price, lots, d(100000), spec('SiU6'))

    // A new level: 20 lots less the 5 the first names; blank, it takes those 15 at 30 points each.
    const added = preview(null, '130', '')
    expect([added.positionLots, added.freeLots, added.index]).toEqual([20, 15, 1])
    if (added.display.kind !== 'plan') throw new Error(added.display.kind)
    expect(added.display.plan.legs[1].lots).toBe(15)
    expectDec(added.display.plan.legs[1].profit, 450)
    expect(inputs.takeProfits).toHaveLength(1)

    // Editing the first level: no other level names lots, so "all" is the whole position.
    const edited = preview(inputs.takeProfits[0].id, '120', '20')
    expect([edited.freeLots, edited.index]).toEqual([20, 0])
    expect(preview(null, '', '').display).toEqual({ kind: 'none' })
    expect(inputs.takeProfitPreview(null, '130', '', null, spec('SiU6')).positionLots).toBeNull()
  })

  it('a level emptied in its dialog is removed', () => {
    const inputs = new LotCalcInputs()
    inputs.commitTakeProfit(null, '110', '')
    inputs.commitTakeProfit(inputs.takeProfits[0].id, ' ', '')
    expect(inputs.takeProfits).toEqual([])
  })

  it('round-trips the levels through the drafts', () => {
    const draft = LotCalcDraft({ entryText: '1', takeProfits: [{ priceText: '110', lotsText: '2' }] })
    expect(LotCalcDraft.decode(LotCalcDraft.encode(draft))).toEqual(draft)
    expect(LotCalcDraft.decode('{"entryText":"1"}')?.takeProfits).toEqual([])
    expect(LotCalcDraft.isEmpty(LotCalcDraft({ takeProfits: [{ priceText: '110', lotsText: '' }] }))).toBe(false)
    expect(AveragingCalcDraft.decode(AveragingCalcDraft.encode(AveragingCalcDraft({ takeProfits: [{ priceText: '5', lotsText: '' }] })))?.takeProfits)
      .toEqual([{ priceText: '5', lotsText: '' }])
  })
})

describe('calculator plans for the journal', () => {
  const db = useStoreTest()
  let env: AppEnvironment
  beforeEach(() => {
    env = new AppEnvironment({
      database: db.database,
      registry: new ExchangeRegistry([new ListAdapter([summary('SiU6', 'Si', 'Si-9.26', mskDay(2030, 9, 18))])]),
      preferences: new InMemoryKeyValueStore(),
      languageTag: 'ru-RU',
    })
    env.setDepositText('MOEX', 'futures', '100000')
  })

  it('the lot calculator saves the sized trade with its levels, and none while a level is wrong', async () => {
    const model = new LotCalcViewModel(detail, env)
    await model.load()
    await model.edit((it) => {
      it.entryText = '100'
      it.stopText = '90'
      it.commitTakeProfit(null, '120', '5')
    })
    const saved = model.plan!
    expect(saved.lots).toBe(20)
    expectDec(saved.plannedRisk, 200)
    expectDec(saved.riskPercent, '0.01')
    expect(saved.takeProfits).toEqual([{ price: d(120), lots: 5 }])

    await model.edit((it) => it.commitTakeProfit(it.takeProfits[0].id, '80', ''))
    expect(model.plan).toBeNull()
  })

  it('the averaging calculator saves the new leg, its levels split evenly', async () => {
    const model = new AveragingViewModel(detail, env)
    await model.load()
    await model.edit((it) => {
      it.commitLeg(null, '100', '5')
      it.newEntryText = '95'
      it.stopText = '90'
      it.commitTakeProfit(null, '110', '4')
    })
    const saved = model.plan!
    // Budget 2 000; the open leg risks 50, so 1 950 / 5 per lot = 390, capped by margin: (100 000 - 25 000) / 5 000 = 15.
    expect(saved.lots).toBe(15)
    expectDec(saved.entry, 95)
    expectDec(saved.plannedRisk, 75)
    expect(saved.takeProfits).toEqual([{ price: d(110), lots: null }])
  })

  it('the trade dialog adds a trade in the chosen status and edits it in place', async () => {
    const adding = new TradeEditorViewModel(detail, env)
    await adding.load()
    await adding.edit((it) => {
      it.entryText = '100'
      it.stopText = '90'
    })
    adding.setStatus(TradeStatus.OPEN)
    expect(await adding.save()).toBe(true)
    const [saved] = await env.trades.all()
    expect(saved.statusRaw).toBe('open')
    expect(await env.calcDrafts.draft('moex', 'SiU6', 'lot')).toBeNull()

    const editing = new TradeEditorViewModel(detail, env, saved)
    expect(editing.inputs.entryText).toBe('100')
    expect(editing.inputs.riskChoice).toEqual({ kind: 'preset', percent: d(1) })
    await editing.load()
    await editing.edit((it) => { it.stopText = '95' })
    expect(await editing.save()).toBe(true)
    const all = await env.trades.all()
    expect(all).toHaveLength(1)
    expectDec(all[0].stopPrice, 95)
    expect(all[0].planKey).toBe('SiU6|long|100|95')
    expect(all[0].statusRaw).toBe('open')
  })

  it('the trade dialog counts only the lots still held of a trade closed in part', async () => {
    const adding = new TradeEditorViewModel(detail, env)
    await adding.load()
    await adding.edit((it) => {
      it.entryText = '100'
      it.stopText = '90'
      it.commitTakeProfit(null, '120', '')
    })
    adding.setStatus(TradeStatus.OPEN)
    expect(await adding.save()).toBe(true)
    const [saved] = await env.trades.all()
    expect(new TradeEditorViewModel(detail, env, saved).heldFigures).toBeNull()

    const partly = await TradeJournal.exit(env.trades, saved, 5, d(110))
    const editing = new TradeEditorViewModel(detail, env, partly)
    await editing.load()
    const whole = editing.result!
    expect(whole.lots).toBe(20)
    const held = editing.heldFigures!
    expect(held.lots).toBe(15)
    expectDec(held.margin, whole.margin.times(15).div(20))
    // 15 lots × 20 ticks, not the whole position's 20 lots.
    expect(held.takeProfit!.legs.map((it) => it.lots)).toEqual([15])
    if (whole.takeProfit.kind !== 'plan') throw new Error(whole.takeProfit.kind)
    expectDec(held.takeProfit!.totalProfit, whole.takeProfit.plan.totalProfit.times(15).div(20))
  })
})

describe('TradeJournal', () => {
  const db = useStoreTest()
  const store = () => new AppEnvironment({
    database: db.database, registry: new ExchangeRegistry([]), preferences: new InMemoryKeyValueStore(),
  }).trades

  it('saves a plan as planned, with its snapshot, and finds it as the active trade', async () => {
    const trades = store()
    const saved = await TradeJournal.save(trades, plan({ takeProfits: [{ price: d(120), lots: null }] }))
    expect(saved.statusRaw).toBe('planned')
    expectDec(saved.initialMargin, 5000)
    const found = await trades.activeTrade(saved)
    expect(found?.id).toBe(saved.id)
    expect(found?.takeProfits).toEqual([{ price: d(120), lots: null }])
  })

  it('tells when the calculator no longer matches the saved trade, and updates it', async () => {
    const trades = store()
    const saved = await TradeJournal.save(trades, plan())
    expect(TradePlan.differs(saved, plan())).toBe(false)
    const changed = plan({ lots: 3, takeProfits: [{ price: d(130), lots: 1 }] })
    expect(TradePlan.differs(saved, changed)).toBe(true)
    await TradeJournal.update(trades, saved, changed)
    const back = (await trades.trade(saved.id))!
    expect(back.lots).toBe(3)
    expect(back.takeProfits).toEqual([{ price: d(130), lots: 1 }])
  })

  it('planned goes to open, restamping the entry time; open closes with a result', async () => {
    const trades = store()
    const saved = await TradeJournal.save(trades, plan(), TradeStatus.PLANNED, at(1))
    const open = await TradeJournal.changeStatus(trades, saved, TradeStatus.OPEN, null, at(5))
    expect(open.statusRaw).toBe('open')
    expect(open.openedAt.epochMilliseconds).toBe(5000)
    const closed = await TradeJournal.changeStatus(trades, open, TradeStatus.CLOSED, d(115), at(9))
    expectDec(closed.profit!, 60)
    expectDec(closed.exitPrice!, 115)
    expect(closed.closedAt?.epochMilliseconds).toBe(9000)
    expect(await trades.activeTrade(saved)).toBeNull()
  })

  it('planned closes at once; without an exit price there is no result', async () => {
    const trades = store()
    const saved = await TradeJournal.save(trades, plan())
    const closed = await TradeJournal.changeStatus(trades, saved, TradeStatus.CLOSED)
    expect(closed.statusRaw).toBe('closed')
    expect(closed.profit).toBeNull()
  })

  it('a trade never goes back', async () => {
    const trades = store()
    const open = await TradeJournal.save(trades, plan(), TradeStatus.OPEN)
    expect((await TradeJournal.changeStatus(trades, open, TradeStatus.PLANNED)).statusRaw).toBe('open')
    const closed = await TradeJournal.changeStatus(trades, open, TradeStatus.CLOSED)
    expect((await TradeJournal.changeStatus(trades, closed, TradeStatus.OPEN)).statusRaw).toBe('closed')
  })

  it('closes an open trade in parts: it stays open until every lot is closed, then books the sum', async () => {
    const trades = store()
    const open = await TradeJournal.save(trades, plan(), TradeStatus.OPEN, at(1))
    const part = await TradeJournal.exit(trades, open, 1, d(115), at(3))
    expect(part.statusRaw).toBe('open')
    expect(TradeEntity.remainingLots(part)).toBe(3)
    expect(part.profit).toBeNull()
    // The exits survive the store.
    const stored = (await trades.trade(open.id))!
    expect(stored.exits).toHaveLength(1)
    expect(stored.exits[0].lots).toBe(1)
    expectDec(stored.exits[0].price!, 115)
    expectDec(stored.exits[0].profit!, 15)
    expect(stored.exits[0].closedAt.epochMilliseconds).toBe(3000)
    expect(TradeJournal.realized(stored)).toEqual({ lots: 1, profit: d(15) })
    expect((await trades.activeTrade(open))?.id).toBe(open.id)

    // Closing the rest completes it: 15 + 3 × 10 = 45 at an average exit of (115 + 3 × 110) / 4.
    const closed = await TradeJournal.changeStatus(trades, stored, TradeStatus.CLOSED, d(110), at(9))
    expect(closed.statusRaw).toBe('closed')
    expect(closed.exits.map((it) => it.lots)).toEqual([1, 3])
    expectDec(closed.profit!, 45)
    expectDec(closed.exitPrice!, '111.25')
    expect(closed.closedAt?.epochMilliseconds).toBe(9000)
    expect(TradeEntity.remainingLots(closed)).toBe(0)
  })

  it('ignores lots outside 1…remaining, and a part of a planned trade', async () => {
    const trades = store()
    const open = await TradeJournal.save(trades, plan(), TradeStatus.OPEN)
    for (const lots of [0, -1, 5, 1.5]) expect(await TradeJournal.exit(trades, open, lots, d(110))).toBe(open)
    const planned = await TradeJournal.save(trades, plan({ entry: d(101) }))
    expect(await TradeJournal.exit(trades, planned, 2, d(110))).toBe(planned)
    expect((await TradeJournal.exit(trades, planned, 4, d(110))).statusRaw).toBe('closed')
  })

  it('has no total result when a part closed without a price', async () => {
    const trades = store()
    const open = await TradeJournal.save(trades, plan(), TradeStatus.OPEN)
    const part = await TradeJournal.exit(trades, open, 2, null)
    expect(TradeJournal.realized(part)).toEqual({ lots: 2, profit: null })
    const closed = await TradeJournal.exit(trades, part, 2, d(110))
    expect(closed.statusRaw).toBe('closed')
    expect(closed.profit).toBeNull()
    expect(closed.exitPrice).toBeNull()
  })

  it('hides a trade and shows it again', async () => {
    const trades = store()
    const saved = await TradeJournal.save(trades, plan())
    await trades.setHidden(saved, true)
    expect((await trades.trade(saved.id))?.isHidden).toBe(true)
  })
})

describe('TradeFigures and TradeTotals', () => {
  it('derives value, risk, margin and the take-profit plan from the snapshot', () => {
    const figures = TradeFigures.of(trade({ takeProfits: [{ price: d(110), lots: null }, { price: d(120), lots: null }] }))
    expectDec(figures.positionValue, 400)
    expectDec(figures.risk, 40)
    expectDec(figures.margin, 20000)
    expectDec(figures.takeProfit!.totalProfit, 60)
    expectDec(figures.rewardToRisk!, '1.5')
  })

  it('a trade whose levels no longer fit has no plan', () => {
    expect(TradeFigures.of(trade({ takeProfits: [{ price: d(110), lots: 9 }] })).takeProfit).toBeNull()
  })

  it('sums the trades; reward to risk counts only trades with levels', () => {
    const totals = TradeTotals.of([
      trade({ takeProfits: [{ price: d(120), lots: null }] }),
      trade({ statusRaw: 'open', plannedRisk: d(60) }),
    ])
    expect(totals.count).toBe(2)
    expect(totals.openCount).toBe(1)
    expect(totals.plannedCount).toBe(1)
    expect(totals.lots).toBe(8)
    expectDec(totals.risk, 100)
    expectDec(totals.margin, 40000)
    expectDec(totals.takeProfit, 80)
    expect(totals.withoutTakeProfit).toBe(1)
    expectDec(totals.rewardToRisk!, 2)
    expect(TradeTotals.of([trade()]).rewardToRisk).toBeNull()
  })

  it('a trade in progress with its stop at breakeven risks only the commission', () => {
    // 4 lots, 3 a lot round trip; one lot already closed: 3 held risk 9.
    const levels = { takeProfits: [{ price: d(120), lots: null }] }
    const open = trade({
      ...levels, statusRaw: TradeStatus.OPEN, commissionRoundTripPerLot: d(3), stopAtBreakeven: true,
      exits: [{ lots: 1, price: d(110), profit: d(7), closedAt: at(1) }],
    })
    const figures = TradeFigures.of(open)
    expect(figures.atBreakeven).toBe(true)
    expectDec(figures.risk, 9)
    expect(figures.rewardToRisk).toBeNull()
    // Only while in progress: a planned trade keeps its stop.
    expect(TradeFigures.of({ ...open, statusRaw: TradeStatus.PLANNED }).atBreakeven).toBe(false)

    // The totals count its small risk and its take-profit, but leave it out of the reward/risk.
    const other = trade({ ...levels, statusRaw: TradeStatus.OPEN }) // risk 40, 80 at the level
    const totals = TradeTotals.of([open, other])
    expectDec(totals.risk, 49)
    expectDec(totals.takeProfit, 131) // 3 × 20 less 9 commission, and 80
    expectDec(totals.rewardToRisk!, 2)
    expect(totals.breakevenCount).toBe(1)
    expect(TradeTotals.of([open]).rewardToRisk).toBeNull()

    // At its stop on the P&L chart it loses the commission alone.
    expectDec(PnLSimulation.run(d(1000), [open], new Set([open.id])).end, 991)
  })

  it('the journal still measures a breakeven trade by the stop it planned', () => {
    const open = trade({
      statusRaw: TradeStatus.OPEN, stopAtBreakeven: true, takeProfits: [{ price: d(130), lots: null }],
      exits: [{ lots: 1, price: d(115), profit: d(15), closedAt: at(20) }],
    })
    const summary = JournalSummary.of([open], null)
    expectDec(summary.plannedRewardToRisk!, 3)
    expectDec(summary.averageR!, '1.5')
  })
})

describe('PlanningBoard', () => {
  const favorite = (symbol: string, sortOrder: number) =>
    WatchlistEntity({ exchangeIDRaw: 'moex', family: symbol.slice(0, 2), activeSymbol: symbol, displayName: symbol, sortOrder })

  it('has a column per favorite in order, then contracts with trades, and leaves closed and other exchanges out', () => {
    const board = PlanningBoard.build({
      exchange: 'MOEX',
      watchlist: [favorite('SiU6', 1), favorite('BRQ6', 0), WatchlistEntity({ exchangeIDRaw: 'cme', activeSymbol: 'ESU6' })].sort((a, b) => a.sortOrder - b.sortOrder),
      trades: [
        trade({ symbol: 'SiU6' }),
        trade({ symbol: 'GDZ6' }),
        trade({ symbol: 'SiU6', statusRaw: 'closed' }),
        trade({ symbol: 'ESU6', exchangeIDRaw: 'cme' }),
      ],
      scope: 'all',
    })
    expect(board.columns.map((it) => [it.symbol, it.isFavorite, it.trades.length])).toEqual([
      ['BRQ6', true, 0], ['SiU6', true, 1], ['GDZ6', false, 1],
    ])
    expect(board.totals.count).toBe(2)
  })

  it('orders a column in progress first, then planned, each by entry price', () => {
    const board = PlanningBoard.build({
      exchange: 'MOEX',
      watchlist: [],
      trades: [
        trade({ entryPrice: d(90) }),
        trade({ entryPrice: d(120), statusRaw: 'open' }),
        trade({ entryPrice: d(80) }),
        trade({ entryPrice: d(100), statusRaw: 'open' }),
      ],
      scope: 'open',
    })
    expect(board.columns[0].trades.map((it) => it.entryPrice.toNumber())).toEqual([100, 120, 80, 90])
  })

  it('shows hidden trades but leaves them out of the column and overall totals', () => {
    const board = PlanningBoard.build({
      exchange: 'MOEX',
      watchlist: [],
      trades: [trade(), trade({ isHidden: true, plannedRisk: d(1000) })],
      scope: 'all',
    })
    expect(board.columns[0].trades).toHaveLength(2)
    expectDec(board.columns[0].totals.risk, 40)
    expectDec(board.totals.risk, 40)
    expect(board.hiddenCount).toBe(1)
    // With only the trades in progress counted, a hidden planned trade is out of the sums anyway.
    const open = PlanningBoard.build({ exchange: 'MOEX', watchlist: [], trades: [trade({ isHidden: true }), trade({ isHidden: true, statusRaw: 'open' })], scope: 'open' })
    expect(open.hiddenCount).toBe(1)
  })

  it('counts only the trades in progress by default and the planned ones too with all', () => {
    const trades = [trade({ statusRaw: 'open' }), trade({ plannedRisk: d(100) })]
    const build = (scope: PlanningScope) => PlanningBoard.build({ exchange: 'MOEX', watchlist: [], trades, scope })
    const open = build(PlanningScope.DEFAULT)
    expect(open.columns[0].trades).toHaveLength(2)
    expect(open.totals.count).toBe(1)
    expectDec(open.totals.risk, 40)
    expectDec(open.columns[0].totals.risk, 40)
    expectDec(build('all').totals.risk, 140)
    expect(PlanningScope.of('bogus')).toBe('open')
  })
})

describe('partial exits in the figures', () => {
  // 4 lots, risk 40, take-profits 2 at 110 and the rest (2) at 130; 3 lots already closed.
  const partly = trade({
    statusRaw: TradeStatus.OPEN,
    takeProfits: [{ price: d(110), lots: 2 }, { price: d(130), lots: null }],
    exits: [{ lots: 3, price: d(112), profit: d(36), closedAt: at(2) }],
  })

  it('takes the closed lots off the take-profits in order', () => {
    expect(remainingTakeProfits(partly)).toEqual([{ price: d(130), lots: 1 }])
    expect(remainingTakeProfits({ ...partly, exits: [] })).toEqual(partly.takeProfits)
  })

  it('counts only the lots still held', () => {
    const figures = TradeFigures.of(partly)
    expect(figures.lots).toBe(1)
    expectDec(figures.risk, 10)
    expectDec(figures.margin, 5000)
    expectDec(figures.takeProfit!.totalProfit, 30)
    expectDec(figures.rewardToRisk!, 3)
  })

  it('leaves the closed part out of the planning sums', () => {
    const board = PlanningBoard.build({ exchange: 'MOEX', watchlist: [], trades: [partly, trade({ statusRaw: TradeStatus.OPEN })], scope: 'open' })
    expect(board.totals.count).toBe(2)
    expect(board.totals.lots).toBe(5)
    expectDec(board.totals.risk, 50)
    expectDec(board.totals.margin, 25000)
  })
})

describe('PnLSimulation', () => {
  it('adds every take-profit by default and takes the loss at the stop of the trades picked', () => {
    // A long of 4 lots at 100, stop 90 (risk 40), take-profit at 110: 4 × 10 = 40 profit, no commission.
    const winner = trade({ id: 'a', statusRaw: 'open', takeProfits: [{ price: d(110), lots: null }] })
    const loser = trade({ id: 'b', statusRaw: 'open', takeProfits: [{ price: d(120), lots: null }] })
    const bare = trade({ id: 'c', statusRaw: 'open' })
    const path = PnLSimulation.run(d(1000), [winner, loser, bare], new Set(['b']))
    expect(path.steps.map((it) => it.outcome)).toEqual(['takeProfit', 'stopLoss', 'takeProfit'])
    expect(path.steps.map((it) => it.deposit.toNumber())).toEqual([1040, 1000, 1000])
    expectDec(path.end, 1000)
    expectDec(path.change, 0)
    expectDec(path.high, 1040)
    expectDec(path.low, 1000)
    expect([path.takeProfitCount, path.stopLossCount, path.withoutTakeProfit]).toEqual([2, 1, 1])

    const allStopped = PnLSimulation.run(d(1000), [winner, loser], new Set(['a', 'b']))
    expectDec(allStopped.end, 920)
    expectDec(allStopped.low, 920)
    expectDec(allStopped.changePercent!, -8)
  })

  it('runs the trades the sums count, column by column', () => {
    const board = PlanningBoard.build({
      exchange: 'MOEX',
      watchlist: [],
      trades: [trade({ symbol: 'SiU6', statusRaw: 'open' }), trade({ symbol: 'BRQ6' }), trade({ symbol: 'BRQ6', statusRaw: 'open', isHidden: true })],
      scope: 'all',
    })
    expect(PnLSimulation.trades(board, 'all').map((it) => it.symbol)).toEqual(['BRQ6', 'SiU6'])
    expect(PnLSimulation.trades(board, 'open').map((it) => it.symbol)).toEqual(['SiU6'])
  })
})

describe('JournalBoard', () => {
  it('groups by status, newest close first, and counts only booked results', () => {
    const board = JournalBoard.build([
      trade({ statusRaw: 'closed', closedAt: at(1), profit: d(80), plannedRisk: d(40) }),
      trade({ statusRaw: 'closed', closedAt: at(3), profit: d(-40), plannedRisk: d(40) }),
      trade({ statusRaw: 'closed', closedAt: at(2), profit: null }),
      trade({ statusRaw: 'open' }),
      trade(),
    ])
    expect(board.open).toHaveLength(1)
    expect(board.planned).toHaveLength(1)
    expect(board.closed.map((it) => it.closedAt?.epochMilliseconds)).toEqual([3000, 2000, 1000])
    const stats = board.stats!
    expect(stats.closedCount).toBe(2)
    expect(stats.winCount).toBe(1)
    expectDec(stats.winRatePercent, 50)
    expectDec(stats.totalProfit, 40)
    expectDec(stats.averageR!, '0.5')
  })

  it('has no stats without a booked result', () => {
    expect(JournalBoard.build([trade({ statusRaw: 'closed', profit: null })]).stats).toBeNull()
  })
})

describe('JournalSummary', () => {
  // Long 4 lots at 100, stop 90: risk 40 (1R = 40). Levels at 130 plan 120 (3R), at 120 plan 80 (2R).
  const closed = (init: Partial<TradeEntity>) => trade({ statusRaw: TradeStatus.CLOSED, ...init })
  const a = closed({ family: 'Si', symbol: 'SiU6', profit: d(80), takeProfits: [{ price: d(130), lots: null }] })
  const b = closed({ family: 'Si', symbol: 'SiU6', profit: d(-40), takeProfits: [{ price: d(120), lots: null }] })
  const c = closed({ family: 'BR', symbol: 'BRU6', profit: d(20) })
  const trades = [
    a, b, c,
    trade({ family: 'Si', symbol: 'SiU6', statusRaw: TradeStatus.OPEN }),
    trade({ family: 'BR', symbol: 'BRU6', statusRaw: TradeStatus.OPEN }),
    trade({ family: 'GOLD', symbol: 'GDU6' }),
    closed({ family: 'GOLD', symbol: 'GDU6', profit: null }),
  ]

  it('sums the completed trades with a result', () => {
    const summary = JournalSummary.of(trades, d(1000))
    expect([summary.total, summary.openCount, summary.plannedCount, summary.closedCount, summary.winCount, summary.lossCount])
      .toEqual([7, 2, 1, 3, 2, 1])
    expectDec(summary.totalProfit, 60)
    expectDec(summary.profitPercent!, 6)
    expectDec(summary.winRatePercent!.toDecimalPlaces(2), '66.67')
    expectDec(summary.averageWin!, 50)
    expectDec(summary.averageLoss!, -40)
    expectDec(summary.actualRewardToRisk!, '1.25')
    expectDec(summary.averageR!, '0.5')
  })

  it('compares the planned take-profits with what the same trades made', () => {
    const summary = JournalSummary.of(trades, null)
    expectDec(summary.plannedRewardToRisk!, '2.5')
    // a planned 3R and made 2R, b planned 2R and lost 1R: 0.5R of 2.5R is 20 % of the plan.
    expect(summary.plan?.count).toBe(2)
    expectDec(summary.plan!.plannedR, '2.5')
    expectDec(summary.plan!.actualR, '0.5')
    expectDec(summary.plan!.percent, 20)
    expect(summary.profitPercent).toBeNull()
  })

  it('names the most traded and the best and worst contracts and trades', () => {
    const summary = JournalSummary.of(trades, null)
    expect(summary.popular).toMatchObject({ family: 'Si', count: 3 })
    expect(summary.mostProfitable?.family).toBe('Si')
    expectDec(summary.mostProfitable!.profit, 40)
    expect(summary.leastProfitable).toBeNull() // nothing lost money overall
    expect(summary.best?.trade.id).toBe(a.id)
    expect(summary.worst?.trade.id).toBe(b.id)
    const losing = JournalSummary.of([...trades, closed({ family: 'BR', symbol: 'BRU6', profit: d(-100) })], null)
    expect(losing.leastProfitable?.family).toBe('BR')
    expectDec(losing.leastProfitable!.profit, -80)
  })

  it('counts the parts already closed of a trade in progress, in R of their share of the risk', () => {
    // 4 lots, risk 40 (10 a lot): 1 lot closed at 115 made 15, 1.5R of its 10; another part has no price.
    const partly = trade({
      family: 'BR', symbol: 'BRU6', statusRaw: TradeStatus.OPEN, takeProfits: [{ price: d(130), lots: null }],
      exits: [
        { lots: 1, price: d(115), profit: d(15), closedAt: at(20) },
        { lots: 1, price: null, profit: null, closedAt: at(21) },
      ],
    })
    const summary = JournalSummary.of([a, partly], null)
    expect([summary.closedCount, summary.partialCount, summary.winCount]).toEqual([2, 1, 2])
    expectDec(summary.totalProfit, 95)
    // a made 2R, the part 1.5R; both planned 3R.
    expectDec(summary.averageR!, '1.75')
    expectDec(summary.plan!.actualR, '1.75')
    expectDec(summary.plan!.plannedR, 3)
    expect(summary.mostProfitable?.family).toBe('Si')
    const result = JournalSummary.of([partly], null).best!
    expect([result.partial, result.lots]).toEqual([true, 1])
    expectDec(result.risk, 10)
    expect(result.closedAt?.epochMilliseconds).toBe(20000)
    // Completed with an unpriced last part, a trade still counts the parts that had a price.
    const done = { ...partly, statusRaw: TradeStatus.CLOSED, profit: null }
    expect(JournalSummary.of([done], null)).toMatchObject({ closedCount: 1, partialCount: 0 })
  })

  it('counts only what was booked inside a period', () => {
    const instant = (text: string) => Temporal.Instant.from(text)
    // The week of Mon 16 – Sun 22 Nov 2026, Moscow time.
    const week = JournalPeriod.range(JournalPeriod.of('week', Temporal.PlainDate.from('2026-11-18')))!
    const inside = closed({ family: 'Si', profit: d(80), closedAt: instant('2026-11-16T00:30:00+03:00') })
    const before = closed({ family: 'Si', profit: d(-40), closedAt: instant('2026-11-15T23:59:00+03:00') })
    const after = closed({ family: 'BR', profit: d(20), closedAt: instant('2026-11-23T00:00:00+03:00') })
    // In progress: one part closed inside, one the week before.
    const partly = trade({
      family: 'GOLD', symbol: 'GDU6', statusRaw: TradeStatus.OPEN,
      exits: [
        { lots: 1, price: d(115), profit: d(15), closedAt: instant('2026-11-20T12:00:00+03:00') },
        { lots: 1, price: d(110), profit: d(10), closedAt: instant('2026-11-10T12:00:00+03:00') },
      ],
    })
    // Completed inside, with a part closed the week before: counts whole, by the day it completed.
    const finished = closed({
      family: 'GOLD', symbol: 'GDU6', profit: d(30), closedAt: instant('2026-11-22T20:00:00+03:00'),
      exits: [
        { lots: 2, price: d(105), profit: d(10), closedAt: instant('2026-11-10T12:00:00+03:00') },
        { lots: 2, price: d(110), profit: d(20), closedAt: instant('2026-11-22T20:00:00+03:00') },
      ],
    })
    const all = [inside, before, after, partly, finished, trade({ family: 'BR' })]
    const summary = JournalSummary.of(all, null, week)
    expect([summary.closedCount, summary.partialCount]).toEqual([3, 1])
    expectDec(summary.totalProfit, 125)
    expect(summary.popular).toMatchObject({ family: 'GOLD', count: 2 })
    expect(JournalSummary.of(all, null).closedCount).toBe(5)
  })

  it('has nothing to say without completed trades', () => {
    const summary = JournalSummary.of([trade()], d(1000))
    expect([summary.closedCount, summary.winRatePercent, summary.profitPercent, summary.best, summary.plan]).toEqual([0, null, null, null, null])
    expect(summary.popular?.count).toBe(1)
  })
})

