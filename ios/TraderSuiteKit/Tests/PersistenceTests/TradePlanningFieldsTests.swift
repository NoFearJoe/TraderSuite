import Testing
import Foundation
import SwiftData
import Core
@testable import Persistence

/// The planning fields of a trade (statuses, take-profits, partial exits, breakeven, hiding,
/// margin) — iOS 2026-12-20, ported from the web.
@MainActor
@Suite("Trade planning fields")
struct TradePlanningFieldsTests {

    private func d(_ s: String) -> Decimal { Decimal(string: s)! }

    @Test("Statuses: planned may open or close, open only closes, closed is final")
    func statusMoves() {
        #expect(TradeStatus.planned.next == [.open, .closed])
        #expect(TradeStatus.open.next == [.closed])
        #expect(TradeStatus.closed.next.isEmpty)
        #expect(TradeStatus.planned.isActive && TradeStatus.open.isActive && !TradeStatus.closed.isActive)
    }

    @Test("A row without the new fields decodes with defaults")
    func defaults() {
        let trade = TradeEntity(lots: 5)
        #expect(trade.status == .open)
        #expect(trade.takeProfits.isEmpty)
        #expect(trade.exits.isEmpty)
        #expect(trade.remainingLots == 5)
        #expect(!trade.atBreakeven && !trade.isHidden)
        #expect(trade.initialMargin == 0)
    }

    @Test("Take-profits and exits keep exact decimals across a store reopen")
    func payloadSurvivesReopen() throws {
        let url = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("journal-payload-\(UUID().uuidString).sqlite")
        defer { try? FileManager.default.removeItem(at: url) }
        let exact = Decimal(10) / Decimal(3)
        let closedAt = Date(timeIntervalSince1970: 1_800_000_000)

        do {
            let config = ModelConfiguration(schema: PersistenceContainer.schema, url: url)
            let container = try ModelContainer(for: PersistenceContainer.schema, configurations: [config])
            let store = TradeJournalStore(context: ModelContext(container))
            let trade = try store.add(
                exchangeIDRaw: "moex", family: "Si", symbol: "SiU6",
                depositID: nil, currencyCode: "RUB", directionRaw: "long",
                entryPrice: 90_000, stopPrice: 89_000, lots: 4,
                riskPercent: d("0.01"), plannedRisk: 4_000,
                minStep: 1, stepPrice: 1, commissionRoundTripPerLot: 0,
                initialMargin: 15_000,
                takeProfits: [TakeProfitLevel(price: exact, lots: nil), TakeProfitLevel(price: 92_000, lots: 1)],
                status: .planned
            )
            trade.exits = [TradeExit(lots: 1, price: exact, profit: nil, closedAt: closedAt)]
            trade.stopAtBreakeven = true
            try store.save()
        }

        let config = ModelConfiguration(schema: PersistenceContainer.schema, url: url)
        let container = try ModelContainer(for: PersistenceContainer.schema, configurations: [config])
        let store = TradeJournalStore(context: ModelContext(container))
        let trade = try #require(try store.all().first)
        #expect(trade.status == .planned)
        #expect(trade.takeProfits == [TakeProfitLevel(price: exact, lots: nil), TakeProfitLevel(price: 92_000, lots: 1)])
        #expect(trade.exits == [TradeExit(lots: 1, price: exact, profit: nil, closedAt: closedAt)])
        #expect(trade.closedLots == 1 && trade.remainingLots == 3)
        #expect(trade.initialMargin == 15_000)
        // Breakeven counts only while the trade is open.
        #expect(trade.stopAtBreakeven && !trade.atBreakeven)
        try store.markOpen(trade)
        #expect(trade.atBreakeven)
    }

    @Test("The active-trade lookup matches planned and open within the deposit")
    func activeLookup() throws {
        let container = try PersistenceContainer.make(inMemory: true)
        let store = TradeJournalStore(context: container.mainContext)
        let mine = UUID()
        let trade = try store.add(
            exchangeIDRaw: "moex", family: "Si", symbol: "SiU6",
            depositID: mine, currencyCode: "RUB", directionRaw: "short",
            entryPrice: 90_000, stopPrice: 91_000, lots: 1,
            riskPercent: d("0.01"), plannedRisk: 1_000,
            minStep: 1, stepPrice: 1, commissionRoundTripPerLot: 0, status: .planned
        )
        func lookup(_ deposit: UUID?) throws -> TradeEntity? {
            try store.activeTrade(exchangeIDRaw: "moex", symbol: "SiU6", directionRaw: "short",
                                  entryPrice: 90_000, stopPrice: 91_000, depositID: deposit)
        }
        #expect(try lookup(mine) === trade)
        #expect(try lookup(nil) === trade)
        #expect(try lookup(UUID()) == nil)
        try store.closeWithoutResult(trade)
        #expect(try lookup(mine) == nil)
        #expect(trade.profit == nil && trade.closedAt != nil)
    }
}
