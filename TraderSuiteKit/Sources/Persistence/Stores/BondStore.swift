import Foundation
import SwiftData
import Core

/// CRUD access to tracked bonds, plus the cached payment schedule.
@MainActor
public struct BondStore {
    private let context: ModelContext

    public init(context: ModelContext) {
        self.context = context
    }

    /// Sort by the user's explicit order, then newest first as a tiebreaker.
    private static let order: [SortDescriptor<BondEntity>] = [
        SortDescriptor(\.sortOrder, order: .forward),
        SortDescriptor(\.createdAt, order: .reverse),
    ]

    public func all() throws -> [BondEntity] {
        try context.fetch(FetchDescriptor<BondEntity>(sortBy: Self.order))
    }

    public func bonds(forExchange exchangeIDRaw: String) throws -> [BondEntity] {
        let descriptor = FetchDescriptor<BondEntity>(
            predicate: #Predicate { $0.exchangeIDRaw == exchangeIDRaw },
            sortBy: Self.order
        )
        return try context.fetch(descriptor)
    }

    /// The watch list of the bonds tab.
    public func favorites(forExchange exchangeIDRaw: String) throws -> [BondEntity] {
        let descriptor = FetchDescriptor<BondEntity>(
            predicate: #Predicate { $0.exchangeIDRaw == exchangeIDRaw && $0.isFavorite },
            sortBy: Self.order
        )
        return try context.fetch(descriptor)
    }

    /// The portfolio: bonds with an actual position.
    public func holdings(forExchange exchangeIDRaw: String) throws -> [BondEntity] {
        let descriptor = FetchDescriptor<BondEntity>(
            predicate: #Predicate { $0.exchangeIDRaw == exchangeIDRaw && $0.quantityHeld > 0 },
            sortBy: Self.order
        )
        return try context.fetch(descriptor)
    }

    public func bond(symbol: String, exchangeIDRaw: String) throws -> BondEntity? {
        var descriptor = FetchDescriptor<BondEntity>(
            predicate: #Predicate {
                $0.exchangeIDRaw == exchangeIDRaw && $0.symbol == symbol
            }
        )
        descriptor.fetchLimit = 1
        return try context.fetch(descriptor).first
    }

    /// Add a bond, or refresh the snapshot fields of the existing entry.
    /// De-duplication is per (exchange, symbol) — done here rather than with a
    /// `.unique` constraint, which would break CloudKit-safety.
    @discardableResult
    public func add(
        exchangeIDRaw: String,
        symbol: String,
        isin: String,
        displayName: String,
        currencyCode: String,
        faceValue: Decimal,
        couponValue: Decimal?,
        couponPercent: Decimal?,
        couponPeriodDays: Int,
        nextCouponDate: Date?,
        maturityDate: Date?,
        offerDate: Date?,
        buybackPrice: Decimal?,
        accruedInterest: Decimal?,
        listingLevel: Int = 0,
        categoryRaw: String = "",
        isFavorite: Bool = true,
        now: Date = .now
    ) throws -> BondEntity {
        // Re-adding refreshes the snapshot only — the existing row keeps its
        // roles (favorite flag, held quantity) untouched.
        if let existing = try bond(symbol: symbol, exchangeIDRaw: exchangeIDRaw) {
            existing.isin = isin
            existing.displayName = displayName
            existing.currencyCode = currencyCode
            existing.faceValue = faceValue
            existing.couponValue = couponValue
            existing.couponPercent = couponPercent
            existing.couponPeriodDays = couponPeriodDays
            existing.nextCouponDate = nextCouponDate
            existing.maturityDate = maturityDate
            existing.offerDate = offerDate
            existing.buybackPrice = buybackPrice
            existing.accruedInterest = accruedInterest
            existing.listingLevel = listingLevel
            existing.categoryRaw = categoryRaw
            existing.snapshotUpdatedAt = now
            try context.save()
            return existing
        }
        let bond = BondEntity(
            exchangeIDRaw: exchangeIDRaw,
            symbol: symbol,
            isin: isin,
            displayName: displayName,
            currencyCode: currencyCode,
            faceValue: faceValue,
            couponValue: couponValue,
            couponPercent: couponPercent,
            couponPeriodDays: couponPeriodDays,
            nextCouponDate: nextCouponDate,
            maturityDate: maturityDate,
            offerDate: offerDate,
            buybackPrice: buybackPrice,
            accruedInterest: accruedInterest,
            listingLevel: listingLevel,
            categoryRaw: categoryRaw,
            isFavorite: isFavorite,
            snapshotUpdatedAt: now,
            createdAt: now
        )
        context.insert(bond)
        try context.save()
        return bond
    }

    /// Cache a freshly fetched payment schedule on the entity.
    public func saveCashFlows(
        _ bond: BondEntity,
        flows: [BondCashFlow],
        hasUndeterminedCoupons: Bool = false,
        updatedAt: Date = .now
    ) throws {
        bond.setCashFlows(flows)
        bond.hasUndeterminedCoupons = hasUndeterminedCoupons
        bond.flowsUpdatedAt = updatedAt
        try context.save()
    }

    /// Persist how many of this bond the user holds (portfolio input).
    /// Clamped to zero — a negative holding is meaningless here.
    public func setQuantity(_ bond: BondEntity, quantity: Int) throws {
        bond.quantityHeld = max(0, quantity)
        try context.save()
    }

    /// Persist what the user paid per bond. Clamped to zero.
    public func setPurchasePrice(_ bond: BondEntity, price: Decimal) throws {
        bond.purchasePricePerBond = max(0, price)
        try context.save()
    }

    public func setFavorite(_ bond: BondEntity, _ isFavorite: Bool) throws {
        bond.isFavorite = isFavorite
        try context.save()
    }

    /// Remove from the watch list honoring the roles: an entity with an open
    /// position only loses its flag; one without any role is deleted.
    public func removeFromFavorites(_ bond: BondEntity) throws {
        if bond.quantityHeld > 0 {
            bond.isFavorite = false
            try context.save()
        } else {
            try delete(bond)
        }
    }

    /// Delete rows that hold no role — not favorites and without a position.
    /// Called on portfolio reloads instead of eagerly on every quantity edit,
    /// so clearing a field to retype a number doesn't destroy the row.
    public func purgeOrphans(exchangeIDRaw: String) throws {
        let descriptor = FetchDescriptor<BondEntity>(
            predicate: #Predicate {
                $0.exchangeIDRaw == exchangeIDRaw && !$0.isFavorite && $0.quantityHeld == 0
            }
        )
        let orphans = try context.fetch(descriptor)
        guard !orphans.isEmpty else { return }
        for orphan in orphans {
            context.delete(orphan)
        }
        try context.save()
    }

    /// Persist an explicit ordering after a drag-to-reorder (see `WatchlistStore`).
    public func reorder(_ ordered: [BondEntity]) throws {
        for (index, entity) in ordered.enumerated() {
            entity.sortOrder = index
        }
        try context.save()
    }

    public func delete(_ bond: BondEntity) throws {
        context.delete(bond)
        try context.save()
    }
}

// MARK: - Cash-flow schedule serialization

/// JSON shape for one cached payment. Amounts travel as canonical Decimal
/// strings because the stored-`Decimal` round trip is lossy.
private struct BondCashFlowDTO: Codable {
    var date: Date
    var amount: String
    var kind: String
}

public extension BondEntity {
    /// Decode the cached payment schedule. Empty when never fetched.
    func cashFlows() -> [BondCashFlow] {
        guard !cashFlowsJSON.isEmpty,
              let dtos = try? JSONDecoder().decode([BondCashFlowDTO].self, from: cashFlowsJSON) else {
            return []
        }
        return dtos.compactMap { dto in
            guard let amount = Decimal(string: dto.amount) else { return nil }
            let kind: BondCashFlow.Kind = dto.kind == "principal" ? .principal : .coupon
            return BondCashFlow(date: dto.date, amount: amount, kind: kind)
        }
    }

    /// Encode a payment schedule into the entity (call through
    /// `BondStore.saveCashFlows` so the change is persisted).
    func setCashFlows(_ flows: [BondCashFlow]) {
        let dtos = flows.map { flow in
            BondCashFlowDTO(
                date: flow.date,
                amount: NSDecimalNumber(decimal: flow.amount).stringValue,
                kind: flow.kind == .principal ? "principal" : "coupon"
            )
        }
        cashFlowsJSON = (try? JSONEncoder().encode(dtos)) ?? Data()
    }
}
