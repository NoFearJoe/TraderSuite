import Foundation
import Core
import ExchangeKit
import Persistence

/*
 * Trade journal and trade planning (web 2026-11-21, iOS 2026-12-20; see web/CLAUDE.md "Trade journal
 * and trade planning"). A trade is saved from a calculator (or added on the planning screen) as
 * PLANNED, moves to OPEN ("В работе") and ends CLOSED, with an optional exit price that books its
 * result; an open trade may close in parts. Everything here is pure or a thin store orchestration.
 */

/// What a calculator would save for its current inputs: one trade's plan.
public struct TradePlan: Equatable, Sendable {
    public var exchange: ExchangeID
    public var family: String
    public var symbol: String
    public var direction: TradeDirection
    public var entry: Decimal
    public var stop: Decimal
    public var lots: Int
    /// Risk fraction (0.01 = 1 %).
    public var riskPercent: Decimal
    /// Money lost at the stop for `lots`, commission included.
    public var plannedRisk: Decimal
    public var spec: ContractSpec
    public var takeProfits: [TakeProfitLevel]
    /// The deposit it is sized from and journaled under.
    public var depositID: UUID?

    public init(
        exchange: ExchangeID, family: String, symbol: String, direction: TradeDirection,
        entry: Decimal, stop: Decimal, lots: Int, riskPercent: Decimal, plannedRisk: Decimal,
        spec: ContractSpec, takeProfits: [TakeProfitLevel] = [], depositID: UUID? = nil
    ) {
        self.exchange = exchange
        self.family = family
        self.symbol = symbol
        self.direction = direction
        self.entry = entry
        self.stop = stop
        self.lots = lots
        self.riskPercent = riskPercent
        self.plannedRisk = plannedRisk
        self.spec = spec
        self.takeProfits = takeProfits
        self.depositID = depositID
    }

    var commissionRoundTripPerLot: Decimal { CommissionModel(spec: spec, brokerFeePerSide: 0).roundTripPerLot }

    var planKey: String {
        TradeEntity.planKey(symbol: symbol, directionRaw: direction.journalRawValue, entryPrice: entry, stopPrice: stop)
    }

    /// The saved `trade` no longer matches what the calculator shows (other lots, risk or levels).
    /// Stored decimals come back with double precision, so money compares within a tolerance.
    public func differs(from trade: TradeEntity) -> Bool {
        trade.lots != lots
            || !Self.close(trade.plannedRisk, plannedRisk)
            || !Self.close(trade.riskPercent, riskPercent)
            || trade.takeProfits != takeProfits
    }

    static func close(_ a: Decimal, _ b: Decimal) -> Bool {
        let scale = max(abs(a), abs(b), 1)
        return abs(a - b) <= scale * Decimal(string: "0.000000001")!
    }

    /// The figures of the trade this plan would save, before saving.
    public var facts: TradeFacts {
        TradeFacts(
            status: .planned, direction: direction, entry: entry, lots: lots, plannedRisk: plannedRisk,
            minStep: spec.minStep, stepPrice: spec.stepPrice, commissionRoundTripPerLot: commissionRoundTripPerLot,
            initialMargin: spec.initialMargin, takeProfits: takeProfits, exits: [], stopAtBreakeven: false
        )
    }
}

/// A trade's numbers as a value, so figures can be computed for variants (a plan not saved yet, a
/// trade with its exits ignored) without touching the stored row.
public struct TradeFacts: Equatable, Sendable {
    public var status: TradeStatus
    public var direction: TradeDirection
    public var entry: Decimal
    public var lots: Int
    public var plannedRisk: Decimal
    public var minStep: Decimal
    public var stepPrice: Decimal
    public var commissionRoundTripPerLot: Decimal
    public var initialMargin: Decimal
    public var takeProfits: [TakeProfitLevel]
    public var exits: [TradeExit]
    public var stopAtBreakeven: Bool

    public init(_ trade: TradeEntity) {
        self.init(
            status: trade.status, direction: trade.tradeDirection, entry: trade.entryPrice, lots: trade.lots,
            plannedRisk: trade.plannedRisk, minStep: trade.minStep, stepPrice: trade.stepPrice,
            commissionRoundTripPerLot: trade.commissionRoundTripPerLot, initialMargin: trade.initialMargin,
            takeProfits: trade.takeProfits, exits: trade.exits, stopAtBreakeven: trade.stopAtBreakeven
        )
    }

    public init(
        status: TradeStatus, direction: TradeDirection, entry: Decimal, lots: Int, plannedRisk: Decimal,
        minStep: Decimal, stepPrice: Decimal, commissionRoundTripPerLot: Decimal, initialMargin: Decimal,
        takeProfits: [TakeProfitLevel], exits: [TradeExit], stopAtBreakeven: Bool
    ) {
        self.status = status
        self.direction = direction
        self.entry = entry
        self.lots = lots
        self.plannedRisk = plannedRisk
        self.minStep = minStep
        self.stepPrice = stepPrice
        self.commissionRoundTripPerLot = commissionRoundTripPerLot
        self.initialMargin = initialMargin
        self.takeProfits = takeProfits
        self.exits = exits
        self.stopAtBreakeven = stopAtBreakeven
    }

    public var closedLots: Int { exits.reduce(0) { $0 + $1.lots } }
    public var remainingLots: Int { status == .closed ? 0 : max(0, lots - closedLots) }
    public var atBreakeven: Bool { stopAtBreakeven && status == .open }

    /// The take-profit levels left for the lots still held: the levels as allocated on the whole
    /// position, with the closed lots taken off them in order (the first level is reached first).
    /// Levels left with no lots drop out. As typed when nothing is closed, or when they don't fit.
    public var remainingTakeProfits: [TakeProfitLevel] {
        let closed = closedLots
        guard closed > 0, let allocation = TakeProfits.allocate(takeProfits, totalLots: lots) else { return takeProfits }
        var left = closed
        var levels: [TakeProfitLevel] = []
        for (index, level) in takeProfits.enumerated() {
            let taken = min(left, allocation[index])
            left -= taken
            let rest = allocation[index] - taken
            if rest > 0 { levels.append(TakeProfitLevel(price: level.price, lots: rest)) }
        }
        return levels
    }
}

public enum TradeJournal {

    /// Save `plan` as a new trade, planned unless told otherwise.
    @MainActor @discardableResult
    public static func save(_ store: TradeJournalStore, plan: TradePlan, status: TradeStatus = .planned, now: Date = .now) throws -> TradeEntity {
        try store.add(
            exchangeIDRaw: plan.exchange.rawValue, family: plan.family, symbol: plan.symbol,
            depositID: plan.depositID, currencyCode: plan.exchange.currencyCode,
            directionRaw: plan.direction.journalRawValue, entryPrice: plan.entry, stopPrice: plan.stop,
            lots: plan.lots, riskPercent: plan.riskPercent, plannedRisk: plan.plannedRisk,
            minStep: plan.spec.minStep, stepPrice: plan.spec.stepPrice,
            commissionRoundTripPerLot: plan.commissionRoundTripPerLot, initialMargin: plan.spec.initialMargin,
            takeProfits: plan.takeProfits, status: status, now: now
        )
    }

    /// Rewrite `trade` with `plan`: new prices, lots, risk and levels; status and exits stay.
    @MainActor
    public static func update(_ store: TradeJournalStore, trade: TradeEntity, plan: TradePlan) throws {
        trade.exchangeIDRaw = plan.exchange.rawValue
        trade.family = plan.family
        trade.symbol = plan.symbol
        trade.directionRaw = plan.direction.journalRawValue
        trade.entryPrice = plan.entry
        trade.stopPrice = plan.stop
        trade.lots = plan.lots
        trade.riskPercent = plan.riskPercent
        trade.plannedRisk = plan.plannedRisk
        trade.minStep = plan.spec.minStep
        trade.stepPrice = plan.spec.stepPrice
        trade.commissionRoundTripPerLot = plan.commissionRoundTripPerLot
        trade.initialMargin = plan.spec.initialMargin
        trade.takeProfits = plan.takeProfits
        trade.planKey = plan.planKey
        if let depositID = plan.depositID { trade.depositID = depositID }
        try store.save()
    }

    /// Move `trade` to `status`. Closing closes every lot still held (see `exit`), booking the result
    /// at `exitPrice` when there is one. A move `TradeStatus.next` doesn't allow is ignored.
    @MainActor
    public static func changeStatus(
        _ store: TradeJournalStore, trade: TradeEntity, to status: TradeStatus,
        exitPrice: Decimal? = nil, now: Date = .now
    ) throws {
        guard trade.status.next.contains(status) else { return }
        if status == .open { return try store.markOpen(trade, now: now) }
        try exit(store, trade: trade, lots: trade.remainingLots, exitPrice: exitPrice, now: now)
    }

    /// Close `lots` of `trade` at `exitPrice`. The part's result is booked when there is a price
    /// (commission included). Only an open trade closes in parts; a planned one closes whole. Once the
    /// exits cover the position the trade is CLOSED: `exitPrice` becomes their lots-weighted average
    /// and `profit` their sum, both nil when a part has no result. Lots outside 1…remaining are ignored.
    @MainActor
    public static func exit(
        _ store: TradeJournalStore, trade: TradeEntity, lots: Int, exitPrice: Decimal?, now: Date = .now
    ) throws {
        let remaining = trade.remainingLots
        guard trade.status != .closed else { return }
        if remaining <= 0 || trade.lots <= 0 { return try store.closeWithoutResult(trade, now: now) }
        guard lots > 0, lots <= remaining else { return }
        if trade.status == .planned && lots < remaining { return }
        let profit = exitPrice.flatMap {
            try? TradePerformance.profit(
                direction: trade.tradeDirection, entry: trade.entryPrice, exit: $0, lots: lots,
                minStep: trade.minStep, stepPrice: trade.stepPrice,
                commissionRoundTripPerLot: trade.commissionRoundTripPerLot
            )
        }
        let exits = trade.exits + [TradeExit(lots: lots, price: profit == nil ? nil : exitPrice, profit: profit, closedAt: now)]
        trade.exits = exits
        if lots < remaining { return try store.save() }

        let booked = exits.allSatisfy { $0.price != nil && $0.profit != nil }
        let closedLots = exits.reduce(0) { $0 + $1.lots }
        trade.status = .closed
        trade.closedAt = now
        if booked {
            trade.exitPrice = exits.reduce(Decimal(0)) { $0 + $1.price! * Decimal($1.lots) } / Decimal(closedLots)
            trade.profit = exits.reduce(Decimal(0)) { $0 + $1.profit! }
        } else {
            trade.exitPrice = nil
            trade.profit = nil
        }
        try store.save()
    }

    /// What the partial exits of a trade booked so far; nil without any.
    public static func realized(_ trade: TradeEntity) -> (lots: Int, profit: Decimal?)? {
        let exits = trade.exits
        guard !exits.isEmpty else { return nil }
        let booked = exits.allSatisfy { $0.profit != nil }
        return (exits.reduce(0) { $0 + $1.lots }, booked ? exits.reduce(Decimal(0)) { $0 + $1.profit! } : nil)
    }
}

/// A trade's figures, from its snapshot: no network needed. They cover the lots still held: the
/// parts already closed are out of them, so the planning sums count only what is still at risk.
public struct TradeFigures: Equatable, Sendable {
    /// Lots still held: the position less its partial exits.
    public let lots: Int
    /// Notional: entry in points × the point's money value × lots.
    public let positionValue: Decimal
    /// Money lost at the stop, commission included; with the stop at breakeven, the commission alone.
    public let risk: Decimal
    public let atBreakeven: Bool
    /// Initial margin (ГО) for the lots; zero for a trade saved without it.
    public let margin: Decimal
    /// The take-profit plan; nil without levels or when they no longer fit.
    public let takeProfit: TakeProfitPlan?
    /// Profit at every level over the risk; nil without a plan or a risk, or at breakeven.
    public let rewardToRisk: Decimal?

    public static func of(_ trade: TradeEntity) -> TradeFigures { of(TradeFacts(trade)) }

    public static func of(_ facts: TradeFacts) -> TradeFigures {
        let held = facts.status == .closed ? facts.lots : facts.remainingLots
        let valid = facts.minStep > 0
        let targets = facts.remainingTakeProfits
        let atBreakeven = facts.atBreakeven
        let risk: Decimal
        if atBreakeven {
            risk = facts.commissionRoundTripPerLot * Decimal(held)
        } else if held == facts.lots || facts.lots <= 0 {
            risk = facts.plannedRisk
        } else {
            risk = facts.plannedRisk * Decimal(held) / Decimal(facts.lots)
        }
        var takeProfit: TakeProfitPlan?
        if valid, !targets.isEmpty, held > 0,
           case .plan(let plan) = TakeProfits.plan(
               direction: facts.direction, entry: facts.entry, lots: held, targets: targets,
               minStep: facts.minStep, stepPrice: facts.stepPrice,
               commissionRoundTripPerLot: facts.commissionRoundTripPerLot) {
            takeProfit = plan
        }
        return TradeFigures(
            lots: held,
            positionValue: valid ? Decimal(held) * facts.entry * facts.stepPrice / facts.minStep : 0,
            risk: risk,
            atBreakeven: atBreakeven,
            margin: Decimal(held) * facts.initialMargin,
            takeProfit: takeProfit,
            rewardToRisk: takeProfit == nil || atBreakeven ? nil : TakeProfits.rewardToRisk(profit: takeProfit!.totalProfit, risk: risk)
        )
    }
}

/// Sums over a set of trades.
public struct TradeTotals: Equatable, Sendable {
    public let count: Int
    public let openCount: Int
    public let plannedCount: Int
    public let lots: Int
    public let positionValue: Decimal
    public let risk: Decimal
    public let margin: Decimal
    /// Profit if every take-profit of every trade is hit; trades without levels add nothing.
    public let takeProfit: Decimal
    /// How many of the trades have no (valid) take-profit plan.
    public let withoutTakeProfit: Int
    /// `takeProfit` over `risk`, counting only trades that have levels and still risk their stop.
    public let rewardToRisk: Decimal?
    public let breakevenCount: Int

    public static func of(_ trades: [TradeEntity]) -> TradeTotals {
        var lots = 0
        var positionValue: Decimal = 0, risk: Decimal = 0, margin: Decimal = 0, takeProfit: Decimal = 0
        var riskWithTakeProfit: Decimal = 0, rewardAtRisk: Decimal = 0
        var rated = 0, withoutTakeProfit = 0, breakevenCount = 0
        for trade in trades {
            let figures = TradeFigures.of(trade)
            lots += figures.lots
            positionValue += figures.positionValue
            risk += figures.risk
            margin += figures.margin
            if figures.atBreakeven { breakevenCount += 1 }
            if let plan = figures.takeProfit {
                takeProfit += plan.totalProfit
                if !figures.atBreakeven {
                    rewardAtRisk += plan.totalProfit
                    riskWithTakeProfit += figures.risk
                    rated += 1
                }
            } else {
                withoutTakeProfit += 1
            }
        }
        return TradeTotals(
            count: trades.count,
            openCount: trades.filter { $0.status == .open }.count,
            plannedCount: trades.filter { $0.status == .planned }.count,
            lots: lots, positionValue: positionValue, risk: risk, margin: margin, takeProfit: takeProfit,
            withoutTakeProfit: withoutTakeProfit,
            rewardToRisk: rated == 0 ? nil : TakeProfits.rewardToRisk(profit: rewardAtRisk, risk: riskWithTakeProfit),
            breakevenCount: breakevenCount
        )
    }
}

/// Which trades the planning sums count: only those in progress (the default) or the planned too.
public enum PlanningScope: String, CaseIterable, Sendable {
    case open
    case all

    public static let `default`: PlanningScope = .open

    public static func of(_ raw: String?) -> PlanningScope { raw.flatMap(PlanningScope.init(rawValue:)) ?? .default }

    /// Whether `trade` counts in the sums; hidden trades never do.
    public func counts(_ trade: TradeEntity) -> Bool { counts(status: trade.status, isHidden: trade.isHidden) }

    func counts(status: TradeStatus, isHidden: Bool) -> Bool {
        !isHidden && (self == .all || status == .open)
    }
}

/// One contract's column on the planning screen.
public struct PlanningColumn: Identifiable {
    public let symbol: String
    public let family: String
    public let displayName: String
    public let expiration: Date?
    /// Tracked in the favorites (else it is here for its trades only).
    public let isFavorite: Bool
    /// In progress first, then planned; each by entry price, lowest first. Hidden ones included.
    public let trades: [TradeEntity]
    /// Over the trades that count: in scope and not hidden.
    public let totals: TradeTotals

    public var id: String { symbol }
}

public struct PlanningBoard {
    public let columns: [PlanningColumn]
    /// Over every column's trades that count.
    public let totals: TradeTotals
    /// Hidden trades the scope would otherwise count.
    public let hiddenCount: Int

    /// The planning order: in progress, then planned, then by entry price.
    static func ordered(_ a: TradeEntity, _ b: TradeEntity) -> Bool {
        let rank = { (t: TradeEntity) in t.status == .open ? 0 : 1 }
        if rank(a) != rank(b) { return rank(a) < rank(b) }
        if a.entryPrice != b.entryPrice { return a.entryPrice < b.entryPrice }
        return a.openedAt < b.openedAt
    }

    /// The board of `exchange`: a column per favorite contract (in the favorites' order, even with no
    /// trades, so a trade can be added to it), then one per other contract with active trades, by
    /// symbol. Every active trade shows; the sums count those the scope and hiding let in.
    public static func build(
        exchange: ExchangeID, trades: [TradeEntity], watchlist: [WatchlistEntity], scope: PlanningScope
    ) -> PlanningBoard {
        let raw = exchange.rawValue
        let active = trades.filter { $0.exchangeIDRaw == raw && $0.isActive }
        let favorites = watchlist.filter { $0.exchangeIDRaw == raw }
        var bySymbol: [String: [TradeEntity]] = [:]
        for trade in active { bySymbol[trade.symbol, default: []].append(trade) }

        func column(_ symbol: String, _ family: String, _ name: String, _ expiration: Date?, _ favorite: Bool) -> PlanningColumn {
            let list = (bySymbol[symbol] ?? []).sorted(by: ordered)
            return PlanningColumn(symbol: symbol, family: family, displayName: name, expiration: expiration,
                                  isFavorite: favorite, trades: list, totals: .of(list.filter(scope.counts)))
        }
        var columns = favorites.map { column($0.activeSymbol, $0.family, $0.displayName, $0.activeExpiration, true) }
        let tracked = Set(favorites.map(\.activeSymbol))
        for symbol in bySymbol.keys.filter({ !tracked.contains($0) }).sorted() {
            let first = bySymbol[symbol]![0]
            columns.append(column(symbol, first.family, symbol, nil, false))
        }
        return PlanningBoard(
            columns: columns,
            totals: .of(active.filter(scope.counts)),
            hiddenCount: active.filter { $0.isHidden && scope.counts(status: $0.status, isHidden: false) }.count
        )
    }
}

/// How a trade ends in the planning's P&L simulation.
public enum PnLOutcome: Sendable { case takeProfit, stopLoss }

/// One trade's step on the simulated deposit.
public struct PnLStep: Identifiable {
    public let trade: TradeEntity
    public let outcome: PnLOutcome
    /// The money it adds (profit at every take-profit; 0 without levels) or takes (loss at the stop).
    public let change: Decimal
    /// The deposit after it.
    public let deposit: Decimal
    public let hasTakeProfit: Bool
    public var id: UUID { trade.id }
}

public struct PnLPath {
    public let start: Decimal
    public let steps: [PnLStep]
    public let end: Decimal
    public let change: Decimal
    /// `change` as a share of `start` in percent; nil without a deposit.
    public let changePercent: Decimal?
    /// The lowest and highest deposit along the way, `start` included.
    public let low: Decimal
    public let high: Decimal
    public let takeProfitCount: Int
    public let stopLossCount: Int
    /// Trades reaching "take profit" with no levels: they leave the deposit as it is.
    public let withoutTakeProfit: Int
}

/// The planning's "what if": the deposit trade by trade, each ending at its take-profits (default)
/// or at its stop, as the user picks. Commission is in both, as in the trade's figures.
public enum PnLSimulation {
    /// The trades the simulation runs: those the sums count, in the board's order.
    public static func trades(_ board: PlanningBoard, scope: PlanningScope) -> [TradeEntity] {
        board.columns.flatMap(\.trades).filter(scope.counts)
    }

    public static func run(start: Decimal, trades: [TradeEntity], stopped: Set<UUID>) -> PnLPath {
        var deposit = start, low = start, high = start
        let steps = trades.map { trade -> PnLStep in
            let figures = TradeFigures.of(trade)
            let outcome: PnLOutcome = stopped.contains(trade.id) ? .stopLoss : .takeProfit
            let change = outcome == .stopLoss ? -figures.risk : (figures.takeProfit?.totalProfit ?? 0)
            deposit += change
            low = min(low, deposit)
            high = max(high, deposit)
            return PnLStep(trade: trade, outcome: outcome, change: change, deposit: deposit, hasTakeProfit: figures.takeProfit != nil)
        }
        let change = deposit - start
        return PnLPath(
            start: start, steps: steps, end: deposit, change: change,
            changePercent: start > 0 ? change * 100 / start : nil,
            low: low, high: high,
            takeProfitCount: steps.filter { $0.outcome == .takeProfit }.count,
            stopLossCount: steps.filter { $0.outcome == .stopLoss }.count,
            withoutTakeProfit: steps.filter { $0.outcome == .takeProfit && !$0.hasTakeProfit }.count
        )
    }
}

/// The span the journal's summary counts: a week, a month or all time (the default). Only results
/// booked inside it count. Weeks run Monday to Sunday, in the device's calendar and zone (the zone
/// the app shows its dates in; the web uses Moscow for the same reason).
public struct JournalPeriod: Hashable, Sendable {
    public enum Kind: String, CaseIterable, Sendable { case week, month, all }

    public let kind: Kind
    /// The first day (start of day): a Monday for a week, the 1st for a month; nil for all time.
    public let start: Date?

    public static let all = JournalPeriod(kind: .all, start: nil)

    public static func calendar(_ base: Calendar = .current) -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = base.timeZone
        calendar.locale = base.locale
        calendar.firstWeekday = 2
        return calendar
    }

    /// The week or month that holds `now`; all time for `.all`.
    public static func of(_ kind: Kind, now: Date = .now, calendar: Calendar = JournalPeriod.calendar()) -> JournalPeriod {
        switch kind {
        case .all: return .all
        case .week:
            return JournalPeriod(kind: .week, start: calendar.dateInterval(of: .weekOfYear, for: now)?.start)
        case .month:
            return JournalPeriod(kind: .month, start: calendar.dateInterval(of: .month, for: now)?.start)
        }
    }

    /// The period `by` weeks or months away; all time stays.
    public func shifted(by: Int, calendar: Calendar = JournalPeriod.calendar()) -> JournalPeriod {
        guard let start else { return self }
        let next = calendar.date(byAdding: kind == .week ? .weekOfYear : .month, value: by, to: start)
        return JournalPeriod(kind: kind, start: next)
    }

    /// [from, to): the instants the period covers; nil for all time.
    public func range(calendar: Calendar = JournalPeriod.calendar()) -> Range<Date>? {
        guard let start, let end = shifted(by: 1, calendar: calendar).start else { return nil }
        return start..<end
    }

    /// The last day of the period (its start of day); nil for all time.
    public func lastDay(calendar: Calendar = JournalPeriod.calendar()) -> Date? {
        range(calendar: calendar).flatMap { calendar.date(byAdding: .day, value: -1, to: $0.upperBound) }
    }

    /// Whether the period holds `now`: there is nothing after it to step to.
    public func isCurrent(now: Date = .now, calendar: Calendar = JournalPeriod.calendar()) -> Bool {
        guard let range = range(calendar: calendar) else { return true }
        return now < range.upperBound
    }
}

/// One contract family's results in the journal summary.
public struct JournalFamily: Equatable, Sendable {
    public let family: String
    /// Trades of the family, whatever their status.
    public let count: Int
    /// Sum of the booked results; zero without any.
    public let profit: Decimal
}

/// What a trade has booked so far: a completed trade's result, or the priced parts of a trade still
/// in progress (a part closed is money made). `risk` is the planned risk of those lots, the unit of R.
public struct TradeResult {
    public let trade: TradeEntity
    public let profit: Decimal
    public let lots: Int
    public let risk: Decimal
    /// Still in progress: only parts of it are closed.
    public let partial: Bool
    /// When it (or its last booked part) closed.
    public let closedAt: Date?

    /// With `range` (the summary's period), only what was booked inside it: a completed trade counts
    /// whole if it completed inside, a trade in progress counts the parts closed inside.
    public static func of(_ trade: TradeEntity, range: Range<Date>? = nil) -> TradeResult? {
        func inside(_ at: Date?) -> Bool { range == nil || (at.map { range!.contains($0) } ?? false) }
        let completed = trade.status == .closed
        if completed && !inside(trade.closedAt) { return nil }
        if completed, let profit = trade.profit {
            return TradeResult(trade: trade, profit: profit, lots: trade.lots, risk: trade.plannedRisk, partial: false, closedAt: trade.closedAt)
        }
        let booked = trade.exits.filter { $0.profit != nil && (completed || inside($0.closedAt)) }
        guard let last = booked.last else { return nil }
        let lots = booked.reduce(0) { $0 + $1.lots }
        let share = trade.lots > 0 ? trade.plannedRisk * Decimal(lots) / Decimal(trade.lots) : trade.plannedRisk
        return TradeResult(
            trade: trade, profit: booked.reduce(Decimal(0)) { $0 + $1.profit! }, lots: lots, risk: share,
            partial: !completed, closedAt: last.closedAt
        )
    }
}

/// The plan-versus-result figures of the summary.
public struct JournalPlanFigures: Equatable, Sendable {
    public let count: Int
    public let plannedR: Decimal
    public let actualR: Decimal
    /// Actual over planned, in percent.
    public let percent: Decimal
}

/// The journal's summary: how the deposit's trades went. Results count what the trades have booked
/// (`TradeResult`); the plan figures compare the take-profits planned with what the same trades
/// made, in units of their planned risk (R).
public struct JournalSummary {
    public let total: Int
    public let openCount: Int
    public let plannedCount: Int
    /// Trades with a result: the trades the figures below are about.
    public let closedCount: Int
    /// Of them, still in progress with parts closed.
    public let partialCount: Int
    public let winCount: Int
    public let lossCount: Int
    public let totalProfit: Decimal
    /// `totalProfit` as a share of the deposit, in percent; nil without a deposit.
    public let profitPercent: Decimal?
    public let winRatePercent: Decimal?
    public let averageWin: Decimal?
    /// Negative.
    public let averageLoss: Decimal?
    /// Average win over average loss (1 : x).
    public let actualRewardToRisk: Decimal?
    /// Average of the take-profits' reward/risk planned, over the trades with a result that had levels.
    public let plannedRewardToRisk: Decimal?
    /// Average result in R.
    public let averageR: Decimal?
    public let plan: JournalPlanFigures?
    /// Most traded family (all statuses; in a period, among the trades with a result there).
    public let popular: JournalFamily?
    public let mostProfitable: JournalFamily?
    /// Only if it lost.
    public let leastProfitable: JournalFamily?
    public let best: TradeResult?
    public let worst: TradeResult?

    private static func average(_ values: [Decimal]) -> Decimal? {
        values.isEmpty ? nil : values.reduce(0, +) / Decimal(values.count)
    }

    public static func of(_ trades: [TradeEntity], deposit: Decimal?, range: Range<Date>? = nil) -> JournalSummary {
        let results = trades.compactMap { TradeResult.of($0, range: range) }
        let traded = range == nil ? trades : results.map(\.trade)
        let wins = results.filter { $0.profit > 0 }
        let losses = results.filter { $0.profit < 0 }
        let totalProfit = results.reduce(Decimal(0)) { $0 + $1.profit }
        let averageWin = average(wins.map(\.profit))
        let averageLoss = average(losses.map(\.profit))
        func r(_ result: TradeResult) -> Decimal? { TradePerformance.rMultiple(profit: result.profit, plannedRisk: result.risk) }

        // The take-profits' reward/risk is the same per lot, so a closed part compares with it too.
        var planned: [Decimal] = []
        var pairs: [(planned: Decimal, actual: Decimal)] = []
        for result in results {
            var facts = TradeFacts(result.trade)
            facts.exits = []
            facts.stopAtBreakeven = false
            guard let reward = TradeFigures.of(facts).rewardToRisk else { continue }
            planned.append(reward)
            if let actual = r(result) { pairs.append((reward, actual)) }
        }
        let plannedR = average(pairs.map(\.planned))
        let actualR = average(pairs.map(\.actual))

        var order: [String] = []
        var counts: [String: Int] = [:]
        var profits: [String: Decimal] = [:]
        for trade in traded {
            if counts[trade.family] == nil { order.append(trade.family) }
            counts[trade.family, default: 0] += 1
        }
        for result in results { profits[result.trade.family, default: 0] += result.profit }
        let list = order.map { JournalFamily(family: $0, count: counts[$0]!, profit: profits[$0] ?? 0) }
        let resultFamilies = Set(results.map(\.trade.family))
        let byProfit = list.filter { resultFamilies.contains($0.family) }.sorted { $0.profit > $1.profit }
        let byResult = results.sorted { $0.profit > $1.profit }
        let popular = list.sorted { $0.count != $1.count ? $0.count > $1.count : $0.family < $1.family }.first

        return JournalSummary(
            total: trades.count,
            openCount: trades.filter { $0.status == .open }.count,
            plannedCount: trades.filter { $0.status == .planned }.count,
            closedCount: results.count,
            partialCount: results.filter(\.partial).count,
            winCount: wins.count,
            lossCount: losses.count,
            totalProfit: totalProfit,
            profitPercent: deposit.flatMap { $0 > 0 && !results.isEmpty ? totalProfit * 100 / $0 : nil },
            winRatePercent: results.isEmpty ? nil : Decimal(wins.count * 100) / Decimal(results.count),
            averageWin: averageWin,
            averageLoss: averageLoss,
            actualRewardToRisk: averageWin.flatMap { win in averageLoss.map { win / abs($0) } },
            plannedRewardToRisk: average(planned),
            averageR: average(results.compactMap(r)),
            plan: {
                guard let plannedR, let actualR, plannedR > 0 else { return nil }
                return JournalPlanFigures(count: pairs.count, plannedR: plannedR, actualR: actualR, percent: actualR * 100 / plannedR)
            }(),
            popular: popular,
            mostProfitable: byProfit.first.flatMap { $0.profit > 0 ? $0 : nil },
            leastProfitable: byProfit.last.flatMap { $0.profit < 0 ? $0 : nil },
            best: byResult.first.flatMap { $0.profit > 0 ? $0 : nil },
            worst: byResult.last.flatMap { $0.profit < 0 ? $0 : nil }
        )
    }
}
