import Testing
import Foundation
import SwiftData
import Core
import ExchangeKit
import Persistence
@testable import Features

@MainActor
@Suite("TradeJournalViewModel")
struct TradeJournalViewModelTests {
    let container: ModelContainer       // retained for the test's lifetime
    let store: TradeJournalStore
    let model: TradeJournalViewModel

    init() throws {
        container = try PersistenceContainer.make(inMemory: true)
        store = TradeJournalStore(context: container.mainContext)
        model = TradeJournalViewModel(store: store)
    }

    /// A saved long: 3 lots of Si at 85 000, stop 84 500, 1 point = 1 RUB per
    /// lot (minStep 1 / stepPrice 1), 10 RUB round-trip commission per lot.
    /// Planned risk: (500 + 10) * 3 = 1 530.
    @discardableResult
    private func addLong(
        symbol: String = "SiU6",
        exchange: String = "moex",
        now: Date = Date(timeIntervalSince1970: 1)
    ) throws -> TradeEntity {
        try store.add(
            exchangeIDRaw: exchange, family: "Si", symbol: symbol,
            depositID: UUID(), currencyCode: "RUB", directionRaw: "long",
            entryPrice: 85_000, stopPrice: 84_500, lots: 3,
            riskPercent: Decimal(string: "0.02")!, plannedRisk: 1_530,
            minStep: 1, stepPrice: 1, commissionRoundTripPerLot: 10,
            now: now
        )
    }

    @Test("Trades are scoped by exchange and split open/closed")
    func scoping() throws {
        try addLong(symbol: "SiU6")
        try addLong(symbol: "ESU6", exchange: "cme")
        model.reload()

        #expect(model.openTrades(for: .moex).count == 1)
        #expect(model.openTrades(for: .cme).count == 1)
        #expect(model.closedTrades(for: .moex).isEmpty)
        #expect(model.count(for: .moex) == 1)

        let moexTrade = try #require(model.openTrades(for: .moex).first)
        #expect(model.close(moexTrade, exitPriceText: "86000"))
        #expect(model.openTrades(for: .moex).isEmpty)
        #expect(model.closedTrades(for: .moex).count == 1)
        #expect(model.count(for: .moex) == 1)
    }

    @Test("Close computes the money result from the stored contract snapshot")
    func closeComputesProfit() throws {
        let trade = try addLong()
        model.reload()

        // +1000 points * 1 RUB - 10 commission = 990 per lot; 3 lots = 2 970.
        #expect(model.close(trade, exitPriceText: "86 000"))
        #expect(trade.status == .closed)
        #expect(trade.exitPrice == 86_000)
        #expect(trade.profit == 2_970)
        #expect(model.errorMessage == nil)
    }

    @Test("Unparseable exit price fails with a message and keeps the trade open")
    func closeRejectsBadInput() throws {
        let trade = try addLong()
        model.reload()

        #expect(!model.close(trade, exitPriceText: "abc"))
        #expect(trade.isOpen)
        #expect(model.errorMessage != nil)
    }

    @Test("Preview matches what close persists")
    func preview() throws {
        let trade = try addLong()
        model.reload()

        #expect(model.previewProfit(for: trade, exitPriceText: "86000") == 2_970)
        #expect(model.previewProfit(for: trade, exitPriceText: "") == nil)
    }

    @Test("Stats aggregate wins, total result and average R over closed trades")
    func stats() throws {
        let win = try addLong(symbol: "SiU6", now: Date(timeIntervalSince1970: 1))
        let loss = try addLong(symbol: "SiZ6", now: Date(timeIntervalSince1970: 2))
        try addLong(symbol: "SiH7", now: Date(timeIntervalSince1970: 3)) // stays open
        model.reload()

        #expect(model.close(win, exitPriceText: "86000"))   // +2 970
        #expect(model.close(loss, exitPriceText: "84500"))  // -1 530 (stopped out)

        let stats = try #require(model.stats(for: .moex))
        #expect(stats.closedCount == 2)
        #expect(stats.winCount == 1)
        #expect(stats.winRatePercent == 50)
        #expect(stats.totalProfit == 1_440)
        // R: +2970/1530 and -1530/1530 = -1; average = (2970/1530 - 1) / 2.
        let expectedAverage = (Decimal(2_970) / 1_530 - 1) / 2
        #expect(stats.averageR == expectedAverage)
    }

    @Test("Equity curve runs in close order with a running total")
    func equityCurve() throws {
        // Opened out of order vs. their close times — the curve must follow closes.
        let first = try addLong(symbol: "SiU6", now: Date(timeIntervalSince1970: 3))
        let second = try addLong(symbol: "SiZ6", now: Date(timeIntervalSince1970: 1))
        try addLong(symbol: "SiH7", now: Date(timeIntervalSince1970: 2)) // stays open
        model.reload()

        try store.close(first, exitPrice: 86_000, profit: 2_970, closedAt: Date(timeIntervalSince1970: 10))
        try store.close(second, exitPrice: 84_500, profit: -1_530, closedAt: Date(timeIntervalSince1970: 20))
        model.reload()

        let curve = model.equityCurve(for: .moex)
        #expect(curve.count == 2)
        #expect(curve[0].index == 1)
        #expect(curve[0].profit == 2_970)
        #expect(curve[0].cumulative == 2_970)
        #expect(curve[1].index == 2)
        #expect(curve[1].profit == -1_530)
        #expect(curve[1].cumulative == 1_440)
        #expect(model.equityCurve(for: .cme).isEmpty)
    }

    @Test("Period filter: opens by openedAt, closes by closedAt")
    func periodFiltering() throws {
        let calendar = Calendar.current
        let now = Date(timeIntervalSince1970: 1_750_000_000)
        let daysAgo: (Int) -> Date = { calendar.date(byAdding: .day, value: -$0, to: now)! }

        // Opened 40 days ago, closed 2 days ago → "week" by close date.
        let oldOpenRecentClose = try addLong(symbol: "SiM6", now: daysAgo(40))
        try store.close(oldOpenRecentClose, exitPrice: 86_000, profit: 2_970, closedAt: daysAgo(2))
        // Opened and closed 20 days ago → "month" only.
        let midTrade = try addLong(symbol: "SiU6", now: daysAgo(20))
        try store.close(midTrade, exitPrice: 84_500, profit: -1_530, closedAt: daysAgo(20))
        // Still open: one from 10 days ago, one from earlier today.
        try addLong(symbol: "SiZ6", now: daysAgo(10))
        try addLong(symbol: "SiH7", now: calendar.startOfDay(for: now).addingTimeInterval(3600))
        model.reload()

        #expect(model.openTrades(for: .moex, period: .all, now: now).count == 2)
        #expect(model.openTrades(for: .moex, period: .week, now: now).count == 1)
        #expect(model.openTrades(for: .moex, period: .today, now: now).count == 1)

        #expect(model.closedTrades(for: .moex, period: .all, now: now).count == 2)
        #expect(model.closedTrades(for: .moex, period: .month, now: now).count == 2)
        #expect(model.closedTrades(for: .moex, period: .week, now: now).count == 1)
        #expect(model.closedTrades(for: .moex, period: .week, now: now).first?.symbol == "SiM6")
        #expect(model.closedTrades(for: .moex, period: .today, now: now).isEmpty)

        // Stats and the curve follow the same window.
        #expect(model.stats(for: .moex, period: .week, now: now)?.closedCount == 1)
        #expect(model.stats(for: .moex, period: .week, now: now)?.totalProfit == 2_970)
        #expect(model.equityCurve(for: .moex, period: .week, now: now).count == 1)
        #expect(model.stats(for: .moex, period: .today, now: now) == nil)
    }

    @Test("No stats while nothing is closed")
    func statsEmpty() throws {
        try addLong()
        model.reload()
        #expect(model.stats(for: .moex) == nil)
    }

    @Test("Delete removes the trade")
    func delete() throws {
        let trade = try addLong()
        model.reload()

        model.delete(trade)
        #expect(model.count(for: .moex) == 0)
        #expect(try store.all().isEmpty)
    }
}
