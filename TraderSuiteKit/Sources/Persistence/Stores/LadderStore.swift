import Foundation
import SwiftData

/// CRUD access to saved bond ladders. The rung payload (`rungsJSON`) is an
/// opaque blob owned by `Features` — this store never decodes it.
@MainActor
public struct LadderStore {
    private let context: ModelContext

    public init(context: ModelContext) {
        self.context = context
    }

    /// Newest first.
    public func all(forExchange exchangeIDRaw: String) throws -> [BondLadderEntity] {
        let descriptor = FetchDescriptor<BondLadderEntity>(
            predicate: #Predicate { $0.exchangeIDRaw == exchangeIDRaw },
            sortBy: [SortDescriptor(\.createdAt, order: .reverse)]
        )
        return try context.fetch(descriptor)
    }

    @discardableResult
    public func create(
        exchangeIDRaw: String,
        name: String,
        startDate: Date,
        stepMonths: Int,
        rungCount: Int,
        budget: Decimal = 0,
        rungsJSON: Data = Data(),
        now: Date = .now
    ) throws -> BondLadderEntity {
        let ladder = BondLadderEntity(
            exchangeIDRaw: exchangeIDRaw,
            name: name,
            budget: budget,
            startDate: startDate,
            stepMonths: stepMonths,
            rungCount: rungCount,
            rungsJSON: rungsJSON,
            createdAt: now
        )
        context.insert(ladder)
        try context.save()
        return ladder
    }

    /// Persist in-place mutations (budget, rung payload) made by the editor.
    public func saveChanges() throws {
        try context.save()
    }

    public func delete(_ ladder: BondLadderEntity) throws {
        context.delete(ladder)
        try context.save()
    }
}
