import Testing
import Foundation
import SwiftData
import Core
@testable import Persistence

@MainActor
@Suite("Trade journal store")
struct TradeJournalStoreTests {
    let container: ModelContainer
    let store: TradeJournalStore

    init() throws {
        container = try PersistenceContainer.make(inMemory: true)
        store = TradeJournalStore(context: container.mainContext)
    }

    /// Insert a minimal open trade with distinguishing fields.
    @discardableResult
    private func addTrade(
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

    @Test("Add, list newest first, and scope by exchange")
    func addAndList() throws {
        try addTrade(symbol: "SiU6", now: Date(timeIntervalSince1970: 1))
        try addTrade(symbol: "BRQ6", now: Date(timeIntervalSince1970: 2))
        try addTrade(symbol: "ESU6", exchange: "cme", now: Date(timeIntervalSince1970: 3))

        let all = try store.all()
        #expect(all.count == 3)
        #expect(all.first?.symbol == "ESU6")  // newest first

        let moex = try store.trades(forExchange: "moex")
        #expect(moex.count == 2)
        #expect(moex.first?.symbol == "BRQ6")
        #expect(moex.allSatisfy { $0.exchangeIDRaw == "moex" })
    }

    @Test("New trades are open with the plan persisted")
    func addPersistsPlan() throws {
        let trade = try addTrade()
        #expect(trade.isOpen)
        #expect(trade.entryPrice == 85_000)
        #expect(trade.stopPrice == 84_500)
        #expect(trade.lots == 3)
        #expect(trade.plannedRisk == 1_530)
        #expect(trade.exitPrice == nil)
        #expect(trade.profit == nil)
        #expect(trade.closedAt == nil)
    }

    @Test("Close stamps exit, result and timestamp")
    func close() throws {
        let trade = try addTrade()
        let closedAt = Date(timeIntervalSince1970: 100)

        try store.close(trade, exitPrice: 86_000, profit: 2_970, closedAt: closedAt)

        let reloaded = try store.all()
        #expect(reloaded.count == 1)
        let closed = try #require(reloaded.first)
        #expect(closed.status == .closed)
        #expect(closed.exitPrice == 86_000)
        #expect(closed.profit == 2_970)
        #expect(closed.closedAt == closedAt)
    }

    @Test("openTrade finds a duplicate plan among open trades only")
    func openTradeDeduplication() throws {
        let trade = try addTrade()

        // Same contract, direction and prices → duplicate.
        let duplicate = try store.openTrade(
            exchangeIDRaw: "moex", symbol: "SiU6", directionRaw: "long",
            entryPrice: 85_000, stopPrice: 84_500
        )
        #expect(duplicate === trade)

        // Any differing dimension → no match.
        #expect(try store.openTrade(
            exchangeIDRaw: "moex", symbol: "SiZ6", directionRaw: "long",
            entryPrice: 85_000, stopPrice: 84_500
        ) == nil)
        #expect(try store.openTrade(
            exchangeIDRaw: "moex", symbol: "SiU6", directionRaw: "short",
            entryPrice: 85_000, stopPrice: 84_500
        ) == nil)
        #expect(try store.openTrade(
            exchangeIDRaw: "moex", symbol: "SiU6", directionRaw: "long",
            entryPrice: 85_100, stopPrice: 84_500
        ) == nil)
        #expect(try store.openTrade(
            exchangeIDRaw: "moex", symbol: "SiU6", directionRaw: "long",
            entryPrice: 85_000, stopPrice: 84_600
        ) == nil)

        // A closed trade no longer blocks re-journaling the same setup.
        try store.close(trade, exitPrice: 86_000, profit: 2_970)
        #expect(try store.openTrade(
            exchangeIDRaw: "moex", symbol: "SiU6", directionRaw: "long",
            entryPrice: 85_000, stopPrice: 84_500
        ) == nil)
    }

    @Test("Delete removes the trade")
    func delete() throws {
        let trade = try addTrade()
        try store.delete(trade)
        #expect(try store.all().isEmpty)
    }
}
