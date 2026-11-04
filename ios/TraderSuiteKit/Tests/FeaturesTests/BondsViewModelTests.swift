import Testing
import Foundation
import SwiftData
import Core
import ExchangeKit
import Persistence
@testable import Features

private func d(_ s: String) -> Decimal { Decimal(string: s)! }

/// Test double: a MOEX-like adapter with a fixed bond list and schedules.
struct FakeBondAdapter: ExchangeAdapter, BondProviding {
    let exchangeID: ExchangeID = .moex
    var list: [BondSummary] = []
    var flowsBySymbol: [String: [BondCashFlow]] = [:]
    /// Symbols whose schedule reports not-yet-determined coupons (floaters).
    var undeterminedSymbols: Set<String> = []
    var yieldCompounding: YieldCompounding = .annual

    func fetchInstruments() async throws -> [InstrumentSummary] { [] }
    func fetchSpec(symbol: String) async throws -> ContractSpec {
        throw ExchangeError.instrumentNotFound(symbol)
    }
    func resolveFrontContract(family: String) async throws -> ContractSpec {
        throw ExchangeError.instrumentNotFound(family)
    }
    func fetchBonds() async throws -> [BondSummary] { list }
    func fetchBondPrices(symbols: [String]) async throws -> [String: BondPrice] {
        var prices: [String: BondPrice] = [:]
        for summary in list where symbols.contains(summary.symbol) {
            if let percent = summary.lastPricePercent {
                prices[summary.symbol] = BondPrice(
                    percent: percent, changePercent: summary.priceChangePercent
                )
            }
        }
        return prices
    }
    func fetchBond(symbol: String) async throws -> BondSummary? {
        list.first { $0.symbol == symbol }
    }
    func fetchBondSchedule(symbol: String) async throws -> BondSchedule {
        BondSchedule(
            flows: flowsBySymbol[symbol] ?? [],
            hasUndeterminedCoupons: undeterminedSymbols.contains(symbol)
        )
    }
}

func sampleBondSummary(
    symbol: String = "SU26238RMFS4",
    name: String = "ОФЗ 26238",
    isin: String? = "RU000A1038V6",
    couponPercent: Decimal? = d("7.1"),
    maturityDate: Date? = Date(timeIntervalSince1970: 2_250_000_000),
    listingLevel: Int? = 1,
    lastPricePercent: Decimal? = nil,
    priceChangePercent: Decimal? = nil
) -> BondSummary {
    BondSummary(
        symbol: symbol,
        isin: isin,
        displayName: name,
        faceValue: 1000,
        currencyCode: "RUB",
        couponValue: d("35.4"),
        couponPercent: couponPercent,
        couponPeriodDays: 182,
        nextCouponDate: Date(timeIntervalSince1970: 1_790_000_000),
        maturityDate: maturityDate,
        offerDate: nil,
        buybackPrice: nil,
        accruedInterest: d("17.7"),
        listingLevel: listingLevel,
        category: .government,
        lastPricePercent: lastPricePercent,
        priceChangePercent: priceChangePercent
    )
}

@MainActor
@Suite("BondsViewModel")
struct BondsViewModelTests {
    let container: ModelContainer
    let store: BondStore
    let portfolioStore: PortfolioStore
    let registry: ExchangeRegistry
    let model: BondsViewModel

    init() throws {
        container = try PersistenceContainer.make(inMemory: true)
        store = BondStore(context: container.mainContext)
        portfolioStore = PortfolioStore(context: container.mainContext)
        registry = ExchangeRegistry(adapters: [FakeBondAdapter(list: [
            sampleBondSummary(),
            sampleBondSummary(symbol: "RU000A105EX7", name: "Корп БО-01", isin: "RU000A105EX7"),
        ])])
        model = BondsViewModel(store: store, portfolioStore: portfolioStore, registry: registry)
    }

    @Test("Search filters by name and by ISIN")
    func searchFilters() async {
        await model.search("офз", exchange: .moex)
        #expect(model.searchResults.map(\.symbol) == ["SU26238RMFS4"])

        await model.search("105ex7", exchange: .moex)
        #expect(model.searchResults.map(\.symbol) == ["RU000A105EX7"])

        await model.search("  ", exchange: .moex)
        #expect(model.searchResults.isEmpty)
    }

    @Test("Add stores the bond and deduplicates")
    func addStores() async {
        #expect(model.add(sampleBondSummary(), exchange: .moex))
        #expect(model.add(sampleBondSummary(), exchange: .moex))   // re-add: update, not dup
        #expect(model.bonds(for: .moex).count == 1)
        #expect(model.count(for: .moex) == 1)
        #expect(model.isTracked(symbol: "SU26238RMFS4", exchange: .moex))

        let bond = model.bonds(for: .moex)[0]
        #expect(bond.faceValue == 1000)
        #expect(bond.couponPeriodDays == 182)
        #expect(bond.isin == "RU000A1038V6")
        #expect(bond.listingLevel == 1)
        #expect(bond.categoryRaw == "government")
        #expect(BondDetail(entity: bond)?.category == .government)
    }

    @Test("Icon artwork follows the issuer category, letter fallback otherwise")
    func iconArtwork() {
        #expect(BondIcon.artwork(for: .government)?.systemName == "building.columns")
        #expect(BondIcon.artwork(for: .regional)?.systemName == "building.2")
        #expect(BondIcon.artwork(for: .corporate)?.systemName == "briefcase")
        #expect(BondIcon.artwork(for: nil) == nil)
    }

    @Test("Sort order applies to search results and re-sorts on change")
    func sorting() async {
        let sortable = BondsViewModel(
            store: store,
            portfolioStore: portfolioStore,
            registry: ExchangeRegistry(adapters: [FakeBondAdapter(list: [
                sampleBondSummary(symbol: "B", name: "Бонд Б", isin: "B",
                                  couponPercent: d("12"),
                                  maturityDate: Date(timeIntervalSince1970: 2_400_000_000)),
                sampleBondSummary(symbol: "A", name: "Бонд А", isin: "A",
                                  couponPercent: d("8"),
                                  maturityDate: Date(timeIntervalSince1970: 2_100_000_000)),
                sampleBondSummary(symbol: "C", name: "Бонд В", isin: "C",
                                  couponPercent: nil, maturityDate: nil),
            ])])
        )
        await sortable.search("бонд", exchange: .moex)
        #expect(sortable.searchResults.map(\.symbol) == ["A", "B", "C"])   // name А->Я (default)

        sortable.sortOrder = BondSortOrder(field: .name, ascending: false)
        #expect(sortable.searchResults.map(\.symbol) == ["C", "B", "A"])   // name Я->А

        sortable.sortOrder = BondSortOrder(field: .coupon, ascending: false)
        #expect(sortable.searchResults.map(\.symbol) == ["B", "A", "C"])   // 12% > 8%, unknown last

        sortable.sortOrder = BondSortOrder(field: .coupon, ascending: true)
        #expect(sortable.searchResults.map(\.symbol) == ["A", "B", "C"])   // 8% < 12%, unknown STILL last

        sortable.sortOrder = BondSortOrder(field: .maturity, ascending: true)
        #expect(sortable.searchResults.map(\.symbol) == ["A", "B", "C"])   // nearest first, unknown last

        sortable.sortOrder = BondSortOrder(field: .maturity, ascending: false)
        #expect(sortable.searchResults.map(\.symbol) == ["B", "A", "C"])   // farthest first, unknown STILL last
    }

    @Test("Remove deletes the tracked bond")
    func removeDeletes() async {
        _ = model.add(sampleBondSummary(), exchange: .moex)
        model.remove(model.bonds(for: .moex)[0])
        #expect(model.bonds.isEmpty)
    }

    @Test("removeTracked untracks by symbol (the search-row star toggle)")
    func removeTrackedBySymbol() async {
        _ = model.add(sampleBondSummary(), exchange: .moex)
        #expect(model.removeTracked(symbol: "SU26238RMFS4", exchange: .moex))
        #expect(model.bonds.isEmpty)
        #expect(!model.isTracked(symbol: "SU26238RMFS4", exchange: .moex))
        // Untracking something that isn't tracked is a no-op, not an error.
        #expect(!model.removeTracked(symbol: "SU26238RMFS4", exchange: .moex))
    }

    @Test("Un-starring a bond held by a portfolio keeps its cache row")
    func removeKeepsHolding() async throws {
        _ = model.add(sampleBondSummary(), exchange: .moex)
        let entity = try #require(try store.bond(symbol: "SU26238RMFS4", exchangeIDRaw: "moex"))
        let portfolio = try portfolioStore.createPortfolio(name: "П", exchangeIDRaw: "moex")
        try portfolioStore.upsertPosition(
            portfolioID: portfolio.id, exchangeIDRaw: "moex",
            symbol: "SU26238RMFS4", displayName: "ОФЗ 26238", quantity: 10
        )

        model.remove(entity)
        #expect(model.bonds.isEmpty)                      // gone from favorites...
        let survivor = try #require(try store.bond(symbol: "SU26238RMFS4", exchangeIDRaw: "moex"))
        #expect(!survivor.isFavorite)                     // ...but the cache row stays

        // Re-starring from search flips the flag back on the same row.
        #expect(model.add(sampleBondSummary(), exchange: .moex))
        #expect(survivor.isFavorite)
        #expect(model.bonds.count == 1)
    }

    @Test("Prices for tracked favorites map from the market list")
    func loadPrices() async throws {
        let priced = BondsViewModel(
            store: store,
            portfolioStore: portfolioStore,
            registry: ExchangeRegistry(adapters: [FakeBondAdapter(list: [
                sampleBondSummary(lastPricePercent: d("54.7"), priceChangePercent: d("0.12")),
                sampleBondSummary(symbol: "NOPRICE", name: "Не торговалась", isin: "NOPRICE"),
            ])])
        )
        _ = priced.add(sampleBondSummary(), exchange: .moex)
        await priced.loadPrices(for: .moex)

        let price = try #require(priced.prices["SU26238RMFS4"])
        #expect(price.percent == d("54.7"))
        #expect(price.changePercent == d("0.12"))
        #expect(priced.prices["NOPRICE"] == nil)          // untraded bonds stay priceless
    }

    @Test("Reliability stars invert the listing level (1 = best = 3 stars)")
    func reliabilityStars() {
        #expect(BondReliability.stars(forListingLevel: 1) == 3)
        #expect(BondReliability.stars(forListingLevel: 2) == 2)
        #expect(BondReliability.stars(forListingLevel: 3) == 1)
        #expect(BondReliability.stars(forListingLevel: 0) == nil)
        #expect(BondReliability.stars(forListingLevel: 4) == nil)
        #expect(BondReliability.stars(forListingLevel: nil) == nil)
    }

    @Test("An exchange without a bond capability reports an error")
    func noCapability() async {
        let bare = BondsViewModel(store: store, portfolioStore: portfolioStore, registry: ExchangeRegistry())
        await bare.search("офз", exchange: .moex)
        #expect(bare.searchResults.isEmpty)
        #expect(bare.errorMessage != nil)
    }
}

@Suite("BondsRegionPolicy")
struct BondsRegionPolicyTests {
    @Test("RU gets MOEX, the euro area Eurex, everyone else US Treasuries")
    func defaults() {
        #expect(BondsRegionPolicy.defaultExchange(region: "RU") == .moex)
        #expect(BondsRegionPolicy.defaultExchange(region: "DE") == .eurex)
        #expect(BondsRegionPolicy.defaultExchange(region: "FR") == .eurex)
        #expect(BondsRegionPolicy.defaultExchange(region: "US") == .cme)
        #expect(BondsRegionPolicy.defaultExchange(region: "BR") == .cme)
        #expect(BondsRegionPolicy.defaultExchange(region: "") == .cme)
    }

    @Test("Only regions with no home bond market get the notice")
    func notice() {
        #expect(!BondsRegionPolicy.showsUnsupportedRegionNotice(region: "RU"))
        #expect(!BondsRegionPolicy.showsUnsupportedRegionNotice(region: "US"))
        #expect(!BondsRegionPolicy.showsUnsupportedRegionNotice(region: "DE"))
        #expect(!BondsRegionPolicy.showsUnsupportedRegionNotice(region: "IT"))
        #expect(BondsRegionPolicy.showsUnsupportedRegionNotice(region: "BR"))
        #expect(BondsRegionPolicy.showsUnsupportedRegionNotice(region: "JP"))
        #expect(BondsRegionPolicy.showsUnsupportedRegionNotice(region: ""))
    }
}
