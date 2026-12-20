import Foundation
import SwiftData

/// CRUD access to bond portfolios and their positions.
@MainActor
public struct PortfolioStore {
    private let context: ModelContext

    public init(context: ModelContext) {
        self.context = context
    }

    // MARK: Portfolios

    /// Oldest first — the default portfolio stays on top.
    public func portfolios(forExchange exchangeIDRaw: String) throws -> [BondPortfolioEntity] {
        let descriptor = FetchDescriptor<BondPortfolioEntity>(
            predicate: #Predicate { $0.exchangeIDRaw == exchangeIDRaw },
            sortBy: [SortDescriptor(\.createdAt, order: .forward)]
        )
        return try context.fetch(descriptor)
    }

    /// The portfolio behind an id — strategy editors resolve their owner
    /// through this (they hold only `portfolioID`).
    public func portfolio(id: UUID) throws -> BondPortfolioEntity? {
        var descriptor = FetchDescriptor<BondPortfolioEntity>(
            predicate: #Predicate { $0.id == id }
        )
        descriptor.fetchLimit = 1
        return try context.fetch(descriptor).first
    }

    @discardableResult
    public func createPortfolio(
        name: String,
        exchangeIDRaw: String,
        isStrategyManaged: Bool = false,
        now: Date = .now
    ) throws -> BondPortfolioEntity {
        let portfolio = BondPortfolioEntity(
            exchangeIDRaw: exchangeIDRaw,
            name: name,
            isStrategyManaged: isStrategyManaged,
            createdAt: now
        )
        context.insert(portfolio)
        try context.save()
        return portfolio
    }

    public func rename(_ portfolio: BondPortfolioEntity, to name: String) throws {
        portfolio.name = name
        try context.save()
    }

    /// Flip the portfolio type. Deleting a strategy from a strategy-managed
    /// portfolio converts it to manual — otherwise it would be left with no
    /// way to change its positions.
    public func setStrategyManaged(_ portfolio: BondPortfolioEntity, _ managed: Bool) throws {
        portfolio.isStrategyManaged = managed
        try context.save()
    }

    /// A copy of the portfolio with all its positions. A strategy-managed
    /// portfolio is copied together with its strategy draft (the copy's only
    /// management surface); a manual one leaves the drafts behind.
    @discardableResult
    public func duplicatePortfolio(
        _ portfolio: BondPortfolioEntity,
        name: String,
        now: Date = .now
    ) throws -> BondPortfolioEntity {
        let copy = BondPortfolioEntity(
            exchangeIDRaw: portfolio.exchangeIDRaw,
            name: name,
            isStrategyManaged: portfolio.isStrategyManaged,
            createdAt: now
        )
        context.insert(copy)
        for position in try positions(in: portfolio.id) {
            context.insert(BondPositionEntity(
                portfolioID: copy.id,
                exchangeIDRaw: position.exchangeIDRaw,
                symbol: position.symbol,
                displayName: position.displayName,
                quantity: position.quantity,
                purchasePricePerBond: position.purchasePricePerBond,
                createdAt: now
            ))
        }
        if portfolio.isStrategyManaged {
            for ladder in try ladders(forPortfolio: portfolio.id) {
                context.insert(BondLadderEntity(
                    exchangeIDRaw: ladder.exchangeIDRaw,
                    portfolioID: copy.id,
                    name: ladder.name,
                    budget: ladder.budget,
                    startDate: ladder.startDate,
                    stepMonths: ladder.stepMonths,
                    rungCount: ladder.rungCount,
                    rungsJSON: ladder.rungsJSON,
                    createdAt: now
                ))
            }
            for strategy in try strategies(forPortfolio: portfolio.id) {
                context.insert(BondStrategyEntity(
                    exchangeIDRaw: strategy.exchangeIDRaw,
                    portfolioID: copy.id,
                    kindRaw: strategy.kindRaw,
                    name: strategy.name,
                    budget: strategy.budget,
                    payloadJSON: strategy.payloadJSON,
                    createdAt: now,
                    updatedAt: now
                ))
            }
        }
        try context.save()
        return copy
    }

    private func ladders(forPortfolio portfolioID: UUID) throws -> [BondLadderEntity] {
        let id: UUID? = portfolioID
        return try context.fetch(FetchDescriptor<BondLadderEntity>(
            predicate: #Predicate { $0.portfolioID == id }
        ))
    }

    private func strategies(forPortfolio portfolioID: UUID) throws -> [BondStrategyEntity] {
        let id: UUID? = portfolioID
        return try context.fetch(FetchDescriptor<BondStrategyEntity>(
            predicate: #Predicate { $0.portfolioID == id }
        ))
    }

    /// One-time repair for the manual/strategy split (2026-07-25): portfolios
    /// that already carry a strategy draft (a ladder or a bucket strategy)
    /// become strategy-managed, so the draft stays reachable — before the
    /// split any portfolio could hold one. Idempotent: portfolios without
    /// drafts are never touched, and deleting a strategy later converts the
    /// portfolio back to manual.
    @discardableResult
    public func migrateStrategyManagedIfNeeded(exchangeIDRaw: String) throws -> Bool {
        var changed = false
        for portfolio in try portfolios(forExchange: exchangeIDRaw)
        where !portfolio.isStrategyManaged {
            let hasDraft = try !ladders(forPortfolio: portfolio.id).isEmpty
                || !strategies(forPortfolio: portfolio.id).isEmpty
            if hasDraft {
                portfolio.isStrategyManaged = true
                changed = true
            }
        }
        if changed { try context.save() }
        return changed
    }

    /// Deletes the portfolio together with its positions and its strategies
    /// (the ladder and the bucket strategies).
    public func deletePortfolio(_ portfolio: BondPortfolioEntity) throws {
        for position in try positions(in: portfolio.id) {
            context.delete(position)
        }
        let portfolioID: UUID? = portfolio.id
        let ladders = try context.fetch(FetchDescriptor<BondLadderEntity>(
            predicate: #Predicate { $0.portfolioID == portfolioID }
        ))
        for ladder in ladders {
            context.delete(ladder)
        }
        let strategies = try context.fetch(FetchDescriptor<BondStrategyEntity>(
            predicate: #Predicate { $0.portfolioID == portfolioID }
        ))
        for strategy in strategies {
            context.delete(strategy)
        }
        context.delete(portfolio)
        try context.save()
    }

    // MARK: Positions

    /// Oldest first — stable row order while editing.
    public func positions(in portfolioID: UUID) throws -> [BondPositionEntity] {
        let descriptor = FetchDescriptor<BondPositionEntity>(
            predicate: #Predicate { $0.portfolioID == portfolioID },
            sortBy: [SortDescriptor(\.createdAt, order: .forward)]
        )
        return try context.fetch(descriptor)
    }

    public func allPositions(forExchange exchangeIDRaw: String) throws -> [BondPositionEntity] {
        let descriptor = FetchDescriptor<BondPositionEntity>(
            predicate: #Predicate { $0.exchangeIDRaw == exchangeIDRaw },
            sortBy: [SortDescriptor(\.createdAt, order: .forward)]
        )
        return try context.fetch(descriptor)
    }

    public func position(symbol: String, portfolioID: UUID) throws -> BondPositionEntity? {
        var descriptor = FetchDescriptor<BondPositionEntity>(
            predicate: #Predicate { $0.portfolioID == portfolioID && $0.symbol == symbol }
        )
        descriptor.fetchLimit = 1
        return try context.fetch(descriptor).first
    }

    /// Insert or update the (portfolio, symbol) position. A nil price keeps
    /// the stored one.
    @discardableResult
    public func upsertPosition(
        portfolioID: UUID,
        exchangeIDRaw: String,
        symbol: String,
        displayName: String,
        quantity: Int,
        price: Decimal? = nil,
        now: Date = .now
    ) throws -> BondPositionEntity {
        if let existing = try position(symbol: symbol, portfolioID: portfolioID) {
            existing.displayName = displayName
            existing.quantity = max(0, quantity)
            if let price { existing.purchasePricePerBond = max(0, price) }
            try context.save()
            return existing
        }
        let position = BondPositionEntity(
            portfolioID: portfolioID,
            exchangeIDRaw: exchangeIDRaw,
            symbol: symbol,
            displayName: displayName,
            quantity: max(0, quantity),
            purchasePricePerBond: max(0, price ?? 0),
            createdAt: now
        )
        context.insert(position)
        try context.save()
        return position
    }

    public func setQuantity(_ position: BondPositionEntity, quantity: Int) throws {
        position.quantity = max(0, quantity)
        try context.save()
    }

    public func setPrice(_ position: BondPositionEntity, price: Decimal) throws {
        position.purchasePricePerBond = max(0, price)
        try context.save()
    }

    /// When the position was bought (the tax's holding period); nil = the day it was added.
    public func setPurchaseDate(_ position: BondPositionEntity, date: Date?) throws {
        position.purchaseDate = date
        try context.save()
    }

    public func deletePosition(_ position: BondPositionEntity) throws {
        context.delete(position)
        try context.save()
    }

    /// Whether any portfolio holds this bond — the "don't delete the cache
    /// row" signal for favorites/orphan logic.
    public func hasPosition(symbol: String, exchangeIDRaw: String) throws -> Bool {
        var descriptor = FetchDescriptor<BondPositionEntity>(
            predicate: #Predicate {
                $0.exchangeIDRaw == exchangeIDRaw && $0.symbol == symbol && $0.quantity > 0
            }
        )
        descriptor.fetchLimit = 1
        return try !context.fetch(descriptor).isEmpty
    }

    /// Symbols referenced by any position (regardless of portfolio).
    public func positionSymbols(forExchange exchangeIDRaw: String) throws -> Set<String> {
        Set(try allPositions(forExchange: exchangeIDRaw).map(\.symbol))
    }

    // MARK: Legacy migration

    /// One-time move of pre-multi-portfolio holdings (quantity stored on
    /// `BondEntity`) into a default portfolio. Runs only while no portfolio
    /// exists; legacy fields are zeroed so it never runs twice.
    @discardableResult
    public func migrateLegacyHoldingsIfNeeded(
        exchangeIDRaw: String,
        defaultName: String,
        now: Date = .now
    ) throws -> Bool {
        guard try portfolios(forExchange: exchangeIDRaw).isEmpty else { return false }
        let legacy = try context.fetch(FetchDescriptor<BondEntity>(
            predicate: #Predicate { $0.exchangeIDRaw == exchangeIDRaw && $0.quantityHeld > 0 }
        ))
        guard !legacy.isEmpty else { return false }

        let portfolio = BondPortfolioEntity(
            exchangeIDRaw: exchangeIDRaw, name: defaultName, createdAt: now
        )
        context.insert(portfolio)
        for bond in legacy {
            context.insert(BondPositionEntity(
                portfolioID: portfolio.id,
                exchangeIDRaw: exchangeIDRaw,
                symbol: bond.symbol,
                displayName: bond.displayName,
                quantity: bond.quantityHeld,
                purchasePricePerBond: bond.purchasePricePerBond,
                createdAt: now
            ))
            bond.quantityHeld = 0
            bond.purchasePricePerBond = 0
        }
        try context.save()
        return true
    }
}
