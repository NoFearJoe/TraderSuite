import Foundation
import Observation
import Core
import ExchangeKit
import Persistence

/// Aggregate performance over the closed trades of one exchange. Money values
/// are in the exchange currency (uniform within an exchange).
public struct JournalStats: Equatable {
    public let closedCount: Int
    public let winCount: Int
    /// Sum of the signed money results, commission included.
    public let totalProfit: Decimal
    /// Mean R-multiple over trades with a positive planned risk; `nil` when none.
    public let averageR: Decimal?

    /// Share of profitable trades, in whole percent (0–100).
    public var winRatePercent: Decimal {
        guard closedCount > 0 else { return 0 }
        return Decimal(winCount) / Decimal(closedCount) * 100
    }
}

/// Time window for browsing the journal and the P&L chart. Rolling windows
/// (month/week) are anchored to "now"; "today" starts at local midnight.
public enum JournalPeriod: String, CaseIterable, Hashable, Sendable {
    case all
    case month
    case week
    case today

    /// Trades at or after this instant fall inside the period; `nil` = unbounded.
    public func startDate(now: Date = Date(), calendar: Calendar = .current) -> Date? {
        switch self {
        case .all: return nil
        case .month: return calendar.date(byAdding: .month, value: -1, to: now)
        case .week: return calendar.date(byAdding: .day, value: -7, to: now)
        case .today: return calendar.startOfDay(for: now)
        }
    }
}

/// One step of the cumulative P&L curve: a closed trade in close order and the
/// running total after it.
public struct EquityPoint: Identifiable, Equatable {
    /// 1-based position in close order — the chart's x value, so trades are
    /// evenly spaced regardless of how close dates cluster.
    public let index: Int
    public let date: Date
    /// This trade's signed money result.
    public let profit: Decimal
    /// Running total of results up to and including this trade.
    public let cumulative: Decimal

    public var id: Int { index }
}

/// Drives the trade journal screen: lists saved trades, closes them with an
/// exit price (the money result is computed by `Core.TradePerformance` from the
/// contract snapshot stored on the trade), and aggregates statistics.
/// SwiftUI-free for unit testing.
@MainActor
@Observable
public final class TradeJournalViewModel {
    private let store: TradeJournalStore

    public private(set) var trades: [TradeEntity] = []
    public var errorMessage: String?

    public init(store: TradeJournalStore) {
        self.store = store
        reload()
    }

    public func reload() {
        do {
            trades = try store.all()
            errorMessage = nil
        } catch {
            errorMessage = String(localized: "error_load_journal")
        }
    }

    /// Open trades of an exchange, filtered by when they were OPENED.
    public func openTrades(
        for exchange: ExchangeID, period: JournalPeriod = .all, now: Date = Date()
    ) -> [TradeEntity] {
        let start = period.startDate(now: now)
        return trades.filter { trade in
            trade.exchangeIDRaw == exchange.rawValue && trade.isOpen
                && inPeriod(trade.openedAt, start: start)
        }
    }

    /// Closed trades of an exchange, filtered by when they were CLOSED — a trade
    /// opened last month but closed today belongs to "today".
    public func closedTrades(
        for exchange: ExchangeID, period: JournalPeriod = .all, now: Date = Date()
    ) -> [TradeEntity] {
        let start = period.startDate(now: now)
        return trades.filter { trade in
            trade.exchangeIDRaw == exchange.rawValue && !trade.isOpen
                && inPeriod(trade.closedAt ?? trade.openedAt, start: start)
        }
    }

    private func inPeriod(_ date: Date, start: Date?) -> Bool {
        guard let start else { return true }
        return date >= start
    }

    /// Number of journal entries on an exchange — the free-tier cap is per exchange.
    public func count(for exchange: ExchangeID) -> Int {
        trades.reduce(0) { $0 + ($1.exchangeIDRaw == exchange.rawValue ? 1 : 0) }
    }

    /// The money result a given exit price would produce for a trade, or `nil`
    /// while the text does not parse. Used for the live preview when closing.
    public func previewProfit(for trade: TradeEntity, exitPriceText: String) -> Decimal? {
        guard let exit = parseDecimal(exitPriceText) else { return nil }
        return try? TradePerformance.profit(
            direction: trade.tradeDirection,
            entry: trade.entryPrice,
            exit: exit,
            lots: trade.lots,
            minStep: trade.minStep,
            stepPrice: trade.stepPrice,
            commissionRoundTripPerLot: trade.commissionRoundTripPerLot
        )
    }

    /// Close a trade at the given exit price. Returns false (with an error
    /// message) when the price does not parse or the trade snapshot is invalid.
    @discardableResult
    public func close(_ trade: TradeEntity, exitPriceText: String, now: Date = .now) -> Bool {
        guard let exit = parseDecimal(exitPriceText) else {
            errorMessage = String(localized: "error_enter_exit_price")
            return false
        }
        do {
            let profit = try TradePerformance.profit(
                direction: trade.tradeDirection,
                entry: trade.entryPrice,
                exit: exit,
                lots: trade.lots,
                minStep: trade.minStep,
                stepPrice: trade.stepPrice,
                commissionRoundTripPerLot: trade.commissionRoundTripPerLot
            )
            try store.close(trade, exitPrice: exit, profit: profit, closedAt: now)
            errorMessage = nil
            reload()
            return true
        } catch {
            errorMessage = String(localized: "error_close_trade")
            return false
        }
    }

    public func delete(_ trade: TradeEntity) {
        do {
            try store.delete(trade)
            reload()
        } catch {
            errorMessage = String(localized: "error_delete_trade")
        }
    }

    /// The cumulative P&L curve over the exchange's closed trades within a
    /// period, in close order (oldest first). Empty while nothing is closed.
    public func equityCurve(
        for exchange: ExchangeID, period: JournalPeriod = .all, now: Date = Date()
    ) -> [EquityPoint] {
        let closed = closedTrades(for: exchange, period: period, now: now)
            .sorted { ($0.closedAt ?? $0.openedAt) < ($1.closedAt ?? $1.openedAt) }
        var running: Decimal = 0
        return closed.enumerated().map { offset, trade in
            let profit = trade.profit ?? 0
            running += profit
            return EquityPoint(
                index: offset + 1,
                date: trade.closedAt ?? trade.openedAt,
                profit: profit,
                cumulative: running
            )
        }
    }

    /// Statistics over the exchange's closed trades within a period; `nil` when
    /// there are none.
    public func stats(
        for exchange: ExchangeID, period: JournalPeriod = .all, now: Date = Date()
    ) -> JournalStats? {
        let closed = closedTrades(for: exchange, period: period, now: now)
        guard !closed.isEmpty else { return nil }

        var total: Decimal = 0
        var wins = 0
        var rSum: Decimal = 0
        var rCount = 0
        for trade in closed {
            let profit = trade.profit ?? 0
            total += profit
            if profit > 0 { wins += 1 }
            if let r = TradePerformance.rMultiple(profit: profit, plannedRisk: trade.plannedRisk) {
                rSum += r
                rCount += 1
            }
        }
        return JournalStats(
            closedCount: closed.count,
            winCount: wins,
            totalProfit: total,
            averageR: rCount > 0 ? rSum / Decimal(rCount) : nil
        )
    }
}

extension TradeEntity {
    /// Bridge the persisted raw direction to the calculation-layer type.
    var tradeDirection: TradeDirection {
        directionRaw == "short" ? .short : .long
    }
}

extension TradeDirection {
    /// The raw value persisted in `TradeEntity.directionRaw`.
    var journalRawValue: String {
        switch self {
        case .long: return "long"
        case .short: return "short"
        }
    }
}
