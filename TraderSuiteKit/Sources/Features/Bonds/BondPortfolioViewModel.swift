import Foundation
import Observation
import Core
import ExchangeKit
import Persistence

/// Drives the portfolio screen: the user's actual bond positions
/// (`BondEntity.quantityHeld > 0`, independent of favorites) and their
/// combined payment calendar built from the bonds' real coupon schedules via
/// `Core.BondLadder`. SwiftUI-free for unit testing.
@MainActor
@Observable
public final class BondPortfolioViewModel {
    private let store: BondStore
    private let registry: ExchangeRegistry
    public let exchange: ExchangeID

    /// Current positions (quantity > 0), newest first.
    public private(set) var bonds: [BondEntity] = []
    /// Per-symbol quantity field texts, mirroring the persisted holdings.
    public var quantityTexts: [String: String] = [:]
    /// Per-symbol purchase-price field texts, mirroring the persisted holdings.
    public var priceTexts: [String: String] = [:]
    /// True while missing schedules are being fetched.
    public private(set) var isLoading = false
    public var errorMessage: String?

    public init(store: BondStore, registry: ExchangeRegistry, exchange: ExchangeID = .moex) {
        self.store = store
        self.registry = registry
        self.exchange = exchange
        reload()
    }

    public func reload() {
        do {
            // Rows that lost both roles (un-starred, position cleared) are
            // garbage — collect them here, not mid-edit.
            try? store.purgeOrphans(exchangeIDRaw: exchange.rawValue)
            bonds = try store.holdings(forExchange: exchange.rawValue)
            for bond in bonds {
                quantityTexts[bond.symbol] = bond.quantityHeld > 0 ? String(bond.quantityHeld) : ""
                priceTexts[bond.symbol] = bond.purchasePricePerBond > 0
                    ? NSDecimalNumber(decimal: bond.purchasePricePerBond).stringValue
                    : ""
            }
        } catch {
            errorMessage = String(localized: "error_load_bonds")
        }
    }

    /// Field edit: mirror the text and persist the parsed quantity right away
    /// (blank or malformed input clears the position; the row disappears on
    /// the next reload).
    public func setQuantityText(_ text: String, for symbol: String) {
        quantityTexts[symbol] = text
        guard let bond = bonds.first(where: { $0.symbol == symbol }) else { return }
        let quantity = parseDecimal(text)
            .map { max(0, NSDecimalNumber(decimal: $0).intValue) } ?? 0
        try? store.setQuantity(bond, quantity: quantity)
    }

    /// Field edit: mirror the text and persist the parsed purchase price
    /// (blank or malformed input clears it).
    public func setPriceText(_ text: String, for symbol: String) {
        priceTexts[symbol] = text
        guard let bond = bonds.first(where: { $0.symbol == symbol }) else { return }
        let price = parseDecimal(text).map { max(0, $0) } ?? 0
        try? store.setPurchasePrice(bond, price: price)
    }

    /// quantity × purchase price; 0 while the price is not entered.
    public func positionCost(_ bond: BondEntity) -> Decimal {
        Decimal(bond.quantityHeld) * bond.purchasePricePerBond
    }

    /// Total invested across positions with a known price.
    public func totalCost() -> Decimal {
        bonds.reduce(0) { $0 + positionCost($1) }
    }

    // MARK: Add / remove positions

    /// Whether the bond already has a position (drives the search-row button).
    public func isHeld(symbol: String) -> Bool {
        bonds.contains { $0.symbol == symbol }
    }

    /// Add a position straight from search with an explicit quantity (and an
    /// optional purchase price): a bond unknown to the store is created as
    /// holding-only (NOT a favorite — the roles stay independent); a known
    /// row (e.g. a favorite) keeps its flag and gets the new position.
    @discardableResult
    public func addPosition(
        _ summary: BondSummary,
        quantity: Int,
        price: Decimal? = nil,
        now: Date = Date()
    ) -> Bool {
        guard quantity > 0 else { return false }
        do {
            let entity = try store.add(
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
                isFavorite: false,
                now: now
            )
            try store.setQuantity(entity, quantity: quantity)
            if let price, price > 0 {
                try store.setPurchasePrice(entity, price: price)
            }
            errorMessage = nil
            reload()
            return true
        } catch {
            errorMessage = String(localized: "error_add_bond")
            return false
        }
    }

    /// Clear a position. The row survives while it is a favorite; otherwise
    /// the reload's orphan purge deletes it.
    public func removePosition(_ bond: BondEntity) {
        try? store.setQuantity(bond, quantity: 0)
        reload()
    }

    public func removePosition(symbol: String) {
        guard let bond = bonds.first(where: { $0.symbol == symbol }) else { return }
        removePosition(bond)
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

    /// The calendar needs every position's schedule; a bond whose card was
    /// never opened may not have one cached — fetch the missing ones.
    public func loadMissingSchedules(now: Date = Date()) async {
        let missing = bonds.filter { $0.cashFlows().isEmpty }
        guard !missing.isEmpty else { return }
        guard let provider = await registry.bondProvider(for: exchange) else {
            errorMessage = String(localized: "error_bonds_unavailable")
            return
        }
        isLoading = true
        defer { isLoading = false }
        for bond in missing {
            do {
                let schedule = try await provider.fetchBondSchedule(symbol: bond.symbol)
                try? store.saveCashFlows(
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
        bonds.compactMap { bond in
            guard bond.quantityHeld > 0 else { return nil }
            let flows = bond.cashFlows()
            guard !flows.isEmpty else { return nil }
            return BondHolding(
                name: bond.displayName,
                quantity: bond.quantityHeld,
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
    }

    /// Upcoming payments across the portfolio, grouped by date (Core) and then
    /// by month for display. Empty when no positions are set.
    public func monthSections(now: Date = Date()) -> [PortfolioMonth] {
        let payments = BondLadder.calendar(holdings: holdings, from: now)
        var calendar = Calendar(identifier: .gregorian)
        if let moscow = TimeZone(identifier: "Europe/Moscow") { calendar.timeZone = moscow }
        let grouped = Dictionary(grouping: payments) { payment in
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
        BondLadder.calendar(holdings: holdings, from: now)
            .reduce(0) { $0 + $1.amount }
    }

    /// The soonest upcoming payment, for the summary row.
    public func nextPayment(now: Date = Date()) -> LadderPayment? {
        BondLadder.calendar(holdings: holdings, from: now).first
    }
}
