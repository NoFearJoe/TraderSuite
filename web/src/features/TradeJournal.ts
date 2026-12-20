import { Temporal } from 'temporal-polyfill'
import type { ContractSpec } from '../core/ContractSpec'
import { CommissionModel } from '../core/CommissionModel'
import { type Decimal, ZERO, d, over } from '../core/decimal'
import { TakeProfits, type TakeProfitPlan } from '../core/TakeProfits'
import type { TradeDirection } from '../core/TradeDirection'
import { TradePerformance } from '../core/TradePerformance'
import { ExchangeID } from '../exchange/ExchangeTypes'
import {
  type TakeProfitLevel, TradeEntity, type TradeExit, TradeStatus, type WatchlistEntity, nowInstant,
} from '../persistence/Entities'
import type { TradeJournalStore } from '../persistence/Stores'
import { InstantRange } from './JournalPeriod'

/*
 * The web's trade journal and trade planning (product owner, 2026-11-21). A trade is saved from a
 * calculator (or added on the planning screen) as PLANNED, moves to OPEN ("in progress") and ends
 * CLOSED, with an optional exit price that books its result. The planning screen lays the trades that
 * aren't closed out per contract and sums them; a hidden trade is shown but left out of the sums.
 * Everything here is pure or a thin store orchestration, so it is unit-tested.
 */

const directionRaw = (direction: TradeDirection) => (direction === 'LONG' ? 'long' : 'short')

export const TradeDirections = {
  of(trade: TradeEntity): TradeDirection {
    return trade.directionRaw === 'short' ? 'SHORT' : 'LONG'
  },
}

/** What a calculator would save for its current inputs: one trade's plan. */
export interface TradePlan {
  readonly exchange: ExchangeID
  readonly family: string
  readonly symbol: string
  readonly direction: TradeDirection
  readonly entry: Decimal
  readonly stop: Decimal
  readonly lots: number
  /** Risk fraction (0.01 = 1 %). */
  readonly riskPercent: Decimal
  /** Money lost at the stop for [lots], commission included. */
  readonly plannedRisk: Decimal
  readonly spec: ContractSpec
  readonly takeProfits: readonly TakeProfitLevel[]
  /** The deposit it is sized from and journaled under; null for none. */
  readonly depositID?: string | null
}

const sameLevels = (a: readonly TakeProfitLevel[], b: readonly TakeProfitLevel[]) =>
  a.length === b.length && a.every((it, i) => it.price.eq(b[i].price) && it.lots === b[i].lots)

export const TradePlan = {
  /** The plan's identity in the journal: contract, direction, entry and stop. */
  key(plan: TradePlan) {
    return {
      exchangeIDRaw: ExchangeID.info(plan.exchange).rawValue,
      symbol: plan.symbol,
      directionRaw: directionRaw(plan.direction),
      entryPrice: plan.entry,
      stopPrice: plan.stop,
    }
  },

  /** The saved [trade] no longer matches what the calculator shows (other lots, risk or levels). */
  differs(trade: TradeEntity, plan: TradePlan): boolean {
    return trade.lots !== plan.lots ||
      !trade.plannedRisk.eq(plan.plannedRisk) ||
      !trade.riskPercent.eq(plan.riskPercent) ||
      !sameLevels(trade.takeProfits, plan.takeProfits)
  },

  /** The trade [plan] would save, unsaved: for figures before saving. */
  asTrade(plan: TradePlan): TradeEntity {
    const key = TradePlan.key(plan)
    return TradeEntity({ ...key, ...TradePlan.fields(plan), family: plan.family, planKey: TradeEntity.planKey(key) })
  },

  /** The trade fields a plan sets: on a new trade, and on [TradeJournal.update]. */
  fields(plan: TradePlan) {
    return {
      lots: plan.lots,
      riskPercent: plan.riskPercent,
      plannedRisk: plan.plannedRisk,
      minStep: plan.spec.minStep,
      stepPrice: plan.spec.stepPrice,
      commissionRoundTripPerLot: CommissionModel.roundTripPerLot(CommissionModel.fromSpec(plan.spec, ZERO)),
      initialMargin: plan.spec.initialMargin,
      takeProfits: plan.takeProfits,
    }
  },
}

export const TradeJournal = {
  /** Save [plan] as a new trade, planned unless told otherwise. */
  save(store: TradeJournalStore, plan: TradePlan, status: TradeStatus = TradeStatus.PLANNED, now?: Temporal.Instant): Promise<TradeEntity> {
    return store.add({
      ...TradePlan.key(plan),
      ...TradePlan.fields(plan),
      family: plan.family,
      depositID: plan.depositID ?? null,
      currencyCode: ExchangeID.info(plan.exchange).currencyCode,
      statusRaw: status,
      now,
    })
  },

  /** Rewrite [trade] with [plan]: same contract, direction and prices, new lots/risk/levels. */
  async update(store: TradeJournalStore, trade: TradeEntity, plan: TradePlan): Promise<TradeEntity> {
    const next: TradeEntity = {
      ...trade,
      ...TradePlan.key(plan),
      ...TradePlan.fields(plan),
      family: plan.family,
      planKey: TradeEntity.planKey(TradePlan.key(plan)),
    }
    await store.update(next)
    return next
  },

  /**
   * Move [trade] to [status]. Closing closes every lot still held (see [exit]), booking the result at
   * [exitPrice] when there is one. A move [TradeStatus.next] doesn't allow is ignored.
   */
  async changeStatus(
    store: TradeJournalStore,
    trade: TradeEntity,
    status: TradeStatus,
    exitPrice: Decimal | null = null,
    now: Temporal.Instant = nowInstant(),
  ): Promise<TradeEntity> {
    if (!TradeStatus.next(TradeEntity.status(trade)).includes(status)) return trade
    if (status === TradeStatus.OPEN) return store.markOpen(trade, now)
    return TradeJournal.exit(store, trade, TradeEntity.remainingLots(trade), exitPrice, now)
  },

  /**
   * Close [lots] of [trade] at [exitPrice] (web, product owner 2026-11-22: a trade may be completed in
   * several steps). The part's result is booked when there is a price (commission included). Only an
   * open trade closes in parts; a planned one closes whole. Once the exits cover the position the trade
   * is CLOSED: [TradeEntity.exitPrice] becomes their lots-weighted average and [TradeEntity.profit]
   * their sum, both null when a part has no result. Lots outside 1…remaining are ignored.
   */
  async exit(
    store: TradeJournalStore,
    trade: TradeEntity,
    lots: number,
    exitPrice: Decimal | null,
    now: Temporal.Instant = nowInstant(),
  ): Promise<TradeEntity> {
    const status = TradeEntity.status(trade)
    const remaining = TradeEntity.remainingLots(trade)
    if (status === TradeStatus.CLOSED) return trade
    if (remaining <= 0 || trade.lots <= 0) return store.closeWithoutResult(trade, now)
    if (!Number.isInteger(lots) || lots <= 0 || lots > remaining) return trade
    if (status === TradeStatus.PLANNED && lots < remaining) return trade
    const part: TradeExit = {
      lots,
      price: exitPrice,
      profit: exitPrice == null ? null : TradePerformance.profit({
        direction: TradeDirections.of(trade),
        entry: trade.entryPrice,
        exit: exitPrice,
        lots,
        minStep: trade.minStep,
        stepPrice: trade.stepPrice,
        commissionRoundTripPerLot: trade.commissionRoundTripPerLot,
      }),
      closedAt: now,
    }
    const exits = [...trade.exits, part]
    if (lots < remaining) {
      const next: TradeEntity = { ...trade, exits }
      await store.update(next)
      return next
    }
    const booked = exits.every((it) => it.price != null && it.profit != null)
    const closedLots = exits.reduce((sum, it) => sum + it.lots, 0)
    const closed: TradeEntity = {
      ...trade,
      exits,
      statusRaw: TradeStatus.CLOSED,
      closedAt: now,
      exitPrice: booked ? over(exits.reduce((sum, it) => sum.plus((it.price as Decimal).times(it.lots)), ZERO), d(closedLots)) : null,
      profit: booked ? exits.reduce((sum, it) => sum.plus(it.profit as Decimal), ZERO) : null,
    }
    await store.update(closed)
    return closed
  },

  /** What the partial exits of a trade booked so far; null without any. */
  realized(trade: TradeEntity): { lots: number; profit: Decimal | null } | null {
    if (trade.exits.length === 0) return null
    const booked = trade.exits.every((it) => it.profit != null)
    return {
      lots: TradeEntity.closedLots(trade),
      profit: booked ? trade.exits.reduce((sum, it) => sum.plus(it.profit as Decimal), ZERO) : null,
    }
  },
}

/**
 * The take-profit levels left for the lots still held: the levels as allocated on the whole position,
 * with the closed lots taken off them in order (the first level is the one reached first). Levels left
 * with no lots drop out. As typed when nothing is closed, or when they don't fit the position.
 */
export function remainingTakeProfits(trade: TradeEntity): TakeProfitLevel[] {
  const closed = TradeEntity.closedLots(trade)
  if (closed === 0) return [...trade.takeProfits]
  const allocation = TakeProfits.allocate(trade.takeProfits, trade.lots)
  if (allocation == null) return [...trade.takeProfits]
  let left = closed
  const levels: TakeProfitLevel[] = []
  trade.takeProfits.forEach((level, index) => {
    const taken = Math.min(left, allocation[index])
    left -= taken
    const lots = allocation[index] - taken
    if (lots > 0) levels.push({ price: level.price, lots })
  })
  return levels
}

/**
 * A trade's figures, from its snapshot: no network needed. They cover the lots still held: the parts
 * already closed are out of them (product owner, 2026-11-22), so the planning sums count only what is
 * still at risk.
 */
export interface TradeFigures {
  /** Lots still held: the position less its partial exits. */
  readonly lots: number
  /** Notional: entry in points × the point's money value × lots. */
  readonly positionValue: Decimal
  /** Money lost at the stop, commission included; with the stop at breakeven, the commission alone. */
  readonly risk: Decimal
  /** The stop was moved to the entry price (`TradeEntity.atBreakeven`). */
  readonly atBreakeven: boolean
  /** Initial margin (ГО) for the lots; zero for a trade saved without it. */
  readonly margin: Decimal
  /** The take-profit plan; null without levels or when they no longer fit (e.g. too many lots). */
  readonly takeProfit: TakeProfitPlan | null
  /** Profit at every level over the risk; null without a plan or a risk, or at breakeven (no risk to measure by). */
  readonly rewardToRisk: Decimal | null
}

export const TradeFigures = {
  of(trade: TradeEntity): TradeFigures {
    const held = TradeEntity.status(trade) === TradeStatus.CLOSED ? trade.lots : TradeEntity.remainingLots(trade)
    const lots = d(held)
    const valid = trade.minStep.gt(0)
    const targets = remainingTakeProfits(trade)
    // The planned risk covers the whole position, commission included: the held lots carry their share.
    // At breakeven the stop is the entry: a lot loses only its round-trip commission there.
    const atBreakeven = TradeEntity.atBreakeven(trade)
    const risk = atBreakeven
      ? trade.commissionRoundTripPerLot.times(held)
      : held === trade.lots || trade.lots <= 0 ? trade.plannedRisk : over(trade.plannedRisk.times(held), d(trade.lots))
    let takeProfit: TakeProfitPlan | null = null
    if (valid && targets.length > 0 && held > 0) {
      const outcome = TakeProfits.plan({
        direction: TradeDirections.of(trade),
        entry: trade.entryPrice,
        lots: held,
        targets,
        minStep: trade.minStep,
        stepPrice: trade.stepPrice,
        commissionRoundTripPerLot: trade.commissionRoundTripPerLot,
      })
      takeProfit = outcome.kind === 'plan' ? outcome.plan : null
    }
    return {
      lots: held,
      positionValue: valid ? over(lots.times(trade.entryPrice).times(trade.stepPrice), trade.minStep) : ZERO,
      risk,
      atBreakeven,
      margin: lots.times(trade.initialMargin),
      takeProfit,
      rewardToRisk: takeProfit == null || atBreakeven ? null : TakeProfits.rewardToRisk(takeProfit.totalProfit, risk),
    }
  },
}

/** Sums over a set of trades. */
export interface TradeTotals {
  readonly count: number
  readonly openCount: number
  readonly plannedCount: number
  readonly lots: number
  readonly positionValue: Decimal
  readonly risk: Decimal
  readonly margin: Decimal
  /** Profit if every take-profit of every trade is hit; trades without levels add nothing. */
  readonly takeProfit: Decimal
  /** How many of the trades have no (valid) take-profit plan. */
  readonly withoutTakeProfit: number
  /**
   * [takeProfit] over [risk], counting only the trades that have levels and still risk their stop (one
   * at breakeven risks next to nothing, which would swell the ratio); null without any.
   */
  readonly rewardToRisk: Decimal | null
  /** How many of the trades have their stop at breakeven. */
  readonly breakevenCount: number
}

export const TradeTotals = {
  of(trades: readonly TradeEntity[]): TradeTotals {
    let lots = 0
    let positionValue = ZERO
    let risk = ZERO
    let margin = ZERO
    let takeProfit = ZERO
    let riskWithTakeProfit = ZERO
    let rewardAtRisk = ZERO
    let rated = 0
    let withoutTakeProfit = 0
    let breakevenCount = 0
    for (const trade of trades) {
      const figures = TradeFigures.of(trade)
      lots += figures.lots
      positionValue = positionValue.plus(figures.positionValue)
      risk = risk.plus(figures.risk)
      margin = margin.plus(figures.margin)
      if (figures.atBreakeven) breakevenCount++
      if (figures.takeProfit) {
        takeProfit = takeProfit.plus(figures.takeProfit.totalProfit)
        if (!figures.atBreakeven) {
          rewardAtRisk = rewardAtRisk.plus(figures.takeProfit.totalProfit)
          riskWithTakeProfit = riskWithTakeProfit.plus(figures.risk)
          rated++
        }
      } else {
        withoutTakeProfit++
      }
    }
    const status = (s: TradeStatus) => trades.filter((it) => TradeEntity.status(it) === s).length
    return {
      count: trades.length,
      openCount: status(TradeStatus.OPEN),
      plannedCount: status(TradeStatus.PLANNED),
      lots,
      positionValue,
      risk,
      margin,
      takeProfit,
      withoutTakeProfit,
      rewardToRisk: rated === 0 ? null : TakeProfits.rewardToRisk(rewardAtRisk, riskWithTakeProfit),
      breakevenCount,
    }
  },
}

/** One contract's column on the planning screen. */
export interface PlanningColumn {
  readonly symbol: string
  readonly family: string
  readonly displayName: string
  readonly expiration: Temporal.Instant | null
  /** Tracked in the favorites (else it is here for its trades only). */
  readonly isFavorite: boolean
  /** In progress first, then planned; each by entry price, lowest first. Hidden ones included. */
  readonly trades: readonly TradeEntity[]
  /** Over the trades that count: in [PlanningScope] and not hidden. */
  readonly totals: TradeTotals
}

/** Which trades the planning sums count: only those in progress (the default) or the planned ones too. */
export type PlanningScope = 'open' | 'all'

export const PlanningScope = {
  DEFAULT: 'open' as PlanningScope,
  of(raw: string | null): PlanningScope {
    return raw === 'all' || raw === 'open' ? raw : PlanningScope.DEFAULT
  },
  /** Whether [trade] counts in the sums under [scope]; hidden trades never do. */
  counts(scope: PlanningScope, trade: TradeEntity): boolean {
    return !trade.isHidden && (scope === 'all' || TradeEntity.status(trade) === TradeStatus.OPEN)
  },
}

export interface PlanningBoard {
  readonly columns: readonly PlanningColumn[]
  /** Over every column's trades that count (see [PlanningScope.counts]). */
  readonly totals: TradeTotals
  /** Hidden trades the scope would otherwise count: what hiding leaves out of [totals]. */
  readonly hiddenCount: number
}

const statusRank = (trade: TradeEntity) => (TradeEntity.status(trade) === TradeStatus.OPEN ? 0 : 1)

export const PlanningBoard = {
  /** The planning order: in progress, then planned, then by entry price. */
  compare(a: TradeEntity, b: TradeEntity): number {
    return statusRank(a) - statusRank(b) || a.entryPrice.comparedTo(b.entryPrice) || a.openedAt.epochMilliseconds - b.openedAt.epochMilliseconds
  },

  /**
   * The board of [exchange]: a column per favorite contract (in the favorites' order, even with no
   * trades, so a trade can be added to it), then one per other contract with trades that aren't
   * closed, by symbol. Every active trade shows; the sums count those [scope] and hiding let in.
   */
  build(args: {
    exchange: ExchangeID
    trades: readonly TradeEntity[]
    watchlist: readonly WatchlistEntity[]
    scope: PlanningScope
  }): PlanningBoard {
    const raw = ExchangeID.info(args.exchange).rawValue
    const active = args.trades.filter((it) => it.exchangeIDRaw === raw && TradeEntity.isActive(it))
    const favorites = args.watchlist.filter((it) => it.exchangeIDRaw === raw)
    const counts = (trade: TradeEntity) => PlanningScope.counts(args.scope, trade)
    const bySymbol = new Map<string, TradeEntity[]>()
    for (const trade of active) bySymbol.set(trade.symbol, [...(bySymbol.get(trade.symbol) ?? []), trade])

    const column = (symbol: string, family: string, displayName: string, expiration: Temporal.Instant | null, isFavorite: boolean): PlanningColumn => {
      const trades = [...(bySymbol.get(symbol) ?? [])].sort(PlanningBoard.compare)
      return { symbol, family, displayName, expiration, isFavorite, trades, totals: TradeTotals.of(trades.filter(counts)) }
    }
    const columns = favorites.map((it) => column(it.activeSymbol, it.family, it.displayName, it.activeExpiration, true))
    const tracked = new Set(favorites.map((it) => it.activeSymbol))
    const others = [...bySymbol.keys()].filter((it) => !tracked.has(it)).sort()
    for (const symbol of others) {
      const first = bySymbol.get(symbol)![0]
      columns.push(column(symbol, first.family, symbol, null, false))
    }
    return {
      columns,
      totals: TradeTotals.of(active.filter(counts)),
      hiddenCount: active.filter((it) => it.isHidden && PlanningScope.counts(args.scope, { ...it, isHidden: false })).length,
    }
  },
}

/** Results of the closed trades: the apps' `JournalStats`. Trades closed without a result don't count. */
export interface JournalStats {
  readonly closedCount: number
  readonly winCount: number
  readonly totalProfit: Decimal
  readonly averageR: Decimal | null
  /** Whole percent, 0–100. */
  readonly winRatePercent: Decimal
}

export interface JournalBoard {
  readonly open: readonly TradeEntity[]
  readonly planned: readonly TradeEntity[]
  /** Newest close first. */
  readonly closed: readonly TradeEntity[]
  readonly stats: JournalStats | null
}

export const JournalBoard = {
  build(trades: readonly TradeEntity[]): JournalBoard {
    const of = (status: TradeStatus) => trades.filter((it) => TradeEntity.status(it) === status)
    const closed = of(TradeStatus.CLOSED).sort((a, b) =>
      (b.closedAt?.epochMilliseconds ?? 0) - (a.closedAt?.epochMilliseconds ?? 0))
    return {
      open: of(TradeStatus.OPEN).sort(PlanningBoard.compare),
      planned: of(TradeStatus.PLANNED).sort(PlanningBoard.compare),
      closed,
      stats: JournalBoard.stats(closed),
    }
  },

  stats(closed: readonly TradeEntity[]): JournalStats | null {
    const booked = closed.filter((it) => it.profit != null)
    if (booked.length === 0) return null
    const profits = booked.map((it) => it.profit as Decimal)
    const rs = booked
      .map((it) => TradePerformance.rMultiple(it.profit as Decimal, it.plannedRisk))
      .filter((it): it is Decimal => it != null)
    const winCount = profits.filter((it) => it.gt(0)).length
    return {
      closedCount: booked.length,
      winCount,
      totalProfit: profits.reduce((sum, it) => sum.plus(it), ZERO),
      averageR: rs.length === 0 ? null : over(rs.reduce((sum, it) => sum.plus(it), ZERO), d(rs.length)),
      winRatePercent: over(d(winCount * 100), d(booked.length)),
    }
  },

  /** The trade's R-multiple; null while it has no result. */
  rMultiple(trade: TradeEntity): Decimal | null {
    return trade.profit == null ? null : TradePerformance.rMultiple(trade.profit, trade.plannedRisk)
  },
}


/** How a trade ends in the planning's P&L simulation. */
export type PnLOutcome = 'takeProfit' | 'stopLoss'

/** One trade's step on the simulated deposit. */
export interface PnLStep {
  readonly trade: TradeEntity
  readonly outcome: PnLOutcome
  /** The money it adds (profit at every take-profit; 0 without levels) or takes (the loss at the stop). */
  readonly change: Decimal
  /** The deposit after it. */
  readonly deposit: Decimal
  readonly hasTakeProfit: boolean
}

export interface PnLPath {
  readonly start: Decimal
  readonly steps: readonly PnLStep[]
  readonly end: Decimal
  /** [end] − [start], and as a share of [start] in percent (null without a deposit). */
  readonly change: Decimal
  readonly changePercent: Decimal | null
  /** The lowest and highest deposit along the way, [start] included. */
  readonly low: Decimal
  readonly high: Decimal
  readonly takeProfitCount: number
  readonly stopLossCount: number
  /** Trades reaching "take profit" with no levels: they leave the deposit as it is. */
  readonly withoutTakeProfit: number
}

/**
 * The planning's "what if": the deposit trade by trade, each one ending at its take-profits (the
 * default) or at its stop, as the user picks (product owner, 2026-11-21). Commission is in both, as in
 * the trade's figures.
 */
export const PnLSimulation = {
  /** The trades the simulation runs: those the sums count, in the board's order (column by column). */
  trades(board: PlanningBoard, scope: PlanningScope): TradeEntity[] {
    return board.columns.flatMap((it) => it.trades).filter((it) => PlanningScope.counts(scope, it))
  },

  run(start: Decimal, trades: readonly TradeEntity[], stopped: ReadonlySet<string>): PnLPath {
    let deposit = start
    let low = start
    let high = start
    const steps = trades.map((trade): PnLStep => {
      const figures = TradeFigures.of(trade)
      const outcome: PnLOutcome = stopped.has(trade.id) ? 'stopLoss' : 'takeProfit'
      const change = outcome === 'stopLoss' ? figures.risk.negated() : (figures.takeProfit?.totalProfit ?? ZERO)
      deposit = deposit.plus(change)
      if (deposit.lt(low)) low = deposit
      if (deposit.gt(high)) high = deposit
      return { trade, outcome, change, deposit, hasTakeProfit: figures.takeProfit != null }
    })
    const change = deposit.minus(start)
    return {
      start,
      steps,
      end: deposit,
      change,
      changePercent: start.gt(0) ? over(change.times(100), start) : null,
      low,
      high,
      takeProfitCount: steps.filter((it) => it.outcome === 'takeProfit').length,
      stopLossCount: steps.filter((it) => it.outcome === 'stopLoss').length,
      withoutTakeProfit: steps.filter((it) => it.outcome === 'takeProfit' && !it.hasTakeProfit).length,
    }
  },
}

/** One contract family's results in the journal summary. */
export interface JournalFamily {
  readonly family: string
  /** Trades of the family, whatever their status. */
  readonly count: number
  /** Sum of the closed trades' results; zero without any. */
  readonly profit: Decimal
}

/**
 * What a trade has booked so far: a completed trade's result, or the priced parts of a trade still in
 * progress (product owner, 2026-11-23: a part closed is money made, so the journal counts it). [risk]
 * is the planned risk of those lots (the trade's risk pro rata), the unit of their R.
 */
export interface TradeResult {
  readonly trade: TradeEntity
  readonly profit: Decimal
  readonly lots: number
  readonly risk: Decimal
  /** Still in progress: only parts of it are closed. */
  readonly partial: boolean
  /** When it (or its last booked part) closed. */
  readonly closedAt: Temporal.Instant | null
}

export const TradeResult = {
  /**
   * With [range] (the summary's period), only what was booked inside it: a completed trade counts whole
   * if it completed inside, a trade in progress counts the parts closed inside.
   */
  of(trade: TradeEntity, range: InstantRange | null = null): TradeResult | null {
    const share = (lots: number) => (trade.lots > 0 ? over(trade.plannedRisk.times(lots), d(trade.lots)) : trade.plannedRisk)
    const inside = (at: Temporal.Instant | null) => range == null || (at != null && InstantRange.contains(range, at))
    const completed = TradeEntity.status(trade) === TradeStatus.CLOSED
    if (completed && !inside(trade.closedAt)) return null
    if (completed && trade.profit != null) {
      return { trade, profit: trade.profit, lots: trade.lots, risk: trade.plannedRisk, partial: false, closedAt: trade.closedAt }
    }
    const booked = trade.exits.filter((it) => it.profit != null && (completed || inside(it.closedAt)))
    if (booked.length === 0) return null
    const lots = booked.reduce((sum, it) => sum + it.lots, 0)
    return {
      trade,
      profit: booked.reduce((sum, it) => sum.plus(it.profit as Decimal), ZERO),
      lots,
      risk: share(lots),
      partial: TradeEntity.status(trade) !== TradeStatus.CLOSED,
      closedAt: booked[booked.length - 1].closedAt,
    }
  },
}

/**
 * The journal's summary (product owner, 2026-11-23): how the deposit's trades went. Results count what
 * the trades have booked (`TradeResult`): completed trades with an exit price and the priced parts of
 * those still in progress. The plan-versus-result figures compare the take-profits planned with what the
 * same trades made, in units of their planned risk (R).
 */
export interface JournalSummary {
  /** Every trade of the deposit, and by status. */
  readonly total: number
  readonly openCount: number
  readonly plannedCount: number
  /** Trades with a result (see [TradeResult]): the trades the figures below are about. */
  readonly closedCount: number
  /** Of them, still in progress with parts closed. */
  readonly partialCount: number
  readonly winCount: number
  readonly lossCount: number
  readonly totalProfit: Decimal
  /** [totalProfit] as a share of [deposit], in percent; null without a deposit. */
  readonly profitPercent: Decimal | null
  /** Whole percent of the closed trades that made money. */
  readonly winRatePercent: Decimal | null
  readonly averageWin: Decimal | null
  /** Negative. */
  readonly averageLoss: Decimal | null
  /** Average win over average loss (1 : x); null without both. */
  readonly actualRewardToRisk: Decimal | null
  /** Average of the take-profits' reward/risk planned, over the closed trades that had levels. */
  readonly plannedRewardToRisk: Decimal | null
  /** Average result in R over all closed trades. */
  readonly averageR: Decimal | null
  /**
   * The trades with both a take-profit plan and a result: their average planned R and average actual R,
   * and the share of the plan made (actual over planned, in percent). Null without such trades.
   */
  readonly plan: { readonly count: number; readonly plannedR: Decimal; readonly actualR: Decimal; readonly percent: Decimal } | null
  /** Most traded family (all statuses; in a period, of the trades with a result there); the best and worst by closed result (worst only if it lost). */
  readonly popular: JournalFamily | null
  readonly mostProfitable: JournalFamily | null
  readonly leastProfitable: JournalFamily | null
  readonly best: TradeResult | null
  readonly worst: TradeResult | null
}

const average = (values: readonly Decimal[]): Decimal | null =>
  values.length === 0 ? null : over(values.reduce((sum, it) => sum.plus(it), ZERO), d(values.length))

export const JournalSummary = {
  /**
   * With [range] (a week or a month), the figures are about what was booked inside it (see
   * [TradeResult.of]), and the most traded family is among those trades.
   */
  of(trades: readonly TradeEntity[], deposit: Decimal | null, range: InstantRange | null = null): JournalSummary {
    const status = (s: TradeStatus) => trades.filter((it) => TradeEntity.status(it) === s)
    const results = trades.map((it) => TradeResult.of(it, range)).filter((it): it is TradeResult => it != null)
    const traded = range == null ? trades : results.map((it) => it.trade)
    const wins = results.filter((it) => it.profit.gt(0))
    const losses = results.filter((it) => it.profit.lt(0))
    const totalProfit = results.reduce((sum, it) => sum.plus(it.profit), ZERO)
    const averageWin = average(wins.map((it) => it.profit))
    const averageLoss = average(losses.map((it) => it.profit))
    const rOf = (it: TradeResult) => TradePerformance.rMultiple(it.profit, it.risk)

    // The take-profits' reward/risk is the same per lot, so a closed part compares with it as well.
    const planned: Decimal[] = []
    const pairs: { planned: Decimal; actual: Decimal }[] = []
    for (const result of results) {
      const reward = TradeFigures.of({ ...result.trade, exits: [], stopAtBreakeven: false }).rewardToRisk
      if (reward == null) continue
      planned.push(reward)
      const actual = rOf(result)
      if (actual != null) pairs.push({ planned: reward, actual })
    }
    const plannedR = average(pairs.map((it) => it.planned))
    const actualR = average(pairs.map((it) => it.actual))

    const families = new Map<string, { count: number; profit: Decimal }>()
    for (const trade of traded) families.set(trade.family, { count: (families.get(trade.family)?.count ?? 0) + 1, profit: ZERO })
    for (const result of results) {
      const entry = families.get(result.trade.family)!
      entry.profit = entry.profit.plus(result.profit)
    }
    const list: JournalFamily[] = [...families].map(([family, it]) => ({ family, ...it }))
    const resultFamilies = new Set(results.map((it) => it.trade.family))
    const byProfit = list.filter((it) => resultFamilies.has(it.family)).sort((a, b) => b.profit.comparedTo(a.profit))
    const byResult = [...results].sort((a, b) => b.profit.comparedTo(a.profit))

    return {
      total: trades.length,
      openCount: status(TradeStatus.OPEN).length,
      plannedCount: status(TradeStatus.PLANNED).length,
      closedCount: results.length,
      partialCount: results.filter((it) => it.partial).length,
      winCount: wins.length,
      lossCount: losses.length,
      totalProfit,
      profitPercent: deposit != null && deposit.gt(0) && results.length > 0 ? over(totalProfit.times(100), deposit) : null,
      winRatePercent: results.length === 0 ? null : over(d(wins.length * 100), d(results.length)),
      averageWin,
      averageLoss,
      actualRewardToRisk: averageWin != null && averageLoss != null ? over(averageWin, averageLoss.abs()) : null,
      plannedRewardToRisk: average(planned),
      averageR: average(results.map(rOf).filter((it): it is Decimal => it != null)),
      plan: plannedR != null && actualR != null && plannedR.gt(0)
        ? { count: pairs.length, plannedR, actualR, percent: over(actualR.times(100), plannedR) }
        : null,
      popular: [...list].sort((a, b) => b.count - a.count || a.family.localeCompare(b.family))[0] ?? null,
      mostProfitable: byProfit.length > 0 && byProfit[0].profit.gt(0) ? byProfit[0] : null,
      leastProfitable: byProfit.length > 0 && byProfit[byProfit.length - 1].profit.lt(0) ? byProfit[byProfit.length - 1] : null,
      best: byResult.length > 0 && byResult[0].profit.gt(0) ? byResult[0] : null,
      worst: byResult.length > 0 && byResult[byResult.length - 1].profit.lt(0) ? byResult[byResult.length - 1] : null,
    }
  },
}
