import Foundation
import SwiftData
import Core

/// CRUD access to the trade journal, backed by a SwiftData `ModelContext`.
///
/// `@MainActor` because `ModelContext` is not `Sendable`; view models on the
/// main actor own and drive the store. Exchange identity crosses the API as a
/// raw string (`ExchangeID.rawValue`) — `Persistence` does not depend on
/// `ExchangeKit`, so callers in `Features` do the bridging.
@MainActor
public struct TradeJournalStore {
    private let context: ModelContext

    public init(context: ModelContext) {
        self.context = context
    }

    /// All trades, newest first (open and closed alike).
    public func all() throws -> [TradeEntity] {
        try context.fetch(
            FetchDescriptor<TradeEntity>(
                sortBy: [SortDescriptor(\.openedAt, order: .reverse)]
            )
        )
    }

    /// Trades belonging to one exchange, newest first.
    public func trades(forExchange exchangeIDRaw: String) throws -> [TradeEntity] {
        let descriptor = FetchDescriptor<TradeEntity>(
            predicate: #Predicate { $0.exchangeIDRaw == exchangeIDRaw },
            sortBy: [SortDescriptor(\.openedAt, order: .reverse)]
        )
        return try context.fetch(descriptor)
    }

    /// An already-saved OPEN trade with the same plan — same contract, direction
    /// and prices. Used to prevent duplicate journal entries; closed trades don't
    /// count, so re-trading the same setup later can be journaled again.
    ///
    /// Matches on the stored `planKey`, NOT the price columns: Decimal comes back
    /// from the store with double precision, so a computed price (e.g. the
    /// averaging screen's weighted average entry) would never compare equal to
    /// its freshly recomputed value after an app restart.
    public func openTrade(
        exchangeIDRaw: String,
        symbol: String,
        directionRaw: String,
        entryPrice: Decimal,
        stopPrice: Decimal
    ) throws -> TradeEntity? {
        let key = TradeEntity.planKey(
            symbol: symbol, directionRaw: directionRaw,
            entryPrice: entryPrice, stopPrice: stopPrice
        )
        return try trades(forExchange: exchangeIDRaw).first { $0.isOpen && $0.planKey == key }
    }

    /// A not-yet-closed trade (planned or open) with the same plan within `depositID` — what a
    /// calculator shows as "in the journal" (web rule: matched by planKey among active trades). A nil
    /// `depositID` matches any deposit.
    public func activeTrade(
        exchangeIDRaw: String,
        symbol: String,
        directionRaw: String,
        entryPrice: Decimal,
        stopPrice: Decimal,
        depositID: UUID?
    ) throws -> TradeEntity? {
        let key = TradeEntity.planKey(
            symbol: symbol, directionRaw: directionRaw,
            entryPrice: entryPrice, stopPrice: stopPrice
        )
        return try trades(forExchange: exchangeIDRaw).first {
            $0.isActive && $0.planKey == key && (depositID == nil || $0.depositID == depositID)
        }
    }

    /// Insert a new open trade and persist it.
    @discardableResult
    public func add(
        exchangeIDRaw: String,
        family: String,
        symbol: String,
        depositID: UUID?,
        currencyCode: String,
        directionRaw: String,
        entryPrice: Decimal,
        stopPrice: Decimal,
        lots: Int,
        riskPercent: Decimal,
        plannedRisk: Decimal,
        minStep: Decimal,
        stepPrice: Decimal,
        commissionRoundTripPerLot: Decimal,
        initialMargin: Decimal = 0,
        takeProfits: [TakeProfitLevel] = [],
        status: TradeStatus = .open,
        now: Date = .now
    ) throws -> TradeEntity {
        let trade = TradeEntity(
            exchangeIDRaw: exchangeIDRaw,
            family: family,
            symbol: symbol,
            depositID: depositID,
            currencyCode: currencyCode,
            directionRaw: directionRaw,
            entryPrice: entryPrice,
            stopPrice: stopPrice,
            lots: lots,
            riskPercent: riskPercent,
            plannedRisk: plannedRisk,
            minStep: minStep,
            stepPrice: stepPrice,
            commissionRoundTripPerLot: commissionRoundTripPerLot,
            statusRaw: status.rawValue,
            openedAt: now
        )
        trade.initialMargin = initialMargin
        trade.takeProfits = takeProfits
        trade.planKey = TradeEntity.planKey(
            symbol: symbol, directionRaw: directionRaw,
            entryPrice: entryPrice, stopPrice: stopPrice
        )
        context.insert(trade)
        try context.save()
        return trade
    }

    /// Mark a trade closed with its exit price and the computed money result.
    /// The result is computed by the caller (`Core.TradePerformance`) — the store
    /// only persists it.
    public func close(
        _ trade: TradeEntity,
        exitPrice: Decimal,
        profit: Decimal,
        closedAt: Date = .now
    ) throws {
        trade.exitPrice = exitPrice
        trade.profit = profit
        trade.closedAt = closedAt
        trade.status = .closed
        try context.save()
    }

    /// Move a planned trade to open ("В работе"), restamping `openedAt`.
    public func markOpen(_ trade: TradeEntity, now: Date = .now) throws {
        trade.status = .open
        trade.openedAt = now
        try context.save()
    }

    /// Close a trade with no result (an exit price left blank): the stats skip it.
    public func closeWithoutResult(_ trade: TradeEntity, now: Date = .now) throws {
        trade.status = .closed
        trade.closedAt = now
        trade.exitPrice = nil
        trade.profit = nil
        try context.save()
    }

    /// Persist edits made to an already-inserted trade.
    public func save() throws {
        try context.save()
    }

    public func delete(_ trade: TradeEntity) throws {
        context.delete(trade)
        try context.save()
    }
}
