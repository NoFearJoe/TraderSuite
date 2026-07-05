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
@Suite("Bond ladder builder")
struct BondLadderViewModelTests {
    let container: ModelContainer
    let ladderStore: LadderStore
    let bondStore: BondStore
    let portfolioStore: PortfolioStore

    init() throws {
        container = try PersistenceContainer.make(inMemory: true)
        ladderStore = LadderStore(context: container.mainContext)
        bondStore = BondStore(context: container.mainContext)
        portfolioStore = PortfolioStore(context: container.mainContext)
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

    // MARK: Grid math

    @Test("Rung targets step by months from the start date")
    func targetDates() {
        let targets = LadderGrid.targetDates(start: now, stepMonths: 6, rungCount: 3)
        #expect(targets == [
            mskDay(2027, 1, 5), mskDay(2027, 7, 5), mskDay(2028, 1, 5),
        ])
    }

    // MARK: Creation

    @Test("A blank ladder derives its rung count from term and step")
    func createBlank() throws {
        let model = LadderListViewModel(store: ladderStore, bondStore: bondStore, portfolioStore: portfolioStore)
        let ladder = try #require(model.createLadder(
            termYears: 5, stepMonths: 6, fromPortfolio: false, now: now
        ))
        #expect(ladder.rungCount == 10)
        #expect(ladder.stepMonths == 6)
        #expect(model.ladders.count == 1)

        let editor = LadderEditorViewModel(
            ladder: ladder, store: ladderStore, registry: ExchangeRegistry()
        )
        #expect(editor.targetDates.count == 10)
        #expect((0..<10).allSatisfy { editor.bonds(inRung: $0).isEmpty })
    }

    @Test("A portfolio-seeded ladder seats positions on their nearest rung")
    func createFromPortfolio() throws {
        // Positions come from portfolios; the maturity comes from the cache row.
        let portfolio = try portfolioStore.createPortfolio(name: "П", exchangeIDRaw: "moex")
        // Matures near rung 1 (2027-07-05) of a 2-year / 6-month ladder.
        try bondStore.add(
            exchangeIDRaw: "moex", symbol: "NEAR", isin: "NEAR", displayName: "Близкая",
            currencyCode: "RUB", faceValue: 1000, couponValue: nil, couponPercent: nil,
            couponPeriodDays: 0, nextCouponDate: nil, maturityDate: mskDay(2027, 7, 20),
            offerDate: nil, buybackPrice: nil, accruedInterest: nil
        )
        try portfolioStore.upsertPosition(
            portfolioID: portfolio.id, exchangeIDRaw: "moex",
            symbol: "NEAR", displayName: "Близкая", quantity: 5, price: d("990.5")
        )
        // Far outside the 2-year grid — must be skipped.
        try bondStore.add(
            exchangeIDRaw: "moex", symbol: "FAR", isin: "FAR", displayName: "Дальняя",
            currencyCode: "RUB", faceValue: 1000, couponValue: nil, couponPercent: nil,
            couponPeriodDays: 0, nextCouponDate: nil, maturityDate: mskDay(2041, 5, 15),
            offerDate: nil, buybackPrice: nil, accruedInterest: nil
        )
        try portfolioStore.upsertPosition(
            portfolioID: portfolio.id, exchangeIDRaw: "moex",
            symbol: "FAR", displayName: "Дальняя", quantity: 3
        )

        let model = LadderListViewModel(store: ladderStore, bondStore: bondStore, portfolioStore: portfolioStore)
        let ladder = try #require(model.createLadder(
            termYears: 2, stepMonths: 6, fromPortfolio: true, now: now
        ))
        let editor = LadderEditorViewModel(
            ladder: ladder, store: ladderStore, registry: ExchangeRegistry()
        )

        let rung1 = editor.bonds(inRung: 1)
        #expect(rung1.map(\.symbol) == ["NEAR"])
        #expect(rung1.first?.priceString == "990.5")      // purchase price seeds
        let allBonds = (0..<ladder.rungCount).flatMap { editor.bonds(inRung: $0) }
        #expect(!allBonds.contains { $0.symbol == "FAR" })
    }

    // MARK: Editing round trip

    @Test("Rung edits persist and survive a fresh editor")
    func editingPersists() throws {
        let list = LadderListViewModel(store: ladderStore, bondStore: bondStore, portfolioStore: portfolioStore)
        let ladder = try #require(list.createLadder(
            termYears: 1, stepMonths: 6, fromPortfolio: false, now: now
        ))

        let editor = LadderEditorViewModel(
            ladder: ladder, store: ladderStore, registry: ExchangeRegistry()
        )
        editor.addBond(
            summary(symbol: "A", name: "А", maturity: mskDay(2027, 1, 7)), toRung: 0
        )
        editor.addBond(  // duplicates are ignored
            summary(symbol: "A", name: "А", maturity: mskDay(2027, 1, 7)), toRung: 0
        )
        editor.setPrice("1017,7", bondIndex: 0, rungIndex: 0)
        editor.setBudget("100000")

        let reopened = LadderEditorViewModel(
            ladder: ladder, store: ladderStore, registry: ExchangeRegistry()
        )
        #expect(reopened.bonds(inRung: 0).count == 1)
        #expect(reopened.bonds(inRung: 0).first?.priceString == "1017,7")
        #expect(reopened.budgetText == "100000")

        reopened.removeBond(at: 0, inRung: 0)
        let again = LadderEditorViewModel(
            ladder: ladder, store: ladderStore, registry: ExchangeRegistry()
        )
        #expect(again.bonds(inRung: 0).isEmpty)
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
        let list = LadderListViewModel(store: ladderStore, bondStore: bondStore, portfolioStore: portfolioStore)
        let ladder = try #require(list.createLadder(
            termYears: 1, stepMonths: 6, fromPortfolio: false, now: now
        ))                                                 // 2 rungs
        let editor = LadderEditorViewModel(
            ladder: ladder, store: ladderStore, registry: ExchangeRegistry()
        )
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
