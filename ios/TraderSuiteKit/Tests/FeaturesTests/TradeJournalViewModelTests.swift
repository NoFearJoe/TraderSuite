import Testing
import Foundation
import SwiftData
import Core
import ExchangeKit
import Persistence
@testable import Features

// A port of the web's `TradeJournal.test.ts` (iOS 2026-12-20): the same trades, the same numbers.

private func at(_ seconds: TimeInterval) -> Date { Date(timeIntervalSince1970: seconds) }

/// The test spec: tick 1 = 1, margin 5 000, no fee.
private func testSpec(_ symbol: String = "SiU6") -> ContractSpec {
    ContractSpec(symbol: symbol, minStep: 1, stepPrice: 1, initialMargin: 5000, exchangeFeePerSide: 0)
}

/// A long SiU6 plan: 4 lots at 100, stop 90, risk 40.
private func plan(lots: Int = 4, entry: Decimal = 100, takeProfits: [TakeProfitLevel] = []) -> TradePlan {
    TradePlan(exchange: .moex, family: "Si", symbol: "SiU6", direction: .long, entry: entry, stop: 90, lots: lots,
              riskPercent: Decimal(string: "0.01")!, plannedRisk: 40, spec: testSpec(), takeProfits: takeProfits)
}

/// An unsaved trade like the web's `trade()` fixture: planned, 4 lots at 100, stop 90, risk 40.
@MainActor
private func trade(
    exchange: String = "moex", family: String = "Si", symbol: String = "SiU6", entry: Decimal = 100,
    plannedRisk: Decimal = 40, status: TradeStatus = .planned, commission: Decimal = 0,
    takeProfits: [TakeProfitLevel] = [], exits: [TradeExit] = [], profit: Decimal? = nil, closedAt: Date? = nil,
    hidden: Bool = false, breakeven: Bool = false
) -> TradeEntity {
    let trade = TradeEntity(
        exchangeIDRaw: exchange, family: family, symbol: symbol, currencyCode: "RUB", directionRaw: "long",
        entryPrice: entry, stopPrice: 90, lots: 4, plannedRisk: plannedRisk, minStep: 1, stepPrice: 1,
        commissionRoundTripPerLot: commission, statusRaw: status.rawValue, closedAt: closedAt, profit: profit
    )
    trade.initialMargin = 5000
    trade.takeProfits = takeProfits
    trade.exits = exits
    trade.isHidden = hidden
    trade.stopAtBreakeven = breakeven
    return trade
}

private func tp(_ price: Decimal, _ lots: Int? = nil) -> TakeProfitLevel { TakeProfitLevel(price: price, lots: lots) }

@MainActor
@Suite("TradeJournal")
struct TradeJournalTests {
    let container: ModelContainer       // retained for the test's lifetime
    let store: TradeJournalStore

    init() throws {
        container = try PersistenceContainer.make(inMemory: true)
        store = TradeJournalStore(context: container.mainContext)
    }

    private func active(_ trade: TradeEntity) throws -> TradeEntity? {
        try store.activeTrade(exchangeIDRaw: trade.exchangeIDRaw, symbol: trade.symbol, directionRaw: trade.directionRaw,
                              entryPrice: trade.entryPrice, stopPrice: trade.stopPrice, depositID: trade.depositID)
    }

    @Test("Saves a plan as planned, with its snapshot, and finds it as the active trade")
    func savesPlanned() throws {
        let saved = try TradeJournal.save(store, plan: plan(takeProfits: [tp(120)]))
        #expect(saved.status == .planned)
        #expect(saved.initialMargin == 5000)
        let found = try active(saved)
        #expect(found?.id == saved.id)
        #expect(found?.takeProfits == [tp(120)])
    }

    @Test("Tells when the calculator no longer matches the saved trade, and updates it")
    func differsAndUpdates() throws {
        let saved = try TradeJournal.save(store, plan: plan())
        #expect(!plan().differs(from: saved))
        let changed = plan(lots: 3, takeProfits: [tp(130, 1)])
        #expect(changed.differs(from: saved))
        try TradeJournal.update(store, trade: saved, plan: changed)
        #expect(saved.lots == 3)
        #expect(saved.takeProfits == [tp(130, 1)])
    }

    @Test("Planned goes to open, restamping the entry time; open closes with a result")
    func lifecycle() throws {
        let trade = try TradeJournal.save(store, plan: plan(), status: .planned, now: at(1))
        try TradeJournal.changeStatus(store, trade: trade, to: .open, now: at(5))
        #expect(trade.status == .open)
        #expect(trade.openedAt == at(5))
        try TradeJournal.changeStatus(store, trade: trade, to: .closed, exitPrice: 115, now: at(9))
        #expect(trade.profit == 60)
        #expect(trade.exitPrice == 115)
        #expect(trade.closedAt == at(9))
        #expect(try active(trade) == nil)
    }

    @Test("Planned closes at once; without an exit price there is no result")
    func plannedCloses() throws {
        let trade = try TradeJournal.save(store, plan: plan())
        try TradeJournal.changeStatus(store, trade: trade, to: .closed)
        #expect(trade.status == .closed)
        #expect(trade.profit == nil)
    }

    @Test("A trade never goes back")
    func neverBack() throws {
        let trade = try TradeJournal.save(store, plan: plan(), status: .open)
        try TradeJournal.changeStatus(store, trade: trade, to: .planned)
        #expect(trade.status == .open)
        try TradeJournal.changeStatus(store, trade: trade, to: .closed)
        try TradeJournal.changeStatus(store, trade: trade, to: .open)
        #expect(trade.status == .closed)
    }

    @Test("Closes an open trade in parts: open until every lot is closed, then books the sum")
    func partialExits() throws {
        let trade = try TradeJournal.save(store, plan: plan(), status: .open, now: at(1))
        try TradeJournal.exit(store, trade: trade, lots: 1, exitPrice: 115, now: at(3))
        #expect(trade.status == .open)
        #expect(trade.remainingLots == 3)
        #expect(trade.profit == nil)
        #expect(trade.exits == [TradeExit(lots: 1, price: 115, profit: 15, closedAt: at(3))])
        #expect(TradeJournal.realized(trade)?.lots == 1)
        #expect(TradeJournal.realized(trade)?.profit == 15)
        #expect(try active(trade)?.id == trade.id)

        // 15 + 3 × 10 = 45 at an average exit of (115 + 3 × 110) / 4.
        try TradeJournal.changeStatus(store, trade: trade, to: .closed, exitPrice: 110, now: at(9))
        #expect(trade.status == .closed)
        #expect(trade.exits.map(\.lots) == [1, 3])
        #expect(trade.profit == 45)
        #expect(trade.exitPrice == Decimal(string: "111.25"))
        #expect(trade.closedAt == at(9))
        #expect(trade.remainingLots == 0)
    }

    @Test("Ignores lots outside 1…remaining, and a part of a planned trade")
    func ignoresBadLots() throws {
        let open = try TradeJournal.save(store, plan: plan(), status: .open)
        for lots in [0, -1, 5] {
            try TradeJournal.exit(store, trade: open, lots: lots, exitPrice: 110)
            #expect(open.exits.isEmpty)
        }
        let planned = try TradeJournal.save(store, plan: plan(entry: 101))
        try TradeJournal.exit(store, trade: planned, lots: 2, exitPrice: 110)
        #expect(planned.status == .planned)
        try TradeJournal.exit(store, trade: planned, lots: 4, exitPrice: 110)
        #expect(planned.status == .closed)
    }

    @Test("Has no total result when a part closed without a price")
    func unpricedPart() throws {
        let trade = try TradeJournal.save(store, plan: plan(), status: .open)
        try TradeJournal.exit(store, trade: trade, lots: 2, exitPrice: nil)
        #expect(TradeJournal.realized(trade)?.lots == 2)
        #expect(TradeJournal.realized(trade)?.profit == nil)
        try TradeJournal.exit(store, trade: trade, lots: 2, exitPrice: 110)
        #expect(trade.status == .closed)
        #expect(trade.profit == nil)
        #expect(trade.exitPrice == nil)
    }

    @Test("The view model closes a part from typed text and rejects bad lots")
    func viewModelExit() throws {
        let model = TradeJournalViewModel(store: store)
        let trade = try TradeJournal.save(store, plan: plan(), status: .open)
        #expect(!model.exit(trade, lotsText: "9", exitPriceText: "110"))
        #expect(model.errorMessage != nil)
        #expect(model.exit(trade, lotsText: "1", exitPriceText: "110,5"))
        #expect(trade.remainingLots == 3)
        #expect(model.previewProfit(for: trade, exitPriceText: "120", lots: 3) == 60)
    }
}

@MainActor
@Suite("TradeFigures and TradeTotals")
struct TradeFiguresTests {
    @Test("Derives value, risk, margin and the take-profit plan from the snapshot")
    func figures() {
        let figures = TradeFigures.of(trade(takeProfits: [tp(110), tp(120)]))
        #expect(figures.positionValue == 400)
        #expect(figures.risk == 40)
        #expect(figures.margin == 20000)
        #expect(figures.takeProfit?.totalProfit == 60)
        #expect(figures.rewardToRisk == Decimal(string: "1.5"))
    }

    @Test("A trade whose levels no longer fit has no plan")
    func noFit() {
        #expect(TradeFigures.of(trade(takeProfits: [tp(110, 9)])).takeProfit == nil)
    }

    @Test("Sums the trades; reward to risk counts only trades with levels")
    func totals() {
        let totals = TradeTotals.of([trade(takeProfits: [tp(120)]), trade(plannedRisk: 60, status: .open)])
        #expect(totals.count == 2)
        #expect(totals.openCount == 1)
        #expect(totals.plannedCount == 1)
        #expect(totals.lots == 8)
        #expect(totals.risk == 100)
        #expect(totals.margin == 40000)
        #expect(totals.takeProfit == 80)
        #expect(totals.withoutTakeProfit == 1)
        #expect(totals.rewardToRisk == 2)
        #expect(TradeTotals.of([trade()]).rewardToRisk == nil)
    }

    @Test("A trade in progress with its stop at breakeven risks only the commission")
    func breakeven() {
        let open = trade(status: .open, commission: 3, takeProfits: [tp(120)],
                         exits: [TradeExit(lots: 1, price: 110, profit: 7, closedAt: at(1))], breakeven: true)
        let figures = TradeFigures.of(open)
        #expect(figures.atBreakeven)
        #expect(figures.risk == 9)
        #expect(figures.rewardToRisk == nil)
        let other = trade(status: .open, takeProfits: [tp(120)])
        let totals = TradeTotals.of([open, other])
        #expect(totals.risk == 49)
        #expect(totals.takeProfit == 131)
        #expect(totals.rewardToRisk == 2)
        #expect(totals.breakevenCount == 1)
        #expect(PnLSimulation.run(start: 1000, trades: [open], stopped: [open.id]).end == 991)
    }

    @Test("Takes the closed lots off the take-profits and counts only the lots still held")
    func partlyClosed() {
        let partly = trade(status: .open, takeProfits: [tp(110, 2), tp(130)],
                           exits: [TradeExit(lots: 3, price: 112, profit: 36, closedAt: at(2))])
        #expect(TradeFacts(partly).remainingTakeProfits == [tp(130, 1)])
        let figures = TradeFigures.of(partly)
        #expect(figures.lots == 1)
        #expect(figures.risk == 10)
        #expect(figures.margin == 5000)
        #expect(figures.takeProfit?.totalProfit == 30)
        #expect(figures.rewardToRisk == 3)
    }
}

@MainActor
@Suite("PlanningBoard and PnLSimulation")
struct PlanningBoardTests {
    @Test("Orders a column in progress first, then planned, each by entry price")
    func order() {
        let board = PlanningBoard.build(exchange: .moex, trades: [
            trade(entry: 90), trade(entry: 120, status: .open), trade(entry: 80), trade(entry: 100, status: .open),
        ], watchlist: [], scope: .open)
        #expect(board.columns.count == 1)
        #expect(board.columns[0].trades.map(\.entryPrice) == [100, 120, 80, 90])
    }

    @Test("Leaves closed trades and other exchanges out; contracts without favorites by symbol")
    func columns() {
        let board = PlanningBoard.build(exchange: .moex, trades: [
            trade(symbol: "SiU6"), trade(symbol: "GDZ6"), trade(symbol: "SiU6", status: .closed),
            trade(exchange: "cme", symbol: "ESU6"),
        ], watchlist: [], scope: .all)
        #expect(board.columns.map(\.symbol) == ["GDZ6", "SiU6"])
        #expect(board.columns.allSatisfy { !$0.isFavorite })
        #expect(board.totals.count == 2)
    }

    @Test("Shows hidden trades but leaves them out of the sums")
    func hidden() {
        let board = PlanningBoard.build(exchange: .moex, trades: [trade(), trade(plannedRisk: 1000, hidden: true)],
                                        watchlist: [], scope: .all)
        #expect(board.columns[0].trades.count == 2)
        #expect(board.columns[0].totals.risk == 40)
        #expect(board.totals.risk == 40)
        #expect(board.hiddenCount == 1)
        let open = PlanningBoard.build(exchange: .moex, trades: [trade(hidden: true), trade(status: .open, hidden: true)],
                                       watchlist: [], scope: .open)
        #expect(open.hiddenCount == 1)
    }

    @Test("Counts only the trades in progress by default, the planned too with all")
    func scope() {
        let trades = [trade(status: .open), trade(plannedRisk: 100)]
        let open = PlanningBoard.build(exchange: .moex, trades: trades, watchlist: [], scope: .default)
        #expect(open.columns[0].trades.count == 2)
        #expect(open.totals.count == 1)
        #expect(open.totals.risk == 40)
        #expect(PlanningBoard.build(exchange: .moex, trades: trades, watchlist: [], scope: .all).totals.risk == 140)
        #expect(PlanningScope.of("bogus") == .open)
    }

    @Test("Adds every take-profit by default and the loss at the stop of the trades picked")
    func simulation() {
        let winner = trade(status: .open, takeProfits: [tp(110)])
        let loser = trade(status: .open, takeProfits: [tp(120)])
        let bare = trade(status: .open)
        let path = PnLSimulation.run(start: 1000, trades: [winner, loser, bare], stopped: [loser.id])
        #expect(path.steps.map(\.outcome) == [.takeProfit, .stopLoss, .takeProfit])
        #expect(path.steps.map(\.deposit) == [1040, 1000, 1000])
        #expect(path.end == 1000)
        #expect(path.high == 1040)
        #expect(path.low == 1000)
        #expect([path.takeProfitCount, path.stopLossCount, path.withoutTakeProfit] == [2, 1, 1] as [Int])
        let stopped = PnLSimulation.run(start: 1000, trades: [winner, loser], stopped: [winner.id, loser.id])
        #expect(stopped.end == 920)
        #expect(stopped.changePercent == -8)
    }
}

@MainActor
@Suite("JournalBoard and JournalSummary")
struct JournalSummaryTests {
    private func closed(family: String, symbol: String, profit: Decimal?, takeProfits: [TakeProfitLevel] = [],
                        closedAt: Date? = at(1), exits: [TradeExit] = []) -> TradeEntity {
        trade(family: family, symbol: symbol, status: .closed, takeProfits: takeProfits, exits: exits,
              profit: profit, closedAt: closedAt)
    }

    @Test("Groups by status, newest close first")
    func board() {
        let board = JournalBoard.build([
            closed(family: "Si", symbol: "SiU6", profit: 80, closedAt: at(1)),
            closed(family: "Si", symbol: "SiU6", profit: -40, closedAt: at(3)),
            closed(family: "Si", symbol: "SiU6", profit: nil, closedAt: at(2)),
            trade(status: .open),
            trade(),
        ])
        #expect(board.open.count == 1)
        #expect(board.planned.count == 1)
        #expect(board.closed.map(\.closedAt) == [at(3), at(2), at(1)])
    }

    @Test("Sums the completed trades with a result, and compares them with the plan")
    func summary() throws {
        let a = closed(family: "Si", symbol: "SiU6", profit: 80, takeProfits: [tp(130)])
        let b = closed(family: "Si", symbol: "SiU6", profit: -40, takeProfits: [tp(120)])
        let c = closed(family: "BR", symbol: "BRU6", profit: 20)
        let trades = [a, b, c, trade(status: .open), trade(family: "BR", symbol: "BRU6", status: .open),
                      trade(family: "GOLD", symbol: "GDU6"), closed(family: "GOLD", symbol: "GDU6", profit: nil)]
        let summary = JournalSummary.of(trades, deposit: 1000)
        #expect([summary.total, summary.openCount, summary.plannedCount, summary.closedCount, summary.winCount, summary.lossCount]
                == [7, 2, 1, 3, 2, 1] as [Int])
        #expect(summary.totalProfit == 60)
        #expect(summary.profitPercent == 6)
        #expect(summary.winRatePercent?.rounded(scale: 2) == Decimal(string: "66.67"))
        #expect(summary.averageWin == 50)
        #expect(summary.averageLoss == -40)
        #expect(summary.actualRewardToRisk == Decimal(string: "1.25"))
        #expect(summary.averageR == Decimal(string: "0.5"))

        let planned = JournalSummary.of(trades, deposit: nil)
        #expect(planned.plannedRewardToRisk == Decimal(string: "2.5"))
        #expect(planned.plan?.count == 2)
        #expect(planned.plan?.percent == 20)
        #expect(planned.profitPercent == nil)
        #expect(planned.popular?.family == "Si")
        #expect(planned.popular?.count == 3)
        #expect(planned.mostProfitable?.profit == 40)
        #expect(planned.leastProfitable == nil)
        #expect(planned.best?.trade.id == a.id)
        #expect(planned.worst?.trade.id == b.id)
    }

    @Test("Counts the parts already closed of a trade in progress, in R of their share of the risk")
    func partial() {
        let a = closed(family: "Si", symbol: "SiU6", profit: 80, takeProfits: [tp(130)])
        let partly = trade(family: "BR", symbol: "BRU6", status: .open, takeProfits: [tp(130)], exits: [
            TradeExit(lots: 1, price: 115, profit: 15, closedAt: at(20)),
            TradeExit(lots: 1, price: nil, profit: nil, closedAt: at(21)),
        ])
        let summary = JournalSummary.of([a, partly], deposit: nil)
        #expect([summary.closedCount, summary.partialCount, summary.winCount] == [2, 1, 2] as [Int])
        #expect(summary.totalProfit == 95)
        #expect(summary.averageR == Decimal(string: "1.75"))
        #expect(summary.plan?.plannedR == 3)
        let best = JournalSummary.of([partly], deposit: nil).best
        #expect(best?.partial == true)
        #expect(best?.lots == 1)
        #expect(best?.risk == 10)
        #expect(best?.closedAt == at(20))
    }

    @Test("Counts only what was booked inside a period")
    func period() throws {
        var calendar = JournalPeriod.calendar()
        calendar.timeZone = TimeZone(identifier: "Europe/Moscow")!
        func msk(_ text: String) -> Date { ISO8601DateFormatter().date(from: text)! }
        let week = try #require(JournalPeriod.of(.week, now: msk("2026-11-18T12:00:00+03:00"), calendar: calendar).range(calendar: calendar))
        let inside = closed(family: "Si", symbol: "SiU6", profit: 80, closedAt: msk("2026-11-16T00:30:00+03:00"))
        let before = closed(family: "Si", symbol: "SiU6", profit: -40, closedAt: msk("2026-11-15T23:59:00+03:00"))
        let after = closed(family: "BR", symbol: "BRU6", profit: 20, closedAt: msk("2026-11-23T00:00:00+03:00"))
        let partly = trade(family: "GOLD", symbol: "GDU6", status: .open, exits: [
            TradeExit(lots: 1, price: 115, profit: 15, closedAt: msk("2026-11-20T12:00:00+03:00")),
            TradeExit(lots: 1, price: 110, profit: 10, closedAt: msk("2026-11-10T12:00:00+03:00")),
        ])
        let finished = closed(family: "GOLD", symbol: "GDU6", profit: 30, closedAt: msk("2026-11-22T20:00:00+03:00"), exits: [
            TradeExit(lots: 2, price: 105, profit: 10, closedAt: msk("2026-11-10T12:00:00+03:00")),
            TradeExit(lots: 2, price: 110, profit: 20, closedAt: msk("2026-11-22T20:00:00+03:00")),
        ])
        let all = [inside, before, after, partly, finished, trade(family: "BR")]
        let summary = JournalSummary.of(all, deposit: nil, range: week)
        #expect([summary.closedCount, summary.partialCount] == [3, 1] as [Int])
        #expect(summary.totalProfit == 125)
        #expect(summary.popular?.family == "GOLD")
        #expect(summary.popular?.count == 2)
        #expect(JournalSummary.of(all, deposit: nil).closedCount == 5)
    }

    @Test("Steps between weeks and months")
    func stepping() throws {
        var calendar = JournalPeriod.calendar()
        calendar.timeZone = TimeZone(identifier: "Europe/Moscow")!
        let now = ISO8601DateFormatter().date(from: "2026-11-18T12:00:00+03:00")!
        let month = JournalPeriod.of(.month, now: now, calendar: calendar)
        #expect(month.isCurrent(now: now, calendar: calendar))
        let previous = month.shifted(by: -1, calendar: calendar)
        #expect(!previous.isCurrent(now: now, calendar: calendar))
        #expect(calendar.component(.month, from: try #require(previous.start)) == 10)
        #expect(JournalPeriod.all.range(calendar: calendar) == nil)
    }

    @Test("Has nothing to say without completed trades")
    func empty() {
        let summary = JournalSummary.of([trade()], deposit: 1000)
        #expect(summary.closedCount == 0)
        #expect(summary.winRatePercent == nil)
        #expect(summary.best == nil)
        #expect(summary.plan == nil)
        #expect(summary.popular?.count == 1)
    }
}

@MainActor
@Suite("TradeInsights")
struct TradeInsightsTests {
    private func board(_ trades: [TradeEntity]) -> PlanningBoard {
        PlanningBoard.build(exchange: .moex, trades: trades, watchlist: [], scope: .all)
    }

    @Test("Flags the total risk, the trade risk and the missing take-profits against the deposit")
    func depositRules() {
        let trades = [trade(status: .open), trade(symbol: "SiZ6", status: .open)]
        let insights = TradeInsights.of(exchange: .moex, board: board(trades), scope: .all, deposit: 1000, now: at(0))
        // 80 of 1 000 = 8 %: above the 6 % warning, below the 10 % critical.
        // The margin (40 000 of 1 000) is critical, so it comes first.
        guard case .margin = insights.first?.kind else { Issue.record("margin first"); return }
        #expect(insights.first?.severity == .critical)
        let total = insights.first { if case .totalRisk = $0.kind { return true }; return false }
        guard case .totalRisk(let risk, let share) = total?.kind else { Issue.record("no total risk"); return }
        #expect(risk == 80)
        #expect(share == 8)
        #expect(total?.severity == .warning)
        #expect(insights.filter { if case .tradeRisk = $0.kind { return true }; return false }.count == 2)
        #expect(insights.contains { if case .margin = $0.kind { return true }; return false })
        // Two longs on two ruble contracts: concentration.
        #expect(insights.contains { if case .concentration(.rubFx, .long, _, _) = $0.kind { return true }; return false })
        guard case .noTakeProfit(let without) = insights.last?.kind else { Issue.record("no take-profit"); return }
        #expect(without.count == 2)
        // The take-profit insight joins each trade's own entry.
        let entries = InsightEntry.of(insights)
        let tradeEntries = entries.filter { if case .trade = $0 { return true }; return false }
        #expect(tradeEntries.count == 2)
        #expect(!entries.contains { if case .general(let it) = $0, case .noTakeProfit = it.kind { return true }; return false })
    }

    @Test("Without a deposit only the relative rules fire; SI means silver outside MOEX")
    func relative() {
        let big = trade(plannedRisk: 200, status: .open, takeProfits: [tp(101)])
        let small = trade(symbol: "SiZ6", status: .open, takeProfits: [tp(150)])
        let insights = TradeInsights.of(exchange: .moex, board: board([big, small]), scope: .all, deposit: nil, now: at(0))
        #expect(insights.contains { if case .riskOutlier(let t, let times, _) = $0.kind { return t.id == big.id && times == 5 }; return false })
        #expect(insights.contains { if case .lowRewardToRisk(let t, _) = $0.kind { return t.id == big.id }; return false })
        #expect(!insights.contains { if case .totalRisk = $0.kind { return true }; return false })
        #expect(AssetGroup.of(exchangeIDRaw: "cme", family: "SI") == .preciousMetals)
        #expect(AssetGroup.of(exchangeIDRaw: "moex", family: "si") == .rubFx)
    }

    @Test("Thresholds parse, validate and round-trip through their stored text")
    func thresholds() {
        #expect(InsightThresholds.defaults.encoded() == nil)
        guard case .success(let custom) = InsightThresholds.parse([.tradeRisk: "1,5", .expiringDays: "7"]) else {
            Issue.record("expected valid"); return
        }
        #expect(custom[.tradeRisk] == Decimal(string: "1.5"))
        #expect(InsightThresholds.decode(custom.encoded()) == custom)
        guard case .failure(let failure) = InsightThresholds.parse([.totalRiskCritical: "5", .outlierTimes: "1", .expiringDays: "2.5"]) else {
            Issue.record("expected invalid"); return
        }
        #expect(failure.problems[.totalRiskCritical] == .notAbove(.totalRiskWarning))
        #expect(failure.problems[.outlierTimes] == .invalid)
        #expect(failure.problems[.expiringDays] == .invalid)
        #expect(InsightThresholds.decode("garbage") == .defaults)
    }
}
