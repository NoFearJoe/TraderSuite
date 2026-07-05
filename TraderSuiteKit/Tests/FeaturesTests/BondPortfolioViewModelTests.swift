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
@Suite("BondPortfolioViewModel")
struct BondPortfolioViewModelTests {
    let container: ModelContainer
    let store: BondStore

    init() throws {
        container = try PersistenceContainer.make(inMemory: true)
        store = BondStore(context: container.mainContext)
    }

    @discardableResult
    private func addBond(
        symbol: String,
        name: String,
        flows: [BondCashFlow]? = nil,
        quantity: Int = 0,
        isFavorite: Bool = true
    ) throws -> BondEntity {
        let bond = try store.add(
            exchangeIDRaw: "moex", symbol: symbol, isin: symbol, displayName: name,
            currencyCode: "RUB", faceValue: 1000, couponValue: d("35.4"),
            couponPercent: d("7.1"), couponPeriodDays: 182,
            nextCouponDate: nil, maturityDate: mskDay(2028, 8, 10),
            offerDate: nil, buybackPrice: nil, accruedInterest: nil,
            listingLevel: 1, categoryRaw: "government", isFavorite: isFavorite, now: now
        )
        if let flows {
            try store.saveCashFlows(bond, flows: flows, updatedAt: now)
        }
        if quantity > 0 {
            try store.setQuantity(bond, quantity: quantity)
        }
        return bond
    }

    @Test("The portfolio lists positions, not favorites")
    func holdingsOnly() throws {
        try addBond(symbol: "FAV", name: "Только избранное")
        try addBond(symbol: "POS", name: "Позиция", quantity: 10, isFavorite: false)

        let model = BondPortfolioViewModel(store: store, registry: ExchangeRegistry())
        #expect(model.bonds.map(\.symbol) == ["POS"])
    }

    @Test("Quantity edits persist; a cleared position leaves on reload")
    func quantityEditing() throws {
        try addBond(symbol: "A", name: "Бонд А", quantity: 15)
        let model = BondPortfolioViewModel(store: store, registry: ExchangeRegistry())
        #expect(model.quantityTexts["A"] == "15")

        model.setQuantityText("7", for: "A")
        #expect(try store.bond(symbol: "A", exchangeIDRaw: "moex")?.quantityHeld == 7)

        // Clearing keeps the row visible until reload (no mid-edit deletion)...
        model.setQuantityText("", for: "A")
        #expect(model.bonds.count == 1)
        // ...after reload the favorite entity survives, just off the portfolio.
        model.reload()
        #expect(model.bonds.isEmpty)
        #expect(try store.bond(symbol: "A", exchangeIDRaw: "moex") != nil)
    }

    @Test("Reload purges rows that lost both roles")
    func orphanPurge() throws {
        try addBond(symbol: "X", name: "Сирота", quantity: 3, isFavorite: false)
        let model = BondPortfolioViewModel(store: store, registry: ExchangeRegistry())
        model.setQuantityText("0", for: "X")
        model.reload()
        #expect(try store.bond(symbol: "X", exchangeIDRaw: "moex") == nil)
    }

    @Test("Purchase price persists and the position cost multiplies it out")
    func priceAndCost() throws {
        let bond = try addBond(symbol: "A", name: "Бонд А", quantity: 10)
        try addBond(symbol: "B", name: "Бонд Б", quantity: 5)
        let model = BondPortfolioViewModel(store: store, registry: ExchangeRegistry())

        model.setPriceText("1017,7", for: "A")
        #expect(bond.purchasePricePerBond == d("1017.7"))
        #expect(model.positionCost(bond) == d("10177"))
        // The second position has no price yet — it contributes nothing.
        #expect(model.totalCost() == d("10177"))

        // Prices are re-seeded from the store on reload.
        model.reload()
        #expect(model.priceTexts["A"] == "1017.7")

        model.setPriceText("", for: "A")
        #expect(bond.purchasePricePerBond == 0)
        #expect(model.totalCost() == 0)
    }

    @Test("Search on the portfolio screen filters the exchange list")
    func search() async throws {
        let registry = ExchangeRegistry(adapters: [FakeBondAdapter(list: [
            sampleBondSummary(symbol: "OFZ1", name: "ОФЗ 26238"),
            sampleBondSummary(symbol: "CORP", name: "Корп БО-01", isin: "RU000A105EX7"),
        ])])
        let model = BondPortfolioViewModel(store: store, registry: registry)

        await model.search("офз")
        #expect(model.searchResults.map(\.symbol) == ["OFZ1"])
        await model.search(" ")
        #expect(model.searchResults.isEmpty)
    }

    @Test("Adding from search creates a holding-only position with quantity and price")
    func addPosition() throws {
        let model = BondPortfolioViewModel(store: store, registry: ExchangeRegistry())
        #expect(model.addPosition(
            sampleBondSummary(symbol: "NEW", name: "Новая"),
            quantity: 12, price: d("1017.7"), now: now
        ))

        let entity = try #require(try store.bond(symbol: "NEW", exchangeIDRaw: "moex"))
        #expect(entity.quantityHeld == 12)
        #expect(entity.purchasePricePerBond == d("1017.7"))
        #expect(!entity.isFavorite)                       // a position is not a favorite
        #expect(model.isHeld(symbol: "NEW"))
        #expect(model.quantityTexts["NEW"] == "12")

        // Quantity is mandatory: nothing happens without a positive one.
        #expect(!model.addPosition(sampleBondSummary(symbol: "ZERO", name: "Ноль"), quantity: 0, now: now))
        #expect(try store.bond(symbol: "ZERO", exchangeIDRaw: "moex") == nil)
    }

    @Test("Adding a bond already known keeps its favorite flag")
    func addExisting() throws {
        let favorite = try addBond(symbol: "FAV", name: "Избранное", quantity: 7)
        let model = BondPortfolioViewModel(store: store, registry: ExchangeRegistry())

        // The popup's explicit quantity replaces the old position; price is optional.
        #expect(model.addPosition(
            sampleBondSummary(symbol: "FAV", name: "Избранное"), quantity: 3, now: now
        ))
        #expect(favorite.isFavorite)                      // the flag survived
        #expect(favorite.quantityHeld == 3)
        #expect(favorite.purchasePricePerBond == 0)       // no price entered
    }

    @Test("Removing a position keeps favorites, purges holding-only rows")
    func removePosition() throws {
        try addBond(symbol: "FAV", name: "Избранное", quantity: 5)
        try addBond(symbol: "ONLY", name: "Только позиция", quantity: 3, isFavorite: false)
        let model = BondPortfolioViewModel(store: store, registry: ExchangeRegistry())

        model.removePosition(symbol: "FAV")
        model.removePosition(symbol: "ONLY")
        #expect(model.bonds.isEmpty)
        #expect(try store.bond(symbol: "FAV", exchangeIDRaw: "moex") != nil)   // still a favorite
        #expect(try store.bond(symbol: "ONLY", exchangeIDRaw: "moex") == nil)  // orphan purged
    }

    @Test("The calendar merges held bonds by date, scaled by quantity")
    func calendarMerging() throws {
        try addBond(symbol: "A", name: "Бонд А", flows: [
            BondCashFlow(date: mskDay(2026, 8, 10), amount: 30, kind: .coupon),
            BondCashFlow(date: mskDay(2026, 9, 9), amount: 1000, kind: .principal),
        ], quantity: 10)
        try addBond(symbol: "B", name: "Бонд Б", flows: [
            BondCashFlow(date: mskDay(2026, 8, 10), amount: 40, kind: .coupon),
            BondCashFlow(date: mskDay(2026, 8, 25), amount: 40, kind: .coupon),
        ], quantity: 5)

        let model = BondPortfolioViewModel(store: store, registry: ExchangeRegistry())
        let months = model.monthSections(now: now)

        // August (two dates) and September (one).
        #expect(months.count == 2)
        #expect(months[0].payments.count == 2)
        // 10×30 + 5×40 on the shared date, sources merged and sorted.
        #expect(months[0].payments[0].amount == 500)
        #expect(months[0].payments[0].sources == ["Бонд А", "Бонд Б"])
        #expect(months[0].payments[1].amount == 200)
        #expect(months[1].payments[0].amount == 10_000)
        // Month totals feed the section footers.
        #expect(months[0].total == 700)
        #expect(months[1].total == 10_000)

        #expect(model.totalIncome(now: now) == 10_700)
        #expect(model.nextPayment(now: now)?.date == mskDay(2026, 8, 10))
    }

    @Test("Missing schedules are fetched and cached on load")
    func loadsMissingSchedules() async throws {
        try addBond(symbol: "A", name: "Бонд А", quantity: 3)
        let flows = [BondCashFlow(date: mskDay(2026, 8, 10), amount: 30, kind: .coupon)]
        let registry = ExchangeRegistry(adapters: [FakeBondAdapter(flowsBySymbol: ["A": flows])])

        let model = BondPortfolioViewModel(store: store, registry: registry)
        await model.loadMissingSchedules(now: now)

        #expect(try store.bond(symbol: "A", exchangeIDRaw: "moex")?.cashFlows() == flows)
        #expect(model.monthSections(now: now).count == 1)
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
