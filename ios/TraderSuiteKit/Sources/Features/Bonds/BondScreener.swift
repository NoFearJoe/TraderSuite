import Foundation
import Core
import ExchangeKit

/*
 * The bond screener (web 2026-12-06, iOS 2026-12-20; PAID on iOS): the exchange's market list filtered
 * and sorted by what the exchange quotes (yield, spread, duration) and the reference data. A port of
 * the web's `BondScreener.ts`; the filters are kept per exchange in UserDefaults.
 */

public enum TriState: String, Codable, CaseIterable, Sendable { case any, exclude, only }

/// A coupon type the screener filters by: the exchange's three, plus "unknown".
public enum ScreenerCouponType: String, Codable, CaseIterable, Sendable {
    case fixed, floating, indexed, unknown

    init(_ type: BondCouponType?) {
        switch type {
        case .fixed: self = .fixed
        case .floating: self = .floating
        case .indexed: self = .indexed
        case nil: self = .unknown
        }
    }
}

public enum ScreenerSort: String, Codable, CaseIterable, Sendable { case yield, spread, duration, maturity, coupon, name }

/// The screener's filters as typed (texts stay texts so a half-typed number survives).
public struct ScreenerFilters: Codable, Equatable, Sendable {
    public var query = ""
    public var categories: [BondCategory] = BondCategory.allCases
    public var couponTypes: [ScreenerCouponType] = ScreenerCouponType.allCases
    public var currency = ""
    public var amortizing: TriState = .any
    public var offer: TriState = .any
    public var minYears = ""
    public var maxYears = ""
    public var minYield = ""
    public var maxYield = ""
    public var maxDuration = ""
    /// The lowest listing tier accepted (1 = only the top); 0 = any.
    public var maxListingLevel = 0
    public var sort: ScreenerSort = .yield
    public var ascending = false

    public init() {}

    public static let `default` = ScreenerFilters()

    static func key(_ exchange: ExchangeID) -> String { "bonds.screener.\(exchange.rawValue)" }

    /// Anything missing or unreadable is the default.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        func value<T: Decodable>(_ key: CodingKeys, _ fallback: T) -> T { (try? c.decodeIfPresent(T.self, forKey: key)) ?? fallback }
        query = value(.query, "")
        categories = ((try? c.decodeIfPresent([String].self, forKey: .categories)) ?? nil)
            .map { raw in BondCategory.allCases.filter { raw.contains($0.rawValue) } } ?? BondCategory.allCases
        couponTypes = ((try? c.decodeIfPresent([String].self, forKey: .couponTypes)) ?? nil)
            .map { raw in ScreenerCouponType.allCases.filter { raw.contains($0.rawValue) } } ?? ScreenerCouponType.allCases
        currency = value(.currency, "")
        amortizing = value(.amortizing, .any)
        offer = value(.offer, .any)
        minYears = value(.minYears, "")
        maxYears = value(.maxYears, "")
        minYield = value(.minYield, "")
        maxYield = value(.maxYield, "")
        maxDuration = value(.maxDuration, "")
        let level = value(.maxListingLevel, 0)
        maxListingLevel = (0...3).contains(level) ? level : 0
        sort = value(.sort, .yield)
        ascending = value(.ascending, false)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(query, forKey: .query)
        try c.encode(categories.map(\.rawValue), forKey: .categories)
        try c.encode(couponTypes.map(\.rawValue), forKey: .couponTypes)
        try c.encode(currency, forKey: .currency)
        try c.encode(amortizing, forKey: .amortizing)
        try c.encode(offer, forKey: .offer)
        try c.encode(minYears, forKey: .minYears)
        try c.encode(maxYears, forKey: .maxYears)
        try c.encode(minYield, forKey: .minYield)
        try c.encode(maxYield, forKey: .maxYield)
        try c.encode(maxDuration, forKey: .maxDuration)
        try c.encode(maxListingLevel, forKey: .maxListingLevel)
        try c.encode(sort, forKey: .sort)
        try c.encode(ascending, forKey: .ascending)
    }

    enum CodingKeys: String, CodingKey {
        case query, categories, couponTypes, currency, amortizing, offer, minYears, maxYears, minYield, maxYield
        case maxDuration, maxListingLevel, sort, ascending
    }

    static func load(_ defaults: UserDefaults, exchange: ExchangeID) -> ScreenerFilters {
        guard let data = defaults.data(forKey: key(exchange)),
              let filters = try? JSONDecoder().decode(ScreenerFilters.self, from: data) else { return .default }
        return filters
    }

    func save(_ defaults: UserDefaults, exchange: ExchangeID) {
        defaults.set(try? JSONEncoder().encode(self), forKey: Self.key(exchange))
    }

    /// How many filters narrow the list (the sort doesn't count).
    public var activeCount: Int {
        var count = 0
        if !query.trimmingCharacters(in: .whitespaces).isEmpty { count += 1 }
        if categories.count != BondCategory.allCases.count { count += 1 }
        if couponTypes.count != ScreenerCouponType.allCases.count { count += 1 }
        if !currency.isEmpty { count += 1 }
        if amortizing != .any { count += 1 }
        if offer != .any { count += 1 }
        if !minYears.trimmingCharacters(in: .whitespaces).isEmpty || !maxYears.trimmingCharacters(in: .whitespaces).isEmpty { count += 1 }
        if !minYield.trimmingCharacters(in: .whitespaces).isEmpty || !maxYield.trimmingCharacters(in: .whitespaces).isEmpty { count += 1 }
        if !maxDuration.trimmingCharacters(in: .whitespaces).isEmpty { count += 1 }
        if maxListingLevel > 0 { count += 1 }
        return count
    }
}

/// A bond's name, code or ISIN contains `query` (lowercased).
func matchesBond(_ summary: BondSummary, _ query: String) -> Bool {
    summary.displayName.lowercased().contains(query) || summary.symbol.lowercased().contains(query)
        || (summary.isin?.lowercased().contains(query) ?? false)
}

/// Years from `now` to the date the bond is valued to: the offer when it has one, else maturity.
func yearsToRedemption(_ bond: BondSummary, now: Date) -> Double? {
    let date = bond.offerDate.flatMap { $0 > now ? $0 : nil } ?? bond.maturityDate
    return date.map { $0.timeIntervalSince(now) / (365.25 * 86_400) }
}

/// Pure filter + sort over the exchange's market list.
public enum BondScreener {
    private static func number(_ text: String) -> Double? { parseDecimal(text).map { NSDecimalNumber(decimal: $0).doubleValue } }

    private static func tri(_ state: TriState, _ has: Bool?) -> Bool {
        switch state {
        case .any: return true
        case .only: return has == true
        case .exclude: return has != true
        }
    }

    public static func apply(_ list: [BondSummary], filters: ScreenerFilters, now: Date) -> [BondSummary] {
        let query = filters.query.trimmingCharacters(in: .whitespaces).lowercased()
        let minYears = number(filters.minYears), maxYears = number(filters.maxYears)
        let minYield = number(filters.minYield), maxYield = number(filters.maxYield)
        let maxDuration = number(filters.maxDuration)
        let categories = Set(filters.categories), couponTypes = Set(filters.couponTypes)
        let allCategories = categories.count == BondCategory.allCases.count
        let allCouponTypes = couponTypes.count == ScreenerCouponType.allCases.count
        let result = list.filter { bond in
            // Matured bonds linger in lists for a few days: never interesting.
            if let maturity = bond.maturityDate, maturity <= now { return false }
            if !query.isEmpty && !matchesBond(bond, query) { return false }
            if !allCategories && !(bond.category.map(categories.contains) ?? false) { return false }
            if !allCouponTypes && !couponTypes.contains(ScreenerCouponType(bond.couponType)) { return false }
            if !filters.currency.isEmpty && bond.currencyCode != filters.currency { return false }
            if !tri(filters.amortizing, bond.isAmortizing) { return false }
            if !tri(filters.offer, bond.offerDate.map { $0 > now } ?? false) { return false }
            if minYears != nil || maxYears != nil {
                guard let years = yearsToRedemption(bond, now: now) else { return false }
                if let minYears, years < minYears { return false }
                if let maxYears, years > maxYears { return false }
            }
            if minYield != nil || maxYield != nil {
                guard let y = bond.yieldPercent.map({ NSDecimalNumber(decimal: $0).doubleValue }) else { return false }
                if let minYield, y < minYield { return false }
                if let maxYield, y > maxYield { return false }
            }
            if let maxDuration {
                guard let days = bond.durationDays, Double(days) / 365 <= maxDuration else { return false }
            }
            if filters.maxListingLevel > 0 && !(bond.listingLevel.map { $0 <= filters.maxListingLevel } ?? false) { return false }
            return true
        }
        return sort(result, by: filters.sort, ascending: filters.ascending, now: now)
    }

    /// Unknown values sink to the bottom either way; ties by name.
    public static func sort(_ list: [BondSummary], by sort: ScreenerSort, ascending: Bool, now: Date) -> [BondSummary] {
        func key(_ b: BondSummary) -> Double? {
            switch sort {
            case .yield: return b.yieldPercent.map { NSDecimalNumber(decimal: $0).doubleValue }
            case .spread: return b.spreadBp.map(Double.init)
            case .duration: return b.durationDays.map(Double.init)
            case .maturity: return yearsToRedemption(b, now: now)
            case .coupon: return b.couponPercent.map { NSDecimalNumber(decimal: $0).doubleValue }
            case .name: return 0
            }
        }
        return list.sorted { a, b in
            if sort != .name {
                let l = key(a), r = key(b)
                if l != nil && r == nil { return true }
                if l == nil && r != nil { return false }
                if let l, let r, l != r { return ascending ? l < r : l > r }
            }
            let byName = a.displayName.localizedStandardCompare(b.displayName)
            return sort == .name && !ascending ? byName == .orderedDescending : byName == .orderedAscending
        }
    }

    /// The currencies the list has, most common first.
    public static func currencies(_ list: [BondSummary]) -> [String] {
        var counts: [String: Int] = [:]
        for bond in list { counts[bond.currencyCode, default: 0] += 1 }
        return counts.sorted { $0.value != $1.value ? $0.value > $1.value : $0.key < $1.key }.map(\.key)
    }

    /// True when the market quotes yields (MOEX): the yield filters and columns show only then.
    public static func hasQuotedYields(_ list: [BondSummary]) -> Bool { list.contains { $0.yieldPercent != nil } }
}

/// The screener screen: the market list once per screen, the filters kept per exchange.
@MainActor
@Observable
public final class BondScreenerViewModel {
    private let registry: ExchangeRegistry
    private let defaults: UserDefaults
    public let exchange: ExchangeID

    public private(set) var list: [BondSummary] = []
    public private(set) var results: [BondSummary] = []
    public private(set) var filters: ScreenerFilters
    public private(set) var isLoading = false
    public private(set) var isLoaded = false
    public var errorMessage: String?

    public init(registry: ExchangeRegistry, exchange: ExchangeID, defaults: UserDefaults = .standard) {
        self.registry = registry
        self.defaults = defaults
        self.exchange = exchange
        filters = ScreenerFilters.load(defaults, exchange: exchange)
    }

    public func load(now: Date = .now) async {
        guard let provider = await registry.bondProvider(for: exchange) else {
            errorMessage = String(localized: "error_bonds_unavailable")
            isLoaded = true
            return
        }
        isLoading = true
        defer { isLoading = false }
        do {
            list = try await provider.fetchBonds()
            errorMessage = nil
        } catch {
            errorMessage = String(localized: "error_load_bonds")
        }
        isLoaded = true
        // An exchange that quotes no yields (Bunds, Treasuries) can't sort by them: by term, unsaved.
        if [.yield, .spread, .duration].contains(filters.sort) && !BondScreener.hasQuotedYields(list) {
            filters.sort = .maturity
            filters.ascending = true
        }
        apply(now: now)
    }

    public func update(now: Date = .now, _ change: (inout ScreenerFilters) -> Void) {
        change(&filters)
        filters.save(defaults, exchange: exchange)
        apply(now: now)
    }

    public func reset(now: Date = .now) {
        let sort = filters.sort, ascending = filters.ascending
        filters = .default
        filters.sort = sort
        filters.ascending = ascending
        defaults.removeObject(forKey: ScreenerFilters.key(exchange))
        apply(now: now)
    }

    /// Picking the active sort again flips it; a new one starts in its natural direction.
    public func sortBy(_ sort: ScreenerSort, now: Date = .now) {
        let ascending = sort == filters.sort ? !filters.ascending : [.maturity, .duration, .name].contains(sort)
        update(now: now) {
            $0.sort = sort
            $0.ascending = ascending
        }
    }

    private func apply(now: Date) {
        results = BondScreener.apply(list, filters: filters, now: now)
    }
}
