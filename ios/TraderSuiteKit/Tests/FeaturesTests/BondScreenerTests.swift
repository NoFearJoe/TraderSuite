import Testing
import Foundation
import Core
import ExchangeKit
@testable import Features

// A port of the web's `BondScreener.test.ts` (iOS 2026-12-20).

private func msk(_ y: Int, _ m: Int, _ d: Int) -> Date {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "Europe/Moscow")!
    return calendar.date(from: DateComponents(year: y, month: m, day: d))!
}

private let now = msk(2026, 12, 6)

private func bond(
    _ symbol: String, category: BondCategory = .corporate, currency: String = "RUB", maturity: Date? = msk(2029, 12, 6),
    offer: Date? = nil, yield: Decimal? = nil, duration: Int? = nil, couponType: BondCouponType? = nil,
    amortizing: Bool? = nil, level: Int? = nil, spread: Int? = nil
) -> BondSummary {
    var summary = BondSummary(
        symbol: symbol, isin: nil, displayName: symbol, faceValue: 1000, currencyCode: currency, couponValue: nil,
        couponPercent: nil, couponPeriodDays: nil, nextCouponDate: nil, maturityDate: maturity, offerDate: offer,
        buybackPrice: nil, accruedInterest: nil, listingLevel: level, category: category
    )
    summary.yieldPercent = yield
    summary.durationDays = duration
    summary.couponType = couponType
    summary.isAmortizing = amortizing
    summary.spreadBp = spread
    return summary
}

private let list: [BondSummary] = [
    bond("OFZ", category: .government, yield: Decimal(string: "15.1"), duration: 1200, couponType: .fixed, amortizing: false, level: 1, spread: 0),
    bond("FLOAT", yield: Decimal(string: "19.5"), duration: 30, couponType: .floating, amortizing: false, level: 2, spread: 300),
    bond("AMORT", yield: 24, duration: 500, amortizing: true, level: 3, spread: 800),
    bond("OFFER", offer: msk(2027, 12, 6), yield: 17, duration: 300, couponType: .fixed, level: 2),
    bond("USD", currency: "USD", couponType: .fixed, level: 1),
    bond("GONE", maturity: msk(2026, 12, 1)),
]

private func apply(_ change: (inout ScreenerFilters) -> Void = { _ in }) -> [String] {
    var filters = ScreenerFilters.default
    change(&filters)
    return BondScreener.apply(list, filters: filters, now: now).map(\.symbol)
}

@Suite("BondScreener")
struct BondScreenerTests {
    @Test("By default lists every living bond, highest yield first, unquoted last")
    func defaults() {
        #expect(apply() == ["AMORT", "FLOAT", "OFFER", "OFZ", "USD"])
    }

    @Test("Filters by issuer type, coupon type, currency and listing tier")
    func filters() {
        #expect(apply { $0.categories = [.government] } == ["OFZ"])
        #expect(apply { $0.couponTypes = [.floating] } == ["FLOAT"])
        #expect(apply { $0.couponTypes = [.unknown] } == ["AMORT"])
        #expect(apply { $0.currency = "USD" } == ["USD"])
        #expect(apply { $0.maxListingLevel = 1 } == ["OFZ", "USD"])
    }

    @Test("Includes, excludes or keeps only amortizing and offer bonds")
    func triStates() {
        #expect(!apply { $0.amortizing = .exclude }.contains("AMORT"))
        #expect(apply { $0.amortizing = .only } == ["AMORT"])
        #expect(apply { $0.offer = .only } == ["OFFER"])
        #expect(!apply { $0.offer = .exclude }.contains("OFFER"))
    }

    @Test("Filters by years to the offer or maturity, yield and duration; a bound drops unknowns")
    func ranges() throws {
        #expect(apply { $0.maxYears = "1,5" } == ["OFFER"])
        #expect(apply { $0.minYield = "17"; $0.maxYield = "20" } == ["FLOAT", "OFFER"])
        #expect(apply { $0.maxDuration = "1" } == ["FLOAT", "OFFER"])
        let offer = try #require(list.first { $0.symbol == "OFFER" })
        #expect(abs(try #require(yearsToRedemption(offer, now: now)) - 1) < 0.01)
    }

    @Test("Sorts by any column, unknowns last both ways")
    func sorting() {
        func sorted(_ sort: ScreenerSort, _ ascending: Bool) -> [String] {
            BondScreener.sort(Array(list.prefix(5)), by: sort, ascending: ascending, now: now).map(\.symbol)
        }
        #expect(sorted(.duration, true) == ["FLOAT", "OFFER", "AMORT", "OFZ", "USD"])
        #expect(sorted(.spread, false) == ["AMORT", "FLOAT", "OFZ", "OFFER", "USD"])
        #expect(sorted(.name, true) == ["AMORT", "FLOAT", "OFFER", "OFZ", "USD"])
    }

    @Test("Counts the active filters and lists currencies")
    func counts() {
        #expect(ScreenerFilters.default.activeCount == 0)
        var filters = ScreenerFilters.default
        filters.minYield = "10"
        filters.maxYield = "20"
        filters.offer = .only
        #expect(filters.activeCount == 2)
        #expect(BondScreener.currencies(list) == ["RUB", "USD"])
        #expect(BondScreener.hasQuotedYields(list))
        #expect(!BondScreener.hasQuotedYields([bond("X")]))
    }

    @Test("Garbage in the stored filters falls back to the defaults")
    func garbage() throws {
        let json = #"{"categories":"x","amortizing":"MAYBE","maxListingLevel":7}"#
        let filters = try JSONDecoder().decode(ScreenerFilters.self, from: Data(json.utf8))
        #expect(filters.categories == BondCategory.allCases)
        #expect(filters.amortizing == .any)
        #expect(filters.maxListingLevel == 0)
    }
}

@MainActor
@Suite("BondScreenerViewModel")
struct BondScreenerViewModelTests {
    @Test("Keeps the filters per exchange and resets them but not the sort")
    func persistence() async {
        let defaults = UserDefaults(suiteName: "screener-\(UUID())")!
        let registry = ExchangeRegistry(adapters: [FakeBondAdapter(list: list)])
        let model = BondScreenerViewModel(registry: registry, exchange: .moex, defaults: defaults)
        await model.load(now: now)
        model.update(now: now) { $0.categories = [.government] }
        #expect(model.results.map(\.symbol) == ["OFZ"])
        model.sortBy(.maturity, now: now)
        #expect(model.filters.ascending)
        model.sortBy(.maturity, now: now)
        #expect(!model.filters.ascending)

        let again = BondScreenerViewModel(registry: registry, exchange: .moex, defaults: defaults)
        #expect(again.filters.categories == [.government])
        again.reset(now: now)
        #expect(again.filters.categories == BondCategory.allCases)
        #expect(again.filters.sort == .maturity)
    }

    @Test("Sorts by term where the exchange quotes no yields")
    func unquoted() async {
        let unquoted = [bond("LATE", maturity: msk(2031, 1, 1)), bond("SOON", maturity: msk(2027, 1, 1))]
        let model = BondScreenerViewModel(registry: ExchangeRegistry(adapters: [FakeBondAdapter(list: unquoted)]),
                                          exchange: .moex, defaults: UserDefaults(suiteName: "screener-\(UUID())")!)
        await model.load(now: now)
        #expect(model.filters.sort == .maturity)
        #expect(model.results.map(\.symbol) == ["SOON", "LATE"])
    }
}
