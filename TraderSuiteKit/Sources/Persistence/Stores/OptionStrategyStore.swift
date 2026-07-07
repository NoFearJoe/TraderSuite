import Foundation
import SwiftData

/// CRUD access to saved option strategies. The leg payload (`legsJSON`) is an
/// opaque blob owned by `Features` — this store never decodes it.
@MainActor
public struct OptionStrategyStore {
    private let context: ModelContext

    public init(context: ModelContext) {
        self.context = context
    }

    /// Most recently edited first.
    public func all(forExchange exchangeIDRaw: String) throws -> [OptionStrategyEntity] {
        let descriptor = FetchDescriptor<OptionStrategyEntity>(
            predicate: #Predicate { $0.exchangeIDRaw == exchangeIDRaw },
            sortBy: [SortDescriptor(\.updatedAt, order: .reverse)]
        )
        return try context.fetch(descriptor)
    }

    @discardableResult
    public func create(
        exchangeIDRaw: String,
        underlyingFamily: String,
        name: String,
        legsJSON: Data = Data(),
        now: Date = .now
    ) throws -> OptionStrategyEntity {
        let strategy = OptionStrategyEntity(
            exchangeIDRaw: exchangeIDRaw,
            underlyingFamily: underlyingFamily,
            name: name,
            legsJSON: legsJSON,
            createdAt: now,
            updatedAt: now
        )
        context.insert(strategy)
        try context.save()
        return strategy
    }

    /// Persist in-place mutations (name, leg payload) made by the editor.
    public func saveChanges() throws {
        try context.save()
    }

    public func delete(_ strategy: OptionStrategyEntity) throws {
        context.delete(strategy)
        try context.save()
    }
}
