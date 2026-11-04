import Foundation
import SwiftData

/// CRUD access to saved bond-portfolio bucket strategies (bullet, barbell,
/// income). The payload (`payloadJSON`) is an opaque blob owned by `Features`
/// — this store never decodes it. One strategy per kind per portfolio.
@MainActor
public struct BondStrategyStore {
    private let context: ModelContext

    public init(context: ModelContext) {
        self.context = context
    }

    /// Every strategy built on one portfolio, oldest first (stable cell order).
    public func strategies(forPortfolio portfolioID: UUID) throws -> [BondStrategyEntity] {
        let id: UUID? = portfolioID
        return try context.fetch(FetchDescriptor<BondStrategyEntity>(
            predicate: #Predicate { $0.portfolioID == id },
            sortBy: [SortDescriptor(\.createdAt)]
        ))
    }

    /// Every bucket strategy on one exchange — the orphan purge must keep
    /// cache rows referenced by ANY portfolio's drafts.
    public func all(forExchange exchangeIDRaw: String) throws -> [BondStrategyEntity] {
        try context.fetch(FetchDescriptor<BondStrategyEntity>(
            predicate: #Predicate { $0.exchangeIDRaw == exchangeIDRaw }
        ))
    }

    /// The portfolio's strategy of one kind, if built.
    public func strategy(forPortfolio portfolioID: UUID, kindRaw: String) throws -> BondStrategyEntity? {
        let id: UUID? = portfolioID
        var descriptor = FetchDescriptor<BondStrategyEntity>(
            predicate: #Predicate { $0.portfolioID == id && $0.kindRaw == kindRaw }
        )
        descriptor.fetchLimit = 1
        return try context.fetch(descriptor).first
    }

    @discardableResult
    public func create(
        exchangeIDRaw: String,
        portfolioID: UUID?,
        kindRaw: String,
        name: String,
        budget: Decimal = 0,
        payloadJSON: Data = Data(),
        now: Date = .now
    ) throws -> BondStrategyEntity {
        let strategy = BondStrategyEntity(
            exchangeIDRaw: exchangeIDRaw,
            portfolioID: portfolioID,
            kindRaw: kindRaw,
            name: name,
            budget: budget,
            payloadJSON: payloadJSON,
            createdAt: now,
            updatedAt: now
        )
        context.insert(strategy)
        try context.save()
        return strategy
    }

    /// Persist in-place mutations (budget, payload) made by the editor.
    public func saveChanges() throws {
        try context.save()
    }

    public func delete(_ strategy: BondStrategyEntity) throws {
        context.delete(strategy)
        try context.save()
    }
}
