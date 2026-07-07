import Testing
import Foundation
import SwiftData
import Core
import ExchangeKit
import Persistence
@testable import Features

private func d(_ s: String) -> Decimal { Decimal(string: s)! }

/// A fixed instant inside a known Moscow month, so month grouping is stable.
private func mskDay(_ y: Int, _ m: Int, _ day: Int) -> Date {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "Europe/Moscow")!
    return cal.date(from: DateComponents(year: y, month: m, day: day))!
}

private let now = mskDay(2026, 7, 5)

@MainActor
@Suite("Portfolio list")
struct PortfolioListViewModelTests {
    let container: ModelContainer
    let store: PortfolioStore

    init() throws {
        container = try PersistenceContainer.make(inMemory: true)
        store = PortfolioStore(context: container.mainContext)
    }

    @Test("Create trims the name and falls back to the default")
    func create() throws {
        let model = PortfolioListViewModel(store: store)
        #expect(model.create(name: "  Пенсионный  ") != nil)
        #expect(model.create(name: "   ") != nil)
        #expect(model.portfolios.count == 2)
        #expect(model.portfolios.contains { $0.name == "Пенсионный" })
        // The blank name falls back to the localized default (the raw key in
        // package tests, where the app bundle's strings are absent).
        #expect(model.portfolios.allSatisfy { !$0.name.isEmpty })
    }

    @Test("Delete removes the portfolio and its positions")
    func delete() throws {
        let model = PortfolioListViewModel(store: store)
        let portfolio = try #require(model.create(name: "П"))
        try store.upsertPosition(
            portfolioID: portfolio.id, exchangeIDRaw: "moex",
            symbol: "A", displayName: "А", quantity: 5
        )
        #expect(model.positionCount(portfolio) == 1)

        model.delete(portfolio)
        #expect(model.portfolios.isEmpty)
        #expect(try store.allPositions(forExchange: "moex").isEmpty)
    }

    @Test("Duplicate uses the chosen name; blank falls back to the suggestion")
    func duplicateNaming() throws {
        let model = PortfolioListViewModel(store: store)
        let original = try #require(model.create(name: "Основной"))

        let named = try #require(model.duplicate(original, name: "  Эксперимент  "))
        #expect(named.name == "Эксперимент")

        let fallback = try #require(model.duplicate(original, name: "   "))
        #expect(fallback.name == model.suggestedCopyName(original))
        #expect(model.portfolios.count == 3)
    }

    @Test("Init migrates legacy holdings into a default portfolio")
    func migrationOnInit() throws {
        let context = container.mainContext
        let legacy = BondEntity(
            exchangeIDRaw: "moex", symbol: "OLD", displayName: "Старая позиция",
            currencyCode: "RUB", faceValue: 1000
        )
        legacy.quantityHeld = 4
        context.insert(legacy)
        try context.save()

        let model = PortfolioListViewModel(store: store)
        #expect(model.portfolios.count == 1)
        #expect(model.positionCount(model.portfolios[0]) == 1)
    }
}

@MainActor
@Suite("BondPortfolioViewModel")
struct BondPortfolioViewModelTests {
    let container: ModelContainer
    let store: PortfolioStore
    let bondStore: BondStore
    let ladderStore: LadderStore
    let portfolio: BondPortfolioEntity

    init() throws {
        container = try PersistenceContainer.make(inMemory: true)
        store = PortfolioStore(context: container.mainContext)
        bondStore = BondStore(context: container.mainContext)
        ladderStore = LadderStore(context: container.mainContext)
        portfolio = try store.createPortfolio(name: "Тестовый", exchangeIDRaw: "moex")
    }

    private func makeModel(registry: ExchangeRegistry = ExchangeRegistry()) -> BondPortfolioViewModel {
        BondPortfolioViewModel(
            portfolio: portfolio, store: store, bondStore: bondStore,
            ladderStore: ladderStore,
            strategyStore: BondStrategyStore(context: container.mainContext),
            registry: registry
        )
    }

    /// Cache row + optional schedule, mirroring what `addPosition` maintains.
    @discardableResult
    private func addCachedBond(
        symbol: String,
        name: String,
        flows: [BondCashFlow]? = nil,
        isFavorite: Bool = false
    ) throws -> BondEntity {
        let bond = try bondStore.add(
            exchangeIDRaw: "moex", symbol: symbol, isin: symbol, displayName: name,
            currencyCode: "RUB", faceValue: 1000, couponValue: d("35.4"),
            couponPercent: d("7.1"), couponPeriodDays: 182,
            nextCouponDate: nil, maturityDate: mskDay(2028, 8, 10),
            offerDate: nil, buybackPrice: nil, accruedInterest: nil,
            listingLevel: 1, categoryRaw: "government", isFavorite: isFavorite, now: now
        )
        if let flows {
            try bondStore.saveCashFlows(bond, flows: flows, updatedAt: now)
        }
        return bond
    }

    private func addPosition(
        symbol: String, name: String, quantity: Int, price: Decimal = 0
    ) throws {
        try store.upsertPosition(
            portfolioID: portfolio.id, exchangeIDRaw: "moex",
            symbol: symbol, displayName: name, quantity: quantity,
            price: price > 0 ? price : nil, now: now
        )
    }

    @Test("Positions belong to THIS portfolio only")
    func scoping() throws {
        try addCachedBond(symbol: "A", name: "А")
        try addPosition(symbol: "A", name: "А", quantity: 10)
        let other = try store.createPortfolio(name: "Другой", exchangeIDRaw: "moex")
        try store.upsertPosition(
            portfolioID: other.id, exchangeIDRaw: "moex",
            symbol: "B", displayName: "Б", quantity: 5
        )

        let model = makeModel()
        #expect(model.positions.map(\.symbol) == ["A"])
        #expect(model.isHeld(symbol: "A"))
        #expect(!model.isHeld(symbol: "B"))
    }

    @Test("Quantity and price edits persist; cleared positions leave on reload")
    func editing() throws {
        try addCachedBond(symbol: "A", name: "А")
        try addPosition(symbol: "A", name: "А", quantity: 15)
        let model = makeModel()
        #expect(model.quantityTexts["A"] == "15")

        model.setQuantityText("7", for: "A")
        model.setPriceText("1017,7", for: "A")
        let position = try #require(try store.position(symbol: "A", portfolioID: portfolio.id))
        #expect(position.quantity == 7)
        #expect(position.purchasePricePerBond == d("1017.7"))
        #expect(model.positionCost(position) == d("7123.9"))
        #expect(model.totalCost() == d("7123.9"))

        // Clearing keeps the row visible until reload (no mid-edit deletion)...
        model.setQuantityText("", for: "A")
        #expect(model.positions.count == 1)
        // ...after reload the position AND the unreferenced cache row are gone.
        model.reload()
        #expect(model.positions.isEmpty)
        #expect(try store.position(symbol: "A", portfolioID: portfolio.id) == nil)
        #expect(try bondStore.bond(symbol: "A", exchangeIDRaw: "moex") == nil)
    }

    @Test("Reload keeps the cache row of a favorite whose position was cleared")
    func favoriteCacheSurvives() throws {
        try addCachedBond(symbol: "FAV", name: "Избранная", isFavorite: true)
        try addPosition(symbol: "FAV", name: "Избранная", quantity: 3)
        let model = makeModel()

        model.removePosition(symbol: "FAV")
        #expect(model.positions.isEmpty)
        #expect(try bondStore.bond(symbol: "FAV", exchangeIDRaw: "moex") != nil)
    }

    @Test("Adding from search creates a holding-only cache row and the position")
    func addPositionFromSearch() throws {
        let model = makeModel()
        #expect(model.addPosition(
            sampleBondSummary(symbol: "NEW", name: "Новая"),
            quantity: 12, price: d("1017.7"), now: now
        ))

        let position = try #require(try store.position(symbol: "NEW", portfolioID: portfolio.id))
        #expect(position.quantity == 12)
        #expect(position.purchasePricePerBond == d("1017.7"))
        let cache = try #require(try bondStore.bond(symbol: "NEW", exchangeIDRaw: "moex"))
        #expect(!cache.isFavorite)

        // Quantity is mandatory.
        #expect(!model.addPosition(
            sampleBondSummary(symbol: "ZERO", name: "Ноль"), quantity: 0, now: now
        ))
        #expect(try store.position(symbol: "ZERO", portfolioID: portfolio.id) == nil)
    }

    @Test("The calendar merges positions by date, scaled by quantity")
    func calendarMerging() throws {
        try addCachedBond(symbol: "A", name: "Бонд А", flows: [
            BondCashFlow(date: mskDay(2026, 8, 10), amount: 30, kind: .coupon),
            BondCashFlow(date: mskDay(2026, 9, 9), amount: 1000, kind: .principal),
        ])
        try addCachedBond(symbol: "B", name: "Бонд Б", flows: [
            BondCashFlow(date: mskDay(2026, 8, 10), amount: 40, kind: .coupon),
            BondCashFlow(date: mskDay(2026, 8, 25), amount: 40, kind: .coupon),
        ])
        try addPosition(symbol: "A", name: "Бонд А", quantity: 10)
        try addPosition(symbol: "B", name: "Бонд Б", quantity: 5)

        let model = makeModel()
        let months = model.monthSections(now: now)

        #expect(months.count == 2)
        #expect(months[0].payments[0].amount == 500)      // 10×30 + 5×40
        #expect(months[0].payments[0].sources == ["Бонд А", "Бонд Б"])
        #expect(months[0].total == 700)
        #expect(months[1].total == 10_000)
        #expect(model.totalIncome(now: now) == 10_700)
        #expect(model.nextPayment(now: now)?.date == mskDay(2026, 8, 10))
    }

    @Test("Weekend coupons appear on the next business day")
    func weekendCoupon() throws {
        // 2026-07-05 (== `now`) is a Sunday: the payout really lands Monday.
        try addCachedBond(symbol: "SUN", name: "Воскресная", flows: [
            BondCashFlow(date: mskDay(2026, 7, 5), amount: 10, kind: .coupon),
        ])
        try addPosition(symbol: "SUN", name: "Воскресная", quantity: 10)

        let model = makeModel()
        let next = try #require(model.nextPayment(now: now))
        #expect(next.date == mskDay(2026, 7, 6))
        #expect(next.amount == 100)
    }

    @Test("Rename trims and ignores blank input")
    func rename() throws {
        let model = makeModel()
        model.rename(to: "  Новый портфель  ")
        #expect(portfolio.name == "Новый портфель")
        model.rename(to: "   ")
        #expect(portfolio.name == "Новый портфель")
    }

    @Test("Missing schedules are fetched and cached on load")
    func loadsMissingSchedules() async throws {
        try addCachedBond(symbol: "A", name: "Бонд А")
        try addPosition(symbol: "A", name: "Бонд А", quantity: 3)
        let flows = [BondCashFlow(date: mskDay(2026, 8, 10), amount: 30, kind: .coupon)]
        let registry = ExchangeRegistry(adapters: [FakeBondAdapter(flowsBySymbol: ["A": flows])])

        let model = makeModel(registry: registry)
        await model.loadMissingSchedules(now: now)

        #expect(try bondStore.bond(symbol: "A", exchangeIDRaw: "moex")?.cashFlows() == flows)
        #expect(model.totalIncome(now: now) == 90)
    }

    // MARK: Month grid & compact amounts (presentation math)

    @Test("Month grid cells align day 1 to its weekday column")
    func monthGridAlignment() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Europe/Moscow")!
        calendar.firstWeekday = 2                        // Monday-first (RU)

        // August 2026 starts on a Saturday: 5 leading blanks, then 31 days.
        let august = mskDay(2026, 8, 1)
        let cells = MonthGrid.monthCells(for: august, calendar: calendar)
        #expect(cells.prefix(5).allSatisfy { $0 == nil })
        #expect(cells[5] == 1)
        #expect(cells.count == 5 + 31)
        #expect(cells.last == 31)

        // Sunday-first locale shifts the padding by one.
        calendar.firstWeekday = 1
        let sundayCells = MonthGrid.monthCells(for: august, calendar: calendar)
        #expect(sundayCells.prefix(6).allSatisfy { $0 == nil })
        #expect(sundayCells[6] == 1)
    }

    @Test("Compact scaling picks the right magnitude for grid cells")
    func compactScaling() {
        #expect(compactScaled(354) == (354, .none))
        #expect(compactScaled(d("999.9")) == (d("999.9"), .none))
        #expect(compactScaled(12_500) == (d("12.5"), .thousand))
        #expect(compactScaled(999_999) == (d("999.999"), .thousand))
        #expect(compactScaled(3_400_000) == (d("3.4"), .million))
    }

    @Test("Weekday symbols rotate to the calendar's first weekday")
    func weekdaySymbols() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = Locale(identifier: "ru_RU")
        calendar.firstWeekday = 2
        let symbols = MonthGrid.weekdaySymbols(calendar: calendar)
        #expect(symbols.count == 7)
        #expect(symbols.first == calendar.veryShortWeekdaySymbols[1])   // Monday
        #expect(symbols.last == calendar.veryShortWeekdaySymbols[0])    // Sunday
    }
}
