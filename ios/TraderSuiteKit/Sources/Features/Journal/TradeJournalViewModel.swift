import Foundation
import Observation
import Core
import ExchangeKit
import Persistence

/// Results of the trades with a booked result (the stats row of the journal). Money values are in
/// the exchange currency (uniform within an exchange).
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

/// One step of the cumulative P&L curve: a booked result in close order and the running total.
public struct EquityPoint: Identifiable, Equatable {
    /// 1-based position in close order — the chart's x value.
    public let index: Int
    public let date: Date
    public let profit: Decimal
    public let cumulative: Decimal

    public var id: Int { index }
}

/// The journal's trades of one deposit, grouped by status.
public struct JournalBoard {
    /// In progress, planning order.
    public let open: [TradeEntity]
    /// Planned, planning order.
    public let planned: [TradeEntity]
    /// Newest close first.
    public let closed: [TradeEntity]

    public static func build(_ trades: [TradeEntity]) -> JournalBoard {
        JournalBoard(
            open: trades.filter { $0.status == .open }.sorted(by: PlanningBoard.ordered),
            planned: trades.filter { $0.status == .planned }.sorted(by: PlanningBoard.ordered),
            closed: trades.filter { $0.status == .closed }.sorted { ($0.closedAt ?? .distantPast) > ($1.closedAt ?? .distantPast) }
        )
    }
}

/// Which trades belong to which deposit (the web's `Deposits.owns`): a trade with a known deposit id
/// belongs to that deposit; one with none or an unknown id (saved before deposits, or its deposit was
/// deleted — journal entries outlive their deposit on iOS) belongs to the FIRST deposit, the oldest.
public enum DepositOwnership {
    public static func owns(deposits: [DepositEntity], deposit: DepositEntity, trade: TradeEntity) -> Bool {
        if let id = trade.depositID, deposits.contains(where: { $0.id == id }) { return id == deposit.id }
        return deposits.min(by: { $0.createdAt < $1.createdAt })?.id == deposit.id
    }
}

/// Drives the trade journal: lists the selected deposit's trades by status, moves them through their
/// statuses (closing in parts too), and aggregates the summary. SwiftUI-free for unit testing.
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

    /// The trades of `exchange`, narrowed to `deposit` among `deposits` when one is given.
    public func trades(for exchange: ExchangeID, deposit: DepositEntity? = nil, among deposits: [DepositEntity] = []) -> [TradeEntity] {
        trades.filter { trade in
            trade.exchangeIDRaw == exchange.rawValue
                && (deposit.map { DepositOwnership.owns(deposits: deposits, deposit: $0, trade: trade) } ?? true)
        }
    }

    public func board(for exchange: ExchangeID, deposit: DepositEntity? = nil, among deposits: [DepositEntity] = []) -> JournalBoard {
        .build(trades(for: exchange, deposit: deposit, among: deposits))
    }

    public func summary(
        for exchange: ExchangeID, deposit: DepositEntity? = nil, among deposits: [DepositEntity] = [],
        period: JournalPeriod = .all, calendar: Calendar = JournalPeriod.calendar()
    ) -> JournalSummary {
        JournalSummary.of(trades(for: exchange, deposit: deposit, among: deposits),
                          deposit: deposit?.balance, range: period.range(calendar: calendar))
    }

    /// Stats over the booked results within a period; nil without any.
    public func stats(
        for exchange: ExchangeID, deposit: DepositEntity? = nil, among deposits: [DepositEntity] = [],
        period: JournalPeriod = .all, calendar: Calendar = JournalPeriod.calendar()
    ) -> JournalStats? {
        let results = trades(for: exchange, deposit: deposit, among: deposits)
            .compactMap { TradeResult.of($0, range: period.range(calendar: calendar)) }
        guard !results.isEmpty else { return nil }
        let rs = results.compactMap { TradePerformance.rMultiple(profit: $0.profit, plannedRisk: $0.risk) }
        return JournalStats(
            closedCount: results.count,
            winCount: results.filter { $0.profit > 0 }.count,
            totalProfit: results.reduce(0) { $0 + $1.profit },
            averageR: rs.isEmpty ? nil : rs.reduce(0, +) / Decimal(rs.count)
        )
    }

    /// The cumulative P&L curve over the booked results within a period, oldest first.
    public func equityCurve(
        for exchange: ExchangeID, deposit: DepositEntity? = nil, among deposits: [DepositEntity] = [],
        period: JournalPeriod = .all, calendar: Calendar = JournalPeriod.calendar()
    ) -> [EquityPoint] {
        let results = trades(for: exchange, deposit: deposit, among: deposits)
            .compactMap { TradeResult.of($0, range: period.range(calendar: calendar)) }
            .sorted { ($0.closedAt ?? .distantPast) < ($1.closedAt ?? .distantPast) }
        var running: Decimal = 0
        return results.enumerated().map { offset, result in
            running += result.profit
            return EquityPoint(index: offset + 1, date: result.closedAt ?? result.trade.openedAt,
                               profit: result.profit, cumulative: running)
        }
    }

    /// The money result closing `lots` (all held by default) at a typed exit price would book, or nil
    /// while the text does not parse.
    public func previewProfit(for trade: TradeEntity, exitPriceText: String, lots: Int? = nil) -> Decimal? {
        guard let exit = parseDecimal(exitPriceText) else { return nil }
        return try? TradePerformance.profit(
            direction: trade.tradeDirection, entry: trade.entryPrice, exit: exit,
            lots: lots ?? trade.remainingLots, minStep: trade.minStep, stepPrice: trade.stepPrice,
            commissionRoundTripPerLot: trade.commissionRoundTripPerLot
        )
    }

    /// Move a trade to `status`. Closing takes an optional exit price: blank closes without a result.
    @discardableResult
    public func changeStatus(_ trade: TradeEntity, to status: TradeStatus, exitPriceText: String = "", now: Date = .now) -> Bool {
        let blank = exitPriceText.trimmingCharacters(in: .whitespaces).isEmpty
        let exit = parseDecimal(exitPriceText)
        if status == .closed && !blank && exit == nil {
            errorMessage = String(localized: "error_enter_exit_price")
            return false
        }
        return perform { try TradeJournal.changeStatus(store, trade: trade, to: status, exitPrice: exit, now: now) }
    }

    /// Close `lots` of an open trade at an optional exit price (blank books no result for that part).
    @discardableResult
    public func exit(_ trade: TradeEntity, lotsText: String, exitPriceText: String, now: Date = .now) -> Bool {
        guard let lots = Int(lotsText.trimmingCharacters(in: .whitespaces)), lots >= 1, lots <= trade.remainingLots else {
            errorMessage = String(localized: "error_exit_lots")
            return false
        }
        let blank = exitPriceText.trimmingCharacters(in: .whitespaces).isEmpty
        let exit = parseDecimal(exitPriceText)
        if !blank && exit == nil {
            errorMessage = String(localized: "error_enter_exit_price")
            return false
        }
        return perform { try TradeJournal.exit(store, trade: trade, lots: lots, exitPrice: exit, now: now) }
    }

    /// Kept for the old call sites: close every held lot at a typed exit price.
    @discardableResult
    public func close(_ trade: TradeEntity, exitPriceText: String, now: Date = .now) -> Bool {
        guard parseDecimal(exitPriceText) != nil else {
            errorMessage = String(localized: "error_enter_exit_price")
            return false
        }
        return changeStatus(trade, to: .closed, exitPriceText: exitPriceText, now: now)
    }

    /// Mark the stop of a trade in progress as moved to the entry ("В безубыток") or undo it.
    public func setBreakeven(_ trade: TradeEntity, _ value: Bool) {
        perform { trade.stopAtBreakeven = value; try store.save() }
    }

    /// Hide a trade from the planning sums (it still shows, dimmed) or show it again.
    public func setHidden(_ trade: TradeEntity, _ value: Bool) {
        perform { trade.isHidden = value; try store.save() }
    }

    public func delete(_ trade: TradeEntity) {
        do {
            try store.delete(trade)
            reload()
        } catch {
            errorMessage = String(localized: "error_delete_trade")
        }
    }

    @discardableResult
    private func perform(_ action: () throws -> Void) -> Bool {
        do {
            try action()
            errorMessage = nil
            reload()
            return true
        } catch {
            errorMessage = String(localized: "error_close_trade")
            return false
        }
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
