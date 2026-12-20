import Foundation
import Observation
import Core
import ExchangeKit
import Persistence

// MARK: - Portfolio list

/// Drives the portfolio list: saved portfolios, creation/removal, and the
/// one-time migration of pre-multi-portfolio holdings. SwiftUI-free for
/// unit testing.
@MainActor
@Observable
public final class PortfolioListViewModel {
    private let store: PortfolioStore
    /// For the rows' strategy-name subtitle; nil-tolerant so tests that don't
    /// care about strategies can skip them.
    private let ladderStore: LadderStore?
    private let strategyStore: BondStrategyStore?
    public let exchange: ExchangeID

    public private(set) var portfolios: [BondPortfolioEntity] = []
    public var errorMessage: String?

    public init(
        store: PortfolioStore,
        exchange: ExchangeID = .moex,
        ladderStore: LadderStore? = nil,
        strategyStore: BondStrategyStore? = nil
    ) {
        self.store = store
        self.ladderStore = ladderStore
        self.strategyStore = strategyStore
        self.exchange = exchange
        // Positions used to live on BondEntity — move them into a default
        // portfolio once.
        _ = try? store.migrateLegacyHoldingsIfNeeded(
            exchangeIDRaw: exchange.rawValue,
            defaultName: String(localized: "portfolio_default_name")
        )
        // Pre-split portfolios that carry a strategy draft become
        // strategy-managed, so the draft stays reachable.
        _ = try? store.migrateStrategyManagedIfNeeded(exchangeIDRaw: exchange.rawValue)
        reload()
    }

    public func reload() {
        do {
            portfolios = try store.portfolios(forExchange: exchange.rawValue)
        } catch {
            errorMessage = String(localized: "error_load_bonds")
        }
    }

    @discardableResult
    public func create(
        name: String,
        isStrategyManaged: Bool = false,
        now: Date = Date()
    ) -> BondPortfolioEntity? {
        let trimmed = name.trimmingCharacters(in: .whitespaces)
        let finalName = trimmed.isEmpty
            ? String(localized: "portfolio_default_name")
            : trimmed
        do {
            let portfolio = try store.createPortfolio(
                name: finalName,
                exchangeIDRaw: exchange.rawValue,
                isStrategyManaged: isStrategyManaged,
                now: now
            )
            reload()
            return portfolio
        } catch {
            errorMessage = String(localized: "error_save_portfolio")
            return nil
        }
    }

    public func delete(_ portfolio: BondPortfolioEntity) {
        do {
            try store.deletePortfolio(portfolio)
            reload()
        } catch {
            errorMessage = String(localized: "error_save_portfolio")
        }
    }

    /// The suggested name for a copy, prefilled into the naming alert.
    public func suggestedCopyName(_ portfolio: BondPortfolioEntity) -> String {
        String(format: String(localized: "portfolios_copy_name"), portfolio.name)
    }

    /// Copy the portfolio with its positions under a user-chosen name
    /// (blank falls back to the suggested one).
    @discardableResult
    public func duplicate(
        _ portfolio: BondPortfolioEntity,
        name: String,
        now: Date = Date()
    ) -> BondPortfolioEntity? {
        let trimmed = name.trimmingCharacters(in: .whitespaces)
        let finalName = trimmed.isEmpty ? suggestedCopyName(portfolio) : trimmed
        do {
            let copy = try store.duplicatePortfolio(portfolio, name: finalName, now: now)
            reload()
            return copy
        } catch {
            errorMessage = String(localized: "error_save_portfolio")
            return nil
        }
    }

    /// Positions count for the row subtitle.
    public func positionCount(_ portfolio: BondPortfolioEntity) -> Int {
        (try? store.positions(in: portfolio.id).count) ?? 0
    }

    /// The managing strategy's name for the row subtitle; nil for manual
    /// portfolios (they have no strategy by construction).
    public func strategyName(_ portfolio: BondPortfolioEntity) -> String? {
        guard portfolio.isStrategyManaged else { return nil }
        if let ladder = try? ladderStore?.ladder(forPortfolio: portfolio.id) {
            return ladder.name
        }
        return (try? strategyStore?.strategies(forPortfolio: portfolio.id))?.first?.name
    }

    /// Total invested (positions with a known price), for the row.
    public func totalCost(_ portfolio: BondPortfolioEntity) -> Decimal {
        let positions = (try? store.positions(in: portfolio.id)) ?? []
        return positions.reduce(0) { $0 + Decimal($1.quantity) * $1.purchasePricePerBond }
    }
}

// MARK: - Portfolio detail

/// Drives one portfolio: its positions and their combined payment calendar
/// built from the bonds' cached coupon schedules via `Core.BondLadder`.
@MainActor
@Observable
public final class BondPortfolioViewModel {
    private let store: PortfolioStore
    private let bondStore: BondStore
    private let ladderStore: LadderStore
    private let strategyStore: BondStrategyStore
    private let registry: ExchangeRegistry
    public let portfolio: BondPortfolioEntity
    public let exchange: ExchangeID

    /// A strategy-created portfolio changes only through its strategy: no
    /// manual add/remove, read-only position fields, the strategy widgets
    /// pinned on top.
    public var isManaged: Bool { portfolio.isStrategyManaged }

    /// The portfolio's ladder, if built (one per portfolio).
    public private(set) var ladder: BondLadderEntity?
    /// The portfolio's bucket strategies (bullet/barbell/income), if built.
    public private(set) var strategies: [BondStrategyEntity] = []

    /// The portfolio's strategy of one kind, if built.
    func strategy(of kind: BondStrategyKind) -> BondStrategyEntity? {
        strategies.first { $0.kindRaw == kind.rawValue }
    }

    /// Current positions (quantity > 0 survives reloads; 0 is cleaned up).
    public private(set) var positions: [BondPositionEntity] = []
    /// Per-symbol quantity field texts, mirroring the persisted positions.
    public var quantityTexts: [String: String] = [:]
    /// Per-symbol purchase-price field texts.
    public var priceTexts: [String: String] = [:]
    /// True while missing schedules are being fetched.
    public private(set) var isLoading = false
    public var errorMessage: String?

    public init(
        portfolio: BondPortfolioEntity,
        store: PortfolioStore,
        bondStore: BondStore,
        ladderStore: LadderStore,
        strategyStore: BondStrategyStore,
        registry: ExchangeRegistry
    ) {
        self.portfolio = portfolio
        self.store = store
        self.bondStore = bondStore
        self.ladderStore = ladderStore
        self.strategyStore = strategyStore
        self.registry = registry
        self.exchange = ExchangeID(rawValue: portfolio.exchangeIDRaw) ?? .moex
        reload()
    }

    public func reload() {
        do {
            ladder = try? ladderStore.ladder(forPortfolio: portfolio.id)
            strategies = (try? strategyStore.strategies(forPortfolio: portfolio.id)) ?? []
            // Positions cleared to zero leave now; cache rows nobody
            // references anymore go with them.
            for stale in try store.positions(in: portfolio.id) where stale.quantity == 0 {
                try? store.deletePosition(stale)
            }
            positions = try store.positions(in: portfolio.id)
            // Keep cache rows referenced by positions AND by any strategy
            // draft (ladder rungs, bucket strategies) — drafts hold bonds
            // before they are applied.
            var keep = (try? store.positionSymbols(forExchange: exchange.rawValue)) ?? []
            for ladder in (try? ladderStore.all(forExchange: exchange.rawValue)) ?? [] {
                keep.formUnion(ladder.rungSymbols)
            }
            for strategy in (try? strategyStore.all(forExchange: exchange.rawValue)) ?? [] {
                keep.formUnion(strategy.bucketSymbols)
            }
            try? bondStore.purgeOrphans(exchangeIDRaw: exchange.rawValue, keepingSymbols: keep)
            for position in positions {
                quantityTexts[position.symbol] = position.quantity > 0
                    ? String(position.quantity) : ""
                priceTexts[position.symbol] = position.purchasePricePerBond > 0
                    ? NSDecimalNumber(decimal: position.purchasePricePerBond).stringValue
                    : ""
            }
        } catch {
            errorMessage = String(localized: "error_load_bonds")
        }
    }

    /// The cached reference row for a position (icon, category, schedule).
    public func cachedBond(_ symbol: String) -> BondEntity? {
        try? bondStore.bond(symbol: symbol, exchangeIDRaw: exchange.rawValue)
    }

    /// The suggested name for a copy, prefilled into the naming alert.
    public var suggestedCopyName: String {
        String(format: String(localized: "portfolios_copy_name"), portfolio.name)
    }

    /// Portfolios on this exchange — the free-tier cap counts these.
    public var portfolioCount: Int {
        (try? store.portfolios(forExchange: exchange.rawValue).count) ?? 0
    }

    /// Copy THIS portfolio with its positions under a user-chosen name
    /// (blank falls back to the suggested one; the ladder stays here).
    /// Returns the copy's final name for the confirmation.
    public func duplicate(name: String, now: Date = Date()) -> String? {
        let trimmed = name.trimmingCharacters(in: .whitespaces)
        let finalName = trimmed.isEmpty ? suggestedCopyName : trimmed
        do {
            _ = try store.duplicatePortfolio(portfolio, name: finalName, now: now)
            return finalName
        } catch {
            errorMessage = String(localized: "error_save_portfolio")
            return nil
        }
    }

    /// Rename THIS portfolio; blank input is ignored.
    public func rename(to name: String) {
        let trimmed = name.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty else { return }
        do {
            try store.rename(portfolio, to: trimmed)
        } catch {
            errorMessage = String(localized: "error_save_portfolio")
        }
    }

    /// Delete THIS portfolio (cascades to its positions and strategy drafts —
    /// see `PortfolioStore.deletePortfolio`). The host pops the screen.
    @discardableResult
    public func deletePortfolio() -> Bool {
        do {
            try store.deletePortfolio(portfolio)
            return true
        } catch {
            errorMessage = String(localized: "error_save_portfolio")
            return false
        }
    }

    // MARK: Field edits

    public func setQuantityText(_ text: String, for symbol: String) {
        quantityTexts[symbol] = text
        guard let position = positions.first(where: { $0.symbol == symbol }) else { return }
        let quantity = parseDecimal(text)
            .map { max(0, NSDecimalNumber(decimal: $0).intValue) } ?? 0
        try? store.setQuantity(position, quantity: quantity)
    }

    public func setPriceText(_ text: String, for symbol: String) {
        priceTexts[symbol] = text
        guard let position = positions.first(where: { $0.symbol == symbol }) else { return }
        let price = parseDecimal(text).map { max(0, $0) } ?? 0
        try? store.setPrice(position, price: price)
    }

    /// quantity × purchase price; 0 while the price is not entered.
    public func positionCost(_ position: BondPositionEntity) -> Decimal {
        Decimal(position.quantity) * position.purchasePricePerBond
    }

    /// Total invested across positions with a known price.
    public func totalCost() -> Decimal {
        positions.reduce(0) { $0 + positionCost($1) }
    }

    // MARK: Add / remove positions

    public func isHeld(symbol: String) -> Bool {
        positions.contains { $0.symbol == symbol }
    }

    /// Add a position from search with an explicit quantity and an optional
    /// purchase price. The bond's cache row is created holding-only when the
    /// store doesn't know it yet (NOT a favorite — the roles stay independent).
    @discardableResult
    public func addPosition(
        _ summary: BondSummary,
        quantity: Int,
        price: Decimal? = nil,
        now: Date = Date()
    ) -> Bool {
        guard quantity > 0 else { return false }
        do {
            if (try? bondStore.bond(
                symbol: summary.symbol, exchangeIDRaw: exchange.rawValue
            )) == nil {
                try bondStore.add(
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
                    isFavorite: false,
                    now: now
                )
            }
            try store.upsertPosition(
                portfolioID: portfolio.id,
                exchangeIDRaw: exchange.rawValue,
                symbol: summary.symbol,
                displayName: summary.displayName,
                quantity: quantity,
                price: price,
                now: now
            )
            errorMessage = nil
            reload()
            return true
        } catch {
            errorMessage = String(localized: "error_add_bond")
            return false
        }
    }

    /// Clear a position; unreferenced cache rows are purged by the reload.
    public func removePosition(_ position: BondPositionEntity) {
        try? store.deletePosition(position)
        reload()
    }

    public func removePosition(symbol: String) {
        guard let position = positions.first(where: { $0.symbol == symbol }) else { return }
        removePosition(position)
    }

    // MARK: Search (add-to-portfolio flow)

    /// Bonds matching the current search query, by name.
    public private(set) var searchResults: [BondSummary] = []
    /// True while the exchange's bond list is being fetched.
    public private(set) var isSearchingList = false
    private var listCache: [BondSummary]?

    /// Filter the exchange's bonds by a free-text query (name, symbol or
    /// ISIN). Empty query clears the results. The list is fetched once.
    public func search(_ rawQuery: String) async {
        let query = rawQuery.trimmingCharacters(in: .whitespaces).lowercased()
        guard !query.isEmpty else {
            searchResults = []
            return
        }
        let all = await bondList()
        searchResults = all
            .filter {
                $0.displayName.lowercased().contains(query)
                    || $0.symbol.lowercased().contains(query)
                    || ($0.isin?.lowercased().contains(query) ?? false)
            }
            .sorted {
                $0.displayName.localizedCaseInsensitiveCompare($1.displayName) == .orderedAscending
            }
    }

    private func bondList() async -> [BondSummary] {
        if let listCache { return listCache }
        guard let provider = await registry.bondProvider(for: exchange) else {
            errorMessage = String(localized: "error_bonds_unavailable")
            return []
        }
        isSearchingList = true
        defer { isSearchingList = false }
        do {
            let list = try await provider.fetchBonds()
            listCache = list
            return list
        } catch {
            errorMessage = String(localized: "error_load_bonds")
            return []
        }
    }

    // MARK: Schedules

    /// A position's schedule needs (re)fetching when it was never cached — or
    /// when the cache ran DRY: every cached payment is already in the past.
    /// That happens to living bonds whose coupons are set in batches (offer
    /// resets, floaters): ISS lists future coupons without values, so the
    /// cached schedule ends at the reset date and, once that date passes, the
    /// summary shows 0 while the bond still pays. A dry cache refetches at
    /// most once a day (`flowsUpdatedAt`) so genuinely matured bonds don't
    /// refetch on every open.
    private func needsScheduleFetch(_ position: BondPositionEntity, now: Date) -> Bool {
        guard let bond = cachedBond(position.symbol) else { return true }
        let flows = bond.cashFlows()
        if flows.isEmpty { return true }
        guard !flows.contains(where: { $0.date > now }) else { return false }
        guard let fetchedAt = bond.flowsUpdatedAt else { return true }
        return now.timeIntervalSince(fetchedAt) > 24 * 3_600
    }

    /// The calendar needs every position's schedule; fetch the missing ones
    /// (never cached, or cached but dry — see `needsScheduleFetch`).
    public func loadMissingSchedules(now: Date = Date()) async {
        let missing = positions.filter { needsScheduleFetch($0, now: now) }
        guard !missing.isEmpty else { return }
        guard let provider = await registry.bondProvider(for: exchange) else {
            errorMessage = String(localized: "error_bonds_unavailable")
            return
        }
        isLoading = true
        defer { isLoading = false }
        for position in missing {
            guard let bond = cachedBond(position.symbol) else { continue }
            do {
                let schedule = try await provider.fetchBondSchedule(symbol: position.symbol)
                try? bondStore.saveCashFlows(
                    bond,
                    flows: schedule.flows,
                    hasUndeterminedCoupons: schedule.hasUndeterminedCoupons,
                    updatedAt: now
                )
            } catch {
                // One bond without a schedule shouldn't block the others.
                errorMessage = String(localized: "error_load_schedule")
            }
        }
    }

    // MARK: Calendar

    /// Positions as `Core.BondHolding`s (quantity set and schedule cached).
    var holdings: [BondHolding] {
        positions.compactMap { position in
            guard position.quantity > 0 else { return nil }
            let flows = cachedBond(position.symbol)?.cashFlows() ?? []
            guard !flows.isEmpty else { return nil }
            return BondHolding(
                name: position.displayName,
                quantity: position.quantity,
                flows: flows
            )
        }
    }

    /// One month of the payment calendar.
    public struct PortfolioMonth: Identifiable, Hashable {
        /// First instant of the month (Moscow time), used for ordering.
        public let id: Date
        public let payments: [LadderPayment]

        /// Everything the portfolio pays out within this month.
        public var total: Decimal {
            payments.reduce(0) { $0 + $1.amount }
        }

        /// True when the month leans on estimated (floater) coupons.
        public var isEstimated: Bool {
            payments.contains { $0.isEstimated }
        }
    }

    /// Moscow-pinned calendar: matches ISS dates and drives the
    /// weekend-to-business-day shift of payment dates.
    static var moscowCalendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        if let moscow = TimeZone(identifier: "Europe/Moscow") { calendar.timeZone = moscow }
        return calendar
    }

    /// The merged payment calendar with weekend payouts shifted to the next
    /// business day (how exchanges actually pay).
    private func payments(now: Date) -> [LadderPayment] {
        BondLadder.calendar(
            holdings: holdings,
            from: now,
            shiftingToBusinessDays: Self.moscowCalendar
        )
    }

    /// Upcoming payments across the portfolio, grouped by date (Core) and then
    /// by month for display. Empty when no positions are set.
    public func monthSections(now: Date = Date()) -> [PortfolioMonth] {
        let calendar = Self.moscowCalendar
        let grouped = Dictionary(grouping: payments(now: now)) { payment in
            calendar.date(
                from: calendar.dateComponents([.year, .month], from: payment.date)
            ) ?? payment.date
        }
        return grouped
            .map { PortfolioMonth(id: $0.key, payments: $0.value) }
            .sorted { $0.id < $1.id }
    }

    /// Everything the portfolio pays out over the whole horizon.
    public func totalIncome(now: Date = Date()) -> Decimal {
        payments(now: now).reduce(0) { $0 + $1.amount }
    }

    /// True when the horizon total leans on estimated (floater) coupons.
    public func totalIncomeIsEstimated(now: Date = Date()) -> Bool {
        payments(now: now).contains { $0.isEstimated }
    }

    /// The soonest upcoming payment, for the summary row.
    public func nextPayment(now: Date = Date()) -> LadderPayment? {
        payments(now: now).first
    }

    /// Rough annual yield in percent: coupon payouts of the next 365 days
    /// over the positions' cost basis (purchase price, else the cached face
    /// value). Positions without a cached schedule or a price basis are
    /// skipped from BOTH sides so the ratio stays consistent; nil when
    /// nothing remains. An estimate by construction (floaters, partial
    /// years, price drift) — the UI shows it with "≈".
    public func approximateAnnualYieldPercent(now: Date = Date()) -> Decimal? {
        let horizon = now.addingTimeInterval(365 * 86_400)
        var income: Decimal = 0
        var cost: Decimal = 0
        for position in positions where position.quantity > 0 {
            guard let bond = cachedBond(position.symbol) else { continue }
            let flows = bond.cashFlows()
            guard !flows.isEmpty else { continue }
            let basis = position.purchasePricePerBond > 0
                ? position.purchasePricePerBond
                : bond.faceValue
            guard basis > 0 else { continue }
            let quantity = Decimal(position.quantity)
            for flow in flows
            where flow.kind == .coupon && flow.date > now && flow.date <= horizon {
                income += flow.amount * quantity
            }
            cost += basis * quantity
        }
        guard cost > 0, income > 0 else { return nil }
        return income / cost * 100
    }
}
