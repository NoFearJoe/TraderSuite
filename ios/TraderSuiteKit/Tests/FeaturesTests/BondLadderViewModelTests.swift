import Testing
import Foundation
import SwiftData
import Core
import ExchangeKit
import Persistence
@testable import Features

private func d(_ s: String) -> Decimal { Decimal(string: s)! }

private func mskDay(_ y: Int, _ m: Int, _ day: Int) -> Date {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "Europe/Moscow")!
    return cal.date(from: DateComponents(year: y, month: m, day: day))!
}

private let now = mskDay(2026, 7, 5)

@MainActor
@Suite("Bond ladder strategy")
struct BondLadderViewModelTests {
    let container: ModelContainer
    let ladderStore: LadderStore
    let bondStore: BondStore
    let portfolioStore: PortfolioStore
    let portfolio: BondPortfolioEntity

    init() throws {
        container = try PersistenceContainer.make(inMemory: true)
        ladderStore = LadderStore(context: container.mainContext)
        bondStore = BondStore(context: container.mainContext)
        portfolioStore = PortfolioStore(context: container.mainContext)
        portfolio = try portfolioStore.createPortfolio(name: "Тестовый", exchangeIDRaw: "moex")
    }

    private func summary(
        symbol: String,
        name: String,
        maturity: Date?,
        face: Decimal = 1000
    ) -> BondSummary {
        BondSummary(
            symbol: symbol, isin: symbol, displayName: name, faceValue: face,
            currencyCode: "RUB", couponValue: nil, couponPercent: nil,
            couponPeriodDays: nil, nextCouponDate: nil, maturityDate: maturity,
            offerDate: nil, buybackPrice: nil, accruedInterest: nil,
            listingLevel: 1, category: .government
        )
    }

    /// Bond cache row + a position in the test portfolio.
    private func addPosition(
        symbol: String,
        name: String,
        maturity: Date?,
        quantity: Int,
        price: Decimal = 0
    ) throws {
        try bondStore.add(
            exchangeIDRaw: "moex", symbol: symbol, isin: symbol, displayName: name,
            currencyCode: "RUB", faceValue: 1000, couponValue: nil, couponPercent: nil,
            couponPeriodDays: 0, nextCouponDate: nil, maturityDate: maturity,
            offerDate: nil, buybackPrice: nil, accruedInterest: nil, isFavorite: false
        )
        try portfolioStore.upsertPosition(
            portfolioID: portfolio.id, exchangeIDRaw: "moex",
            symbol: symbol, displayName: name, quantity: quantity,
            price: price > 0 ? price : nil, now: now
        )
    }

    private func makeEditor(_ ladder: BondLadderEntity) -> LadderEditorViewModel {
        LadderEditorViewModel(
            ladder: ladder,
            store: ladderStore,
            portfolioStore: portfolioStore,
            bondStore: bondStore,
            registry: ExchangeRegistry()
        )
    }

    // MARK: Grid math

    @Test("Rung targets step by months from the start date")
    func targetDates() {
        let targets = LadderGrid.targetDates(start: now, stepMonths: 6, rungCount: 3)
        #expect(targets == [
            mskDay(2027, 1, 5), mskDay(2027, 7, 5), mskDay(2028, 1, 5),
        ])
    }

    // MARK: Creation from the portfolio

    @Test("The ladder is created from THIS portfolio's positions")
    func createFromPortfolio() throws {
        // Matures near rung 1 (2027-07-05) of a 2-year / 6-month ladder.
        try addPosition(
            symbol: "NEAR", name: "Близкая",
            maturity: mskDay(2027, 7, 20), quantity: 5, price: d("990.5")
        )
        // Far outside the 2-year grid — stays unassigned.
        try addPosition(
            symbol: "FAR", name: "Дальняя",
            maturity: mskDay(2041, 5, 15), quantity: 3
        )
        // Another portfolio's position must NOT leak in.
        let other = try portfolioStore.createPortfolio(name: "Другой", exchangeIDRaw: "moex")
        try portfolioStore.upsertPosition(
            portfolioID: other.id, exchangeIDRaw: "moex",
            symbol: "ALIEN", displayName: "Чужая", quantity: 1
        )

        let ladder = try #require(LadderStrategy.createLadder(
            for: portfolio, termYears: 2, stepMonths: 6,
            ladderStore: ladderStore, portfolioStore: portfolioStore,
            bondStore: bondStore, now: now
        ))
        #expect(ladder.portfolioID == portfolio.id)
        #expect(try ladderStore.ladder(forPortfolio: portfolio.id)?.id == ladder.id)

        let editor = makeEditor(ladder)
        #expect(editor.bonds(inRung: 1).map(\.symbol) == ["NEAR"])
        #expect(editor.bonds(inRung: 1).first?.priceString == "990.5")
        let seated = Set((0..<ladder.rungCount).flatMap { editor.bonds(inRung: $0).map(\.symbol) })
        #expect(!seated.contains("FAR"))
        #expect(!seated.contains("ALIEN"))
        // The left-out position is visible, not silently dropped.
        #expect(editor.unassignedPositions.map(\.symbol) == ["FAR"])
    }

    // MARK: Draft semantics

    @Test("Ladder edits stay a draft; reset re-seeds from the portfolio")
    func resetToPortfolio() throws {
        try addPosition(
            symbol: "NEAR", name: "Близкая",
            maturity: mskDay(2027, 7, 20), quantity: 5, price: d("990.5")
        )
        let ladder = try #require(LadderStrategy.createLadder(
            for: portfolio, termYears: 2, stepMonths: 6,
            ladderStore: ladderStore, portfolioStore: portfolioStore,
            bondStore: bondStore, now: now
        ))
        let editor = makeEditor(ladder)

        // Draft edit: throw the seeded bond away.
        editor.removeBond(at: 0, inRung: 1)
        #expect(editor.bonds(inRung: 1).isEmpty)
        // The portfolio is untouched.
        #expect(try portfolioStore.position(symbol: "NEAR", portfolioID: portfolio.id)?.quantity == 5)

        editor.resetToPortfolio()
        #expect(editor.bonds(inRung: 1).map(\.symbol) == ["NEAR"])
    }

    @Test("Apply replaces the portfolio with the ladder's allocation")
    func applyToPortfolio() throws {
        try addPosition(
            symbol: "NEAR", name: "Близкая",
            maturity: mskDay(2027, 7, 20), quantity: 5, price: d("1000")
        )
        try addPosition(
            symbol: "FAR", name: "Дальняя",
            maturity: mskDay(2041, 5, 15), quantity: 3
        )
        let ladder = try #require(LadderStrategy.createLadder(
            for: portfolio, termYears: 1, stepMonths: 6,
            ladderStore: ladderStore, portfolioStore: portfolioStore,
            bondStore: bondStore, now: mskDay(2026, 7, 20)
        ))                                                 // 2 rungs; NEAR -> rung 1
        let editor = makeEditor(ladder)
        #expect(!editor.applyToPortfolio(now: now))        // no budget yet -> no-op

        editor.setBudget("100000")
        #expect(editor.applyToPortfolio(now: now))

        // NEAR got its allocated quantity: rung slice 50 000 / 1000 = 50.
        #expect(try portfolioStore.position(symbol: "NEAR", portfolioID: portfolio.id)?.quantity == 50)
        // FAR was outside the ladder — removed from the portfolio.
        #expect(try portfolioStore.position(symbol: "FAR", portfolioID: portfolio.id) == nil)
    }

    @Test("Apply can keep the bonds outside the ladder")
    func applyKeepingUnassigned() throws {
        try addPosition(
            symbol: "NEAR", name: "Близкая",
            maturity: mskDay(2027, 7, 20), quantity: 5, price: d("1000")
        )
        try addPosition(
            symbol: "FAR", name: "Дальняя",
            maturity: mskDay(2041, 5, 15), quantity: 3
        )
        let ladder = try #require(LadderStrategy.createLadder(
            for: portfolio, termYears: 1, stepMonths: 6,
            ladderStore: ladderStore, portfolioStore: portfolioStore,
            bondStore: bondStore, now: mskDay(2026, 7, 20)
        ))
        let editor = makeEditor(ladder)
        // One empty rung out of two — the confirmation warns about it.
        #expect(editor.emptyRungCount == 1)

        editor.setBudget("100000")
        #expect(editor.applyToPortfolio(keepingUnassigned: true, now: now))
        #expect(try portfolioStore.position(symbol: "NEAR", portfolioID: portfolio.id)?.quantity == 50)
        // FAR survived: the user chose to keep the unassigned bonds.
        #expect(try portfolioStore.position(symbol: "FAR", portfolioID: portfolio.id)?.quantity == 3)
    }

    @Test("Deleting the strategy removes the ladder, not the portfolio")
    func deleteStrategy() throws {
        try addPosition(
            symbol: "NEAR", name: "Близкая",
            maturity: mskDay(2027, 7, 20), quantity: 5
        )
        let ladder = try #require(LadderStrategy.createLadder(
            for: portfolio, termYears: 1, stepMonths: 6,
            ladderStore: ladderStore, portfolioStore: portfolioStore,
            bondStore: bondStore, now: now
        ))
        let editor = makeEditor(ladder)
        #expect(editor.deleteStrategy())
        #expect(try ladderStore.ladder(forPortfolio: portfolio.id) == nil)
        #expect(try portfolioStore.positions(in: portfolio.id).count == 1)
    }

    @Test("Deleting the strategy converts a strategy-managed portfolio to manual")
    func deleteStrategyConvertsManagedToManual() throws {
        let managed = try portfolioStore.createPortfolio(
            name: "По стратегии", exchangeIDRaw: "moex", isStrategyManaged: true
        )
        let ladder = try #require(LadderStrategy.createLadder(
            for: managed, termYears: 1, stepMonths: 6,
            ladderStore: ladderStore, portfolioStore: portfolioStore,
            bondStore: bondStore, now: now
        ))
        let editor = makeEditor(ladder)
        #expect(editor.deleteStrategy())
        #expect(managed.isStrategyManaged == false)
    }

    @Test("A rung bond added via the picker gets a cache row for later")
    func addBondCreatesCache() throws {
        let ladder = try #require(LadderStrategy.createLadder(
            for: portfolio, termYears: 1, stepMonths: 6,
            ladderStore: ladderStore, portfolioStore: portfolioStore,
            bondStore: bondStore, now: now
        ))
        let editor = makeEditor(ladder)
        editor.addBond(
            summary(symbol: "NEW", name: "Новая", maturity: mskDay(2027, 1, 7)), toRung: 0
        )
        let cache = try #require(try bondStore.bond(symbol: "NEW", exchangeIDRaw: "moex"))
        #expect(!cache.isFavorite)
        #expect(ladder.rungSymbols.contains("NEW"))
        // No market price on the summary — the price falls back to the face
        // and the row is MARKED so the editor shows the warning.
        #expect(editor.bonds(inRung: 0).last?.priceString == "1000")
        #expect(editor.bonds(inRung: 0).last?.isPriceFallback == true)
        #expect(editor.hasFallbackPrices)

        // Typing a price clears the stale warning.
        editor.setPrice("980", bondIndex: 0, rungIndex: 0)
        #expect(editor.bonds(inRung: 0).last?.isPriceFallback == nil)
        #expect(!editor.hasFallbackPrices)
    }

    @Test("A picked bond pre-fills the CURRENT market price (plus НКД), not the face")
    func addBondSeedsMarketPrice() throws {
        let ladder = try #require(LadderStrategy.createLadder(
            for: portfolio, termYears: 1, stepMonths: 6,
            ladderStore: ladderStore, portfolioStore: portfolioStore,
            bondStore: bondStore, now: now
        ))
        let editor = makeEditor(ladder)
        let traded = BondSummary(
            symbol: "TRD", isin: "TRD", displayName: "Торгуемая",
            faceValue: 1000, currencyCode: "RUB", couponValue: d("35"),
            couponPercent: d("7"), couponPeriodDays: 182, nextCouponDate: nil,
            maturityDate: mskDay(2027, 1, 7), offerDate: nil, buybackPrice: nil,
            accruedInterest: d("12.5"), listingLevel: 1, category: .government,
            lastPricePercent: d("95.5")
        )
        editor.addBond(traded, toRung: 0)
        // 1000 × 95.5 % + 12.5 НКД = 967.5; a real market price — no warning.
        #expect(editor.bonds(inRung: 0).first?.priceString == "967.5")
        #expect(editor.bonds(inRung: 0).first?.isPriceFallback == nil)
        #expect(!editor.hasFallbackPrices)
    }

    // MARK: Picker window

    @Test("Rung candidates sit within ±1 week of the target date")
    func pickerWindow() {
        let target = mskDay(2027, 7, 5)
        let bonds = [
            summary(symbol: "IN", name: "В окне", maturity: mskDay(2027, 7, 9)),
            summary(symbol: "EDGE", name: "На границе", maturity: mskDay(2027, 7, 12)),
            summary(symbol: "OUT", name: "Вне окна", maturity: mskDay(2027, 7, 20)),
            summary(symbol: "NODATE", name: "Без даты", maturity: nil),
        ]
        let all = LadderEditorViewModel.candidates(in: bonds, target: target, query: "")
        #expect(all.map(\.symbol) == ["IN", "EDGE"])      // nearest first

        let searched = LadderEditorViewModel.candidates(in: bonds, target: target, query: "гран")
        #expect(searched.map(\.symbol) == ["EDGE"])
    }

    // MARK: Allocation

    @Test("The budget splits across ALL rungs; a rung's slice splits across its bonds")
    func allocation() throws {
        let ladder = try #require(LadderStrategy.createLadder(
            for: portfolio, termYears: 1, stepMonths: 6,
            ladderStore: ladderStore, portfolioStore: portfolioStore,
            bondStore: bondStore, now: now
        ))                                                 // 2 rungs
        let editor = makeEditor(ladder)
        editor.setBudget("100000")
        #expect(editor.output == nil)                      // no bonds seated yet

        editor.addBond(summary(symbol: "A", name: "А", maturity: mskDay(2027, 1, 7)), toRung: 0)
        editor.addBond(summary(symbol: "B", name: "Б", maturity: mskDay(2027, 1, 3)), toRung: 0)
        editor.setPrice("1000", bondIndex: 0, rungIndex: 0)
        editor.setPrice("1000", bondIndex: 1, rungIndex: 0)

        let output = try #require(editor.output)
        // 50,000 per rung; rung 0 splits its slice across two bonds: 25 each.
        #expect(output.perRungBudget == 50_000)
        #expect(output.rungAllocations.count == 1)         // the empty rung is a gap, not a row
        #expect(output.rungAllocations[0].entries.map(\.1) == [25, 25])
        #expect(output.rungAllocations[0].cost == 50_000)
        #expect(output.totalCost == 50_000)
        #expect(output.remainder == 50_000)                // the empty rung's slice stays unspent

        // An invalid price on any seated bond kills the output.
        editor.setPrice("", bondIndex: 1, rungIndex: 0)
        #expect(editor.output == nil)
    }
}
