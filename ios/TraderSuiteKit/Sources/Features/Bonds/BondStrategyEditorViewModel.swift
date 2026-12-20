import Foundation
import Observation
import Core
import ExchangeKit
import Persistence

// MARK: - Kinds & payload

/// Bucket strategies for a bond portfolio (the ladder is separate — it keeps
/// its own entity and editor). Each kind arranges bonds into BUCKETS with a
/// budget share and a maturity filter:
/// - bullet:  ONE bucket around a target date (saving toward a goal);
/// - barbell: a short bucket + a long bucket, the middle skipped;
/// - income:  ONE unconstrained bucket picked so coupons land every month.
enum BondStrategyKind: String, CaseIterable {
    case bullet
    case barbell
    case income

    var titleKey: String.LocalizationValue {
        switch self {
        case .bullet:  "strategy_bullet_title"
        case .barbell: "strategy_barbell_title"
        case .income:  "strategy_income_title"
        }
    }

    var icon: String {
        switch self {
        case .bullet:  "scope"
        case .barbell: "dumbbell"
        case .income:  "calendar.badge.clock"
        }
    }
}

/// The feature-owned shape of `BondStrategyEntity.payloadJSON`: the buckets
/// (reusing the ladder's `RungBond`) plus kind-specific parameters. All
/// optional so payloads survive schema growth.
struct BondStrategyPayload: Codable, Equatable {
    var buckets: [[RungBond]] = []
    // Bullet
    var targetDate: Date?
    var windowMonths: Int?
    // Barbell
    var shortSharePercent: Int?
    var shortMaxYears: Int?
    var longMinYears: Int?
}

extension BondStrategyEntity {
    var kind: BondStrategyKind? { BondStrategyKind(rawValue: kindRaw) }

    func decodedPayload() -> BondStrategyPayload {
        (try? JSONDecoder().decode(BondStrategyPayload.self, from: payloadJSON))
            ?? BondStrategyPayload()
    }

    /// Every bond symbol seated in any bucket — these cache rows must survive
    /// orphan purges even before the strategy is applied to the portfolio.
    var bucketSymbols: Set<String> {
        Set(decodedPayload().buckets.flatMap { $0.map(\.symbol) })
    }
}

// MARK: - Editor

/// Drives one bucket strategy of a portfolio: kind parameters, the buckets
/// with their bonds, the picker's candidate filter and the allocation. Like
/// the ladder, the strategy is a DRAFT — editing never touches the portfolio
/// until "apply". Every mutation persists into the entity immediately.
@MainActor
@Observable
public final class BondStrategyEditorViewModel {
    private let store: BondStrategyStore
    private let portfolioStore: PortfolioStore
    private let bondStore: BondStore
    private let registry: ExchangeRegistry
    public let entity: BondStrategyEntity
    public let exchange: ExchangeID
    private let now: () -> Date

    public var budgetText: String
    private(set) var payload: BondStrategyPayload
    public var errorMessage: String?

    /// Full market list for the picker/auto-fill, fetched once.
    private var marketList: [BondSummary]?
    public private(set) var isLoadingMarket = false

    var kind: BondStrategyKind { entity.kind ?? .bullet }

    public init(
        entity: BondStrategyEntity,
        store: BondStrategyStore,
        portfolioStore: PortfolioStore,
        bondStore: BondStore,
        registry: ExchangeRegistry,
        now: @escaping () -> Date = { .now }
    ) {
        self.entity = entity
        self.store = store
        self.portfolioStore = portfolioStore
        self.bondStore = bondStore
        self.registry = registry
        self.now = now
        self.exchange = ExchangeID(rawValue: entity.exchangeIDRaw) ?? .moex
        self.budgetText = entity.budget > 0
            ? NSDecimalNumber(decimal: entity.budget).stringValue
            : ""
        var decoded = entity.decodedPayload()
        Self.normalize(&decoded, kind: entity.kind ?? .bullet, now: now())
        self.payload = decoded
    }

    /// Defaults for missing parameters and the right bucket count.
    private static func normalize(_ payload: inout BondStrategyPayload, kind: BondStrategyKind, now: Date) {
        switch kind {
        case .bullet:
            if payload.targetDate == nil {
                payload.targetDate = LadderGrid.calendar.date(byAdding: .year, value: 3, to: now)
            }
            if payload.windowMonths == nil { payload.windowMonths = 6 }
            payload.buckets = Self.resized(payload.buckets, to: 1)
        case .barbell:
            if payload.shortSharePercent == nil { payload.shortSharePercent = 50 }
            if payload.shortMaxYears == nil { payload.shortMaxYears = 3 }
            if payload.longMinYears == nil { payload.longMinYears = 10 }
            payload.buckets = Self.resized(payload.buckets, to: 2)
        case .income:
            payload.buckets = Self.resized(payload.buckets, to: 1)
        }
    }

    private static func resized(_ buckets: [[RungBond]], to count: Int) -> [[RungBond]] {
        var result = buckets
        if result.count < count {
            result.append(contentsOf: [[RungBond]](repeating: [], count: count - result.count))
        } else if result.count > count {
            result = Array(result.prefix(count))
        }
        return result
    }

    // MARK: Buckets

    /// The maturity window a bucket accepts, for seeding and the picker.
    /// nil bound = unbounded.
    struct BucketWindow {
        var from: Date?
        var to: Date?

        func contains(_ date: Date?) -> Bool {
            guard let date else { return false }
            if let from, date < from { return false }
            if let to, date > to { return false }
            return true
        }
    }

    var bucketCount: Int { payload.buckets.count }

    func bonds(inBucket index: Int) -> [RungBond] {
        payload.buckets.indices.contains(index) ? payload.buckets[index] : []
    }

    /// Budget share of a bucket (fractions summing to 1).
    func share(ofBucket index: Int) -> Decimal {
        switch kind {
        case .bullet, .income:
            return 1
        case .barbell:
            let short = Decimal(payload.shortSharePercent ?? 50) / 100
            return index == 0 ? short : 1 - short
        }
    }

    func window(ofBucket index: Int) -> BucketWindow {
        let reference = now()
        let calendar = LadderGrid.calendar
        switch kind {
        case .bullet:
            let target = payload.targetDate ?? reference
            let months = payload.windowMonths ?? 6
            return BucketWindow(
                from: calendar.date(byAdding: .month, value: -months, to: target),
                to: calendar.date(byAdding: .month, value: months, to: target)
            )
        case .barbell:
            if index == 0 {
                return BucketWindow(
                    from: nil,
                    to: calendar.date(byAdding: .year, value: payload.shortMaxYears ?? 3, to: reference)
                )
            }
            return BucketWindow(
                from: calendar.date(byAdding: .year, value: payload.longMinYears ?? 10, to: reference),
                to: nil
            )
        case .income:
            return BucketWindow(from: nil, to: nil)
        }
    }

    // MARK: Parameter mutations (all persisted immediately)

    public func setBudget(_ text: String) {
        budgetText = text
        entity.budget = parseDecimal(text).map { max(0, $0) } ?? 0
        persist()
    }

    func setTargetDate(_ date: Date) {
        payload.targetDate = date
        persist()
    }

    func setWindowMonths(_ months: Int) {
        payload.windowMonths = max(1, min(24, months))
        persist()
    }

    func setShortShare(_ percent: Int) {
        payload.shortSharePercent = max(10, min(90, percent))
        persist()
    }

    func setShortMaxYears(_ years: Int) {
        payload.shortMaxYears = max(1, min(10, years))
        persist()
    }

    func setLongMinYears(_ years: Int) {
        payload.longMinYears = max(payload.shortMaxYears ?? 3, min(30, years))
        persist()
    }

    // MARK: Bond mutations

    func addBond(_ summary: BondSummary, toBucket index: Int) {
        guard payload.buckets.indices.contains(index) else { return }
        guard !payload.buckets[index].contains(where: { $0.symbol == summary.symbol }) else { return }
        let seed = summary.strategySeedBondPrice
        payload.buckets[index].append(RungBond(
            symbol: summary.symbol,
            displayName: summary.displayName,
            maturityDate: summary.maturityDate,
            priceString: seed.priceString,
            isPriceFallback: seed.isFallback ? true : nil
        ))
        ensureCacheRow(summary)
        persist()
    }

    func removeBond(at bondIndex: Int, inBucket bucketIndex: Int) {
        guard payload.buckets.indices.contains(bucketIndex),
              payload.buckets[bucketIndex].indices.contains(bondIndex) else { return }
        payload.buckets[bucketIndex].remove(at: bondIndex)
        persist()
    }

    func setPrice(_ text: String, bondIndex: Int, bucketIndex: Int) {
        guard payload.buckets.indices.contains(bucketIndex),
              payload.buckets[bucketIndex].indices.contains(bondIndex) else { return }
        payload.buckets[bucketIndex][bondIndex].priceString = text
        // The user typed their own price — the fallback warning is stale.
        payload.buckets[bucketIndex][bondIndex].isPriceFallback = nil
        persist()
    }

    /// True when the bucket holds a bond still carrying the face-value
    /// fallback price (market price failed to load) — its section footer
    /// shows a warning.
    func hasFallbackPrices(inBucket index: Int) -> Bool {
        bonds(inBucket: index).contains { $0.isPriceFallback == true }
    }

    /// The cache row makes the bond's schedule fetchable once the strategy is
    /// applied (holding-only: NOT a favorite) — the ladder's rule.
    private func ensureCacheRow(_ summary: BondSummary) {
        if (try? bondStore.bond(
            symbol: summary.symbol, exchangeIDRaw: exchange.rawValue
        )) == nil {
            _ = try? bondStore.add(
                exchangeIDRaw: exchange.rawValue,
                symbol: summary.symbol,
                isin: summary.isin ?? "",
                displayName: summary.displayName,
                currencyCode: summary.currencyCode,
                faceValue: summary.faceValue,
                couponValue: summary.couponValue,
                couponPercent: summary.couponPercent,
                couponPeriodDays: summary.couponPeriodDays ?? 0,
                nextCouponDate: summary.nextCouponDate,
                maturityDate: summary.maturityDate,
                offerDate: summary.offerDate,
                buybackPrice: summary.buybackPrice,
                accruedInterest: summary.accruedInterest,
                listingLevel: summary.listingLevel ?? 0,
                categoryRaw: summary.category?.rawValue ?? "",
                couponTypeRaw: summary.couponType?.rawValue,
                isFavorite: false
            )
        }
    }

    // MARK: Seeding & reset

    /// Seed buckets from the portfolio's current positions: each position
    /// lands in the first bucket whose maturity window accepts it.
    static func seededBuckets(
        kind: BondStrategyKind,
        payload: BondStrategyPayload,
        positions: [BondPositionEntity],
        bondStore: BondStore,
        exchange: ExchangeID,
        windows: [BucketWindow]
    ) -> [[RungBond]] {
        var buckets = [[RungBond]](repeating: [], count: windows.count)
        var seen: Set<String> = []
        for position in positions where position.quantity > 0 {
            guard seen.insert(position.symbol).inserted,
                  let bond = try? bondStore.bond(
                      symbol: position.symbol, exchangeIDRaw: exchange.rawValue
                  ) else { continue }
            let maturity = bond.maturityDate
            // The income strategy takes everything; the others filter.
            guard let bucket = windows.firstIndex(where: { window in
                kind == .income || window.contains(maturity)
            }) else { continue }
            let price = position.purchasePricePerBond > 0
                ? position.purchasePricePerBond
                : bond.faceValue
            buckets[bucket].append(RungBond(
                symbol: position.symbol,
                displayName: position.displayName,
                maturityDate: maturity,
                priceString: NSDecimalNumber(decimal: price).stringValue
            ))
        }
        return buckets
    }

    /// "Сбросить состояние": re-seed the buckets from the portfolio's CURRENT
    /// positions, discarding the draft's edits. Parameters stay.
    public func resetToPortfolio() {
        guard let portfolioID = entity.portfolioID else { return }
        let positions = (try? portfolioStore.positions(in: portfolioID)) ?? []
        payload.buckets = Self.seededBuckets(
            kind: kind,
            payload: payload,
            positions: positions,
            bondStore: bondStore,
            exchange: exchange,
            windows: (0..<bucketCount).map { window(ofBucket: $0) }
        )
        persist()
    }

    /// Portfolio positions seated in no bucket — the user must SEE what the
    /// plan leaves out (the ladder's rule).
    public var unassignedPositions: [BondPositionEntity] {
        guard let portfolioID = entity.portfolioID else { return [] }
        let seated = Set(payload.buckets.flatMap { $0.map(\.symbol) })
        let positions = (try? portfolioStore.positions(in: portfolioID)) ?? []
        return positions.filter { $0.quantity > 0 && !seated.contains($0.symbol) }
    }

    public var emptyBucketCount: Int {
        payload.buckets.filter(\.isEmpty).count
    }

    // MARK: Income coverage

    /// Months (1...12) the seated bonds pay coupons in — the income
    /// strategy's core readout. Coupon months derive from the bond cache
    /// (next coupon + period), no schedules needed.
    var coveredMonths: Set<Int> {
        BondIncome.coverage(of: incomeCandidates(from: payload.buckets.flatMap { $0 }))
    }

    private func incomeCandidates(from bonds: [RungBond]) -> [BondIncome.Candidate] {
        bonds.compactMap { bond in
            guard let cached = try? bondStore.bond(
                symbol: bond.symbol, exchangeIDRaw: exchange.rawValue
            ), let nextCoupon = cached.nextCouponDate, cached.couponPeriodDays > 0 else {
                return nil
            }
            return BondIncome.Candidate(
                symbol: bond.symbol,
                months: BondIncome.couponMonths(
                    nextCoupon: nextCoupon,
                    couponPeriodDays: cached.couponPeriodDays,
                    calendar: LadderGrid.calendar
                )
            )
        }
    }

    /// "Подобрать автоматически": greedily add market bonds until every month
    /// is covered. Existing picks stay; returns false when the market list is
    /// unavailable.
    @discardableResult
    public func autoFillIncome() async -> Bool {
        guard kind == .income else { return false }
        let list = await loadMarketList()
        guard !list.isEmpty else { return false }

        let seated = Set(payload.buckets.flatMap { $0.map(\.symbol) })
        var candidates: [BondIncome.Candidate] = []
        var summariesBySymbol: [String: BondSummary] = [:]
        for summary in list where !seated.contains(summary.symbol) {
            guard let nextCoupon = summary.nextCouponDate,
                  let period = summary.couponPeriodDays, period > 0 else { continue }
            candidates.append(BondIncome.Candidate(
                symbol: summary.symbol,
                months: BondIncome.couponMonths(
                    nextCoupon: nextCoupon,
                    couponPeriodDays: period,
                    calendar: LadderGrid.calendar
                )
            ))
            summariesBySymbol[summary.symbol] = summary
        }

        // Cover only what the current picks leave open.
        let already = coveredMonths
        let picked = BondIncome.greedyCover(candidates: candidates.map {
            BondIncome.Candidate(symbol: $0.symbol, months: $0.months.subtracting(already))
        })
        for pick in picked {
            if let summary = summariesBySymbol[pick.symbol] {
                addBond(summary, toBucket: 0)
            }
        }
        return true
    }

    // MARK: Apply / delete

    /// "Применить к портфелю": replace the portfolio's positions with the
    /// strategy's allocation (the ladder's semantics — see
    /// `LadderEditorViewModel.applyToPortfolio`).
    @discardableResult
    public func applyToPortfolio(keepingUnassigned: Bool = false) -> Bool {
        guard let portfolioID = entity.portfolioID, let output else { return false }
        let stamp = now()
        do {
            var seated: Set<String> = []
            for bucket in output.bucketAllocations {
                for entry in bucket.entries {
                    seated.insert(entry.bond.symbol)
                    if entry.quantity > 0 {
                        try portfolioStore.upsertPosition(
                            portfolioID: portfolioID,
                            exchangeIDRaw: exchange.rawValue,
                            symbol: entry.bond.symbol,
                            displayName: entry.bond.displayName,
                            quantity: entry.quantity,
                            price: entry.bond.price,
                            now: stamp
                        )
                    } else if let position = try portfolioStore.position(
                        symbol: entry.bond.symbol, portfolioID: portfolioID
                    ) {
                        try portfolioStore.deletePosition(position)
                    }
                }
            }
            if !keepingUnassigned {
                for position in try portfolioStore.positions(in: portfolioID)
                where !seated.contains(position.symbol) {
                    try portfolioStore.deletePosition(position)
                }
            }
            return true
        } catch {
            errorMessage = String(localized: "error_save_strategy")
            return false
        }
    }

    /// Remove the strategy. The positions stay; a strategy-managed portfolio
    /// converts to manual — without its strategy it would have no way to
    /// change its positions.
    @discardableResult
    public func deleteStrategy() -> Bool {
        do {
            try store.delete(entity)
            if let portfolioID = entity.portfolioID,
               let portfolio = try? portfolioStore.portfolio(id: portfolioID),
               portfolio.isStrategyManaged {
                try? portfolioStore.setStrategyManaged(portfolio, false)
            }
            return true
        } catch {
            errorMessage = String(localized: "error_save_strategy")
            return false
        }
    }

    private func persist() {
        entity.payloadJSON = (try? JSONEncoder().encode(payload)) ?? Data()
        entity.updatedAt = now()
        do {
            try store.saveChanges()
        } catch {
            errorMessage = String(localized: "error_save_strategy")
        }
    }

    // MARK: Picker

    /// Candidates for a bucket: maturity inside the bucket's window,
    /// optionally narrowed by a text query, earliest maturity first.
    public func candidates(forBucket index: Int, query: String) async -> [BondSummary] {
        let list = await loadMarketList()
        let window = window(ofBucket: index)
        let trimmed = query.trimmingCharacters(in: .whitespaces).lowercased()
        let seated = Set(bonds(inBucket: index).map(\.symbol))
        return list
            .filter { bond in
                guard !seated.contains(bond.symbol) else { return false }
                if kind != .income {
                    guard window.contains(bond.maturityDate) else { return false }
                }
                guard !trimmed.isEmpty else { return true }
                return bond.displayName.lowercased().contains(trimmed)
                    || bond.symbol.lowercased().contains(trimmed)
                    || (bond.isin?.lowercased().contains(trimmed) ?? false)
            }
            .sorted { ($0.maturityDate ?? .distantFuture) < ($1.maturityDate ?? .distantFuture) }
    }

    private func loadMarketList() async -> [BondSummary] {
        if let marketList { return marketList }
        guard let provider = await registry.bondProvider(for: exchange) else {
            errorMessage = String(localized: "error_bonds_unavailable")
            return []
        }
        isLoadingMarket = true
        defer { isLoadingMarket = false }
        do {
            let list = try await provider.fetchBonds()
            marketList = list
            return list
        } catch {
            errorMessage = String(localized: "error_load_bonds")
            return []
        }
    }

    // MARK: Allocation

    struct BucketEntry {
        let bond: RungBond
        let quantity: Int
        let cost: Decimal
    }

    struct BucketAllocation {
        let index: Int
        let budget: Decimal
        let entries: [BucketEntry]
        let cost: Decimal
    }

    struct Output {
        let bucketAllocations: [BucketAllocation]
        let totalCost: Decimal
        let remainder: Decimal
    }

    /// nil until the budget parses, at least one bucket holds a bond, and
    /// every seated bond has a valid price. Each bucket gets its budget share
    /// (an empty bucket's share stays uninvested); within a bucket the share
    /// splits evenly across its bonds (the ladder's allocation rule).
    var output: Output? {
        guard let budget = parseDecimal(budgetText), budget > 0 else { return nil }
        guard payload.buckets.contains(where: { !$0.isEmpty }) else { return nil }

        var allocations: [BucketAllocation] = []
        var totalCost: Decimal = 0
        for (index, bucket) in payload.buckets.enumerated() {
            let bucketBudget = budget * share(ofBucket: index)
            guard !bucket.isEmpty else { continue }
            var unitCosts: [Decimal] = []
            for bond in bucket {
                guard let price = bond.price, price > 0 else { return nil }
                unitCosts.append(price)
            }
            guard let quantities = try? BondLadder.evenAllocation(
                budget: bucketBudget, unitCosts: unitCosts
            ) else { return nil }
            let entries = zip(bucket, zip(quantities, unitCosts)).map { bond, pair in
                BucketEntry(bond: bond, quantity: pair.0, cost: Decimal(pair.0) * pair.1)
            }
            let cost = entries.reduce(Decimal(0)) { $0 + $1.cost }
            totalCost += cost
            allocations.append(BucketAllocation(
                index: index, budget: bucketBudget, entries: entries, cost: cost
            ))
        }

        guard let budgetValue = parseDecimal(budgetText) else { return nil }
        return Output(
            bucketAllocations: allocations,
            totalCost: totalCost,
            remainder: budgetValue - totalCost
        )
    }
}

// MARK: - Factory

/// Creates a portfolio's bucket strategy (one per kind), seeded from its
/// positions — the `LadderStrategy.createLadder` counterpart.
@MainActor
enum BondBucketStrategyFactory {

    static func create(
        kind: BondStrategyKind,
        for portfolio: BondPortfolioEntity,
        strategyStore: BondStrategyStore,
        portfolioStore: PortfolioStore,
        bondStore: BondStore,
        now: Date = Date()
    ) -> BondStrategyEntity? {
        let exchange = ExchangeID(rawValue: portfolio.exchangeIDRaw) ?? .moex
        var payload = BondStrategyPayload()
        // Normalize defaults through a scratch entity-independent pass.
        switch kind {
        case .bullet:
            payload.targetDate = LadderGrid.calendar.date(byAdding: .year, value: 3, to: now)
            payload.windowMonths = 6
            payload.buckets = [[]]
        case .barbell:
            payload.shortSharePercent = 50
            payload.shortMaxYears = 3
            payload.longMinYears = 10
            payload.buckets = [[], []]
        case .income:
            payload.buckets = [[]]
        }

        let calendar = LadderGrid.calendar
        var windows: [BondStrategyEditorViewModel.BucketWindow] = []
        switch kind {
        case .bullet:
            let target = payload.targetDate ?? now
            windows = [.init(
                from: calendar.date(byAdding: .month, value: -(payload.windowMonths ?? 6), to: target),
                to: calendar.date(byAdding: .month, value: payload.windowMonths ?? 6, to: target)
            )]
        case .barbell:
            windows = [
                .init(from: nil, to: calendar.date(byAdding: .year, value: payload.shortMaxYears ?? 3, to: now)),
                .init(from: calendar.date(byAdding: .year, value: payload.longMinYears ?? 10, to: now), to: nil),
            ]
        case .income:
            windows = [.init(from: nil, to: nil)]
        }

        let positions = (try? portfolioStore.positions(in: portfolio.id)) ?? []
        payload.buckets = BondStrategyEditorViewModel.seededBuckets(
            kind: kind,
            payload: payload,
            positions: positions,
            bondStore: bondStore,
            exchange: exchange,
            windows: windows
        )

        return try? strategyStore.create(
            exchangeIDRaw: portfolio.exchangeIDRaw,
            portfolioID: portfolio.id,
            kindRaw: kind.rawValue,
            name: String(localized: kind.titleKey),
            payloadJSON: (try? JSONEncoder().encode(payload)) ?? Data(),
            now: now
        )
    }
}
