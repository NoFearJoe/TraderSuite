import Foundation
import Observation
import Core
import ExchangeKit
import Persistence

/// Which bond market the tab opens on for a first-time visitor, by device
/// region: Russia gets MOEX, the euro area German federal bonds (Eurex
/// context), everyone else US Treasuries (CME context). Regions with no home
/// bond market in the app (none of the three) additionally get a one-time
/// "not supported yet" notice — the same pattern as `OptionsRegionPolicy`.
public enum BondsRegionPolicy {
    public static func defaultExchange(region: String) -> ExchangeID {
        if region == "RU" { return .moex }
        if AppEnvironment.euroAreaRegions.contains(region) { return .eurex }
        return .cme
    }

    public static func showsUnsupportedRegionNotice(region: String) -> Bool {
        region != "RU" && region != "US"
            && !AppEnvironment.euroAreaRegions.contains(region)
    }
}

/// Hashable snapshot of a bond, pushed as a navigation value (mirrors
/// `InstrumentDetail` for futures). Built either from a tracked entity or
/// straight from a search hit — the card opens the same way for both.
public struct BondDetail: Sendable, Hashable {
    public let exchange: ExchangeID
    public let symbol: String
    public let isin: String
    public let displayName: String
    public let currencyCode: String
    public let faceValue: Decimal
    public let couponValue: Decimal?
    public let couponPercent: Decimal?
    public let couponPeriodDays: Int?
    public let nextCouponDate: Date?
    public let maturityDate: Date?
    public let offerDate: Date?
    public let buybackPrice: Decimal?
    public let accruedInterest: Decimal?
    /// When `accruedInterest` was fetched — НКД grows daily, so a stale value
    /// must be recomputed rather than shown as-is. nil = unknown age.
    public let accruedAsOf: Date?
    /// Exchange listing level (1 = top tier); nil = unknown.
    public let listingLevel: Int?
    /// Issuer category (drives the icon); nil = unknown.
    public let category: BondCategory?

    public init?(entity: BondEntity) {
        guard let exchange = ExchangeID(rawValue: entity.exchangeIDRaw) else { return nil }
        self.exchange = exchange
        self.symbol = entity.symbol
        self.isin = entity.isin
        self.displayName = entity.displayName
        // Entities written before the SUR->RUB normalization may carry the
        // legacy code — normalize at the display boundary too.
        self.currencyCode = entity.currencyCode == "SUR" ? "RUB" : entity.currencyCode
        self.faceValue = entity.faceValue
        self.couponValue = entity.couponValue
        self.couponPercent = entity.couponPercent
        self.couponPeriodDays = entity.couponPeriodDays > 0 ? entity.couponPeriodDays : nil
        self.nextCouponDate = entity.nextCouponDate
        self.maturityDate = entity.maturityDate
        self.offerDate = entity.offerDate
        self.buybackPrice = entity.buybackPrice
        self.accruedInterest = entity.accruedInterest
        self.accruedAsOf = entity.snapshotUpdatedAt
        self.listingLevel = entity.listingLevel > 0 ? entity.listingLevel : nil
        self.category = BondCategory(rawValue: entity.categoryRaw)
    }

    /// Snapshot a search hit, so the card can open before the bond is tracked.
    /// `accruedAsOf` is "now": search hits come from a live (or minutes-old
    /// cached) market list.
    public init(summary: BondSummary, exchange: ExchangeID, accruedAsOf: Date = Date()) {
        self.exchange = exchange
        self.symbol = summary.symbol
        self.isin = summary.isin ?? ""
        self.displayName = summary.displayName
        self.currencyCode = summary.currencyCode == "SUR" ? "RUB" : summary.currencyCode
        self.faceValue = summary.faceValue
        self.couponValue = summary.couponValue
        self.couponPercent = summary.couponPercent
        self.couponPeriodDays = summary.couponPeriodDays
        self.nextCouponDate = summary.nextCouponDate
        self.maturityDate = summary.maturityDate
        self.offerDate = summary.offerDate
        self.buybackPrice = summary.buybackPrice
        self.accruedInterest = summary.accruedInterest
        self.accruedAsOf = accruedAsOf
        self.listingLevel = summary.listingLevel
        self.category = summary.category
    }
}

/// How bond search results are ordered: a criterion plus a direction.
/// Bonds missing the criterion's value always sink to the bottom, in either
/// direction — "unknown" is never an interesting extreme.
public struct BondSortOrder: Sendable, Hashable {
    public enum Field: String, Sendable, CaseIterable {
        case name
        case coupon
        case maturity
    }

    public var field: Field
    public var ascending: Bool

    public init(field: Field, ascending: Bool) {
        self.field = field
        self.ascending = ascending
    }

    /// Alphabetical, А->Я.
    public static let `default` = BondSortOrder(field: .name, ascending: true)

    /// The direction a field starts with when first selected: names read
    /// naturally ascending; coupons are interesting highest-first; maturities
    /// nearest-first.
    public static func initialDirection(for field: Field) -> Bool {
        switch field {
        case .name, .maturity: return true
        case .coupon: return false
        }
    }
}

/// Drives the bonds tab: the tracked-bond list and the search-to-add flow
/// over the exchange's `BondProviding` capability. SwiftUI-free for unit testing.
@MainActor
@Observable
public final class BondsViewModel {
    private let store: BondStore
    private let portfolioStore: PortfolioStore
    private let registry: ExchangeRegistry

    public private(set) var bonds: [BondEntity] = []
    public var errorMessage: String?

    /// Current market prices for the favorites rows, by symbol.
    public private(set) var prices: [String: BondPrice] = [:]

    /// Bonds matching the current search query, in `sortOrder`.
    public private(set) var searchResults: [BondSummary] = []
    /// Ordering of the search results; changing it re-sorts the current hits.
    public var sortOrder: BondSortOrder = .default {
        didSet { searchResults = Self.sort(searchResults, by: sortOrder) }
    }
    /// True while the exchange's bond list is being fetched.
    public private(set) var isSearching = false
    /// The full bond list per exchange, cached so typing doesn't refetch.
    private var listCache: [ExchangeID: [BondSummary]] = [:]

    public init(store: BondStore, portfolioStore: PortfolioStore, registry: ExchangeRegistry) {
        self.store = store
        self.portfolioStore = portfolioStore
        self.registry = registry
        reload()
    }

    /// The tab shows FAVORITES; portfolio positions live on their own screen.
    public func reload() {
        do {
            bonds = try store.all().filter(\.isFavorite)
        } catch {
            errorMessage = String(localized: "error_load_bonds")
        }
    }

    public func bonds(for exchange: ExchangeID) -> [BondEntity] {
        bonds.filter { $0.exchangeIDRaw == exchange.rawValue }
    }

    /// Free-tier caps count favorites per exchange, like the futures watchlist.
    public func count(for exchange: ExchangeID) -> Int {
        bonds(for: exchange).count
    }

    /// Whether the bond is a favorite (drives the star in search results).
    public func isTracked(symbol: String, exchange: ExchangeID) -> Bool {
        bonds.contains { $0.symbol == symbol && $0.exchangeIDRaw == exchange.rawValue }
    }

    /// Filter the exchange's bonds by a free-text query (name, symbol or ISIN).
    /// Empty query clears the results. The list is fetched once and cached.
    public func search(_ rawQuery: String, exchange: ExchangeID) async {
        let query = rawQuery.trimmingCharacters(in: .whitespaces).lowercased()
        guard !query.isEmpty else {
            searchResults = []
            return
        }
        let all = await bondList(for: exchange)
        let matches = all.filter {
            $0.displayName.lowercased().contains(query)
                || $0.symbol.lowercased().contains(query)
                || ($0.isin?.lowercased().contains(query) ?? false)
        }
        searchResults = Self.sort(matches, by: sortOrder)
    }

    private static func sort(_ bonds: [BondSummary], by order: BondSortOrder) -> [BondSummary] {
        switch order.field {
        case .name:
            return bonds.sorted {
                let compared = $0.displayName.localizedCaseInsensitiveCompare($1.displayName)
                guard compared != .orderedSame else { return $0.symbol < $1.symbol }
                return order.ascending
                    ? compared == .orderedAscending
                    : compared == .orderedDescending
            }
        case .coupon:
            return sortByOptional(bonds, ascending: order.ascending) { $0.couponPercent }
        case .maturity:
            return sortByOptional(bonds, ascending: order.ascending) { $0.maturityDate }
        }
    }

    /// Sort by an optional key: missing values sink to the bottom in either
    /// direction, ties fall back to the display name.
    private static func sortByOptional<Value: Comparable>(
        _ bonds: [BondSummary],
        ascending: Bool,
        key: (BondSummary) -> Value?
    ) -> [BondSummary] {
        bonds.sorted { lhs, rhs in
            switch (key(lhs), key(rhs)) {
            case let (l?, r?):
                guard l != r else { return lhs.displayName < rhs.displayName }
                return ascending ? l < r : l > r
            case (_?, nil): return true
            case (nil, _?): return false
            case (nil, nil): return lhs.displayName < rhs.displayName
            }
        }
    }

    /// Star a bond picked from search results. A bond already known as a
    /// portfolio position just gains the favorite flag.
    @discardableResult
    public func add(_ summary: BondSummary, exchange: ExchangeID, now: Date = Date()) -> Bool {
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
                now: now
            )
            if !entity.isFavorite {
                try store.setFavorite(entity, true)
            }
            errorMessage = nil
            reload()
            return true
        } catch {
            errorMessage = String(localized: "error_add_bond")
            return false
        }
    }

    /// Remove the favorite with a symbol on an exchange, if present —
    /// lets search results unstar by value without holding the entity.
    /// Returns true when something was actually removed.
    @discardableResult
    public func removeTracked(symbol: String, exchange: ExchangeID) -> Bool {
        guard let bond = bonds.first(where: {
            $0.symbol == symbol && $0.exchangeIDRaw == exchange.rawValue
        }) else { return false }
        remove(bond)
        return errorMessage == nil
    }

    /// Un-star: a bond held by any portfolio stays in the store as a cache
    /// row and merely leaves the favorites list.
    public func remove(_ bond: BondEntity) {
        do {
            let hasPosition = (try? portfolioStore.hasPosition(
                symbol: bond.symbol, exchangeIDRaw: bond.exchangeIDRaw
            )) ?? false
            try store.removeFromFavorites(bond, hasPosition: hasPosition)
            reload()
        } catch {
            errorMessage = String(localized: "error_remove_watchlist")
        }
    }

    /// Reorder a displayed (per-exchange) slice after a drag (see `WatchlistViewModel.move`).
    public func move(_ displayed: [BondEntity], from source: IndexSet, to destination: Int) {
        var reordered = displayed
        reordered.move(fromOffsets: source, toOffset: destination)
        do {
            try store.reorder(reordered)
            reload()
        } catch {
            errorMessage = String(localized: "error_reorder_watchlist")
        }
    }

    /// Fill `prices` for the tracked favorites with a TARGETED quote request
    /// (the full market list takes ~12s; quotes for a handful of symbols are
    /// sub-second). Always fresh — no caching. No-op when nothing is tracked.
    public func loadPrices(for exchange: ExchangeID) async {
        let symbols = bonds(for: exchange).map(\.symbol)
        guard !symbols.isEmpty,
              let provider = await registry.bondProvider(for: exchange) else { return }
        do {
            prices = try await provider.fetchBondPrices(symbols: symbols)
        } catch {
            // Quotes are decoration — keep the last known ones on failure.
        }
    }

    private func bondList(for exchange: ExchangeID) async -> [BondSummary] {
        if let cached = listCache[exchange] { return cached }
        guard let provider = await registry.bondProvider(for: exchange) else {
            errorMessage = String(localized: "error_bonds_unavailable")
            return []
        }
        isSearching = true
        defer { isSearching = false }
        do {
            let list = try await provider.fetchBonds()
            listCache[exchange] = list
            return list
        } catch {
            errorMessage = String(localized: "error_load_bonds")
            return []
        }
    }
}
