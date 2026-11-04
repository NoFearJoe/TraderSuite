import Testing
import Foundation
import SwiftData
import Core
@testable import Persistence

private func d(_ s: String) -> Decimal { Decimal(string: s)! }

@MainActor
@Suite("Portfolio store")
struct PortfolioStoreTests {
    let container: ModelContainer
    let store: PortfolioStore

    init() throws {
        container = try PersistenceContainer.make(inMemory: true)
        store = PortfolioStore(context: container.mainContext)
    }

    @Test("Portfolios are per exchange, oldest first")
    func portfolioCRUD() throws {
        let first = try store.createPortfolio(
            name: "Мой портфель", exchangeIDRaw: "moex",
            now: Date(timeIntervalSince1970: 1_000)
        )
        try store.createPortfolio(
            name: "Пенсионный", exchangeIDRaw: "moex",
            now: Date(timeIntervalSince1970: 2_000)
        )
        #expect(try store.portfolios(forExchange: "moex").map(\.name)
            == ["Мой портфель", "Пенсионный"])

        try store.rename(first, to: "Основной")
        #expect(try store.portfolios(forExchange: "moex").first?.name == "Основной")
    }

    @Test("Positions upsert per (portfolio, symbol); a nil price keeps the stored one")
    func positionUpsert() throws {
        let portfolio = try store.createPortfolio(name: "П", exchangeIDRaw: "moex")
        try store.upsertPosition(
            portfolioID: portfolio.id, exchangeIDRaw: "moex",
            symbol: "SU26238RMFS4", displayName: "ОФЗ 26238",
            quantity: 10, price: d("547.5")
        )
        try store.upsertPosition(
            portfolioID: portfolio.id, exchangeIDRaw: "moex",
            symbol: "SU26238RMFS4", displayName: "ОФЗ 26238",
            quantity: 12, price: nil
        )
        let positions = try store.positions(in: portfolio.id)
        #expect(positions.count == 1)
        #expect(positions.first?.quantity == 12)
        #expect(positions.first?.purchasePricePerBond == d("547.5"))
    }

    @Test("The same bond holds independent positions in different portfolios")
    func independentPortfolios() throws {
        let main = try store.createPortfolio(name: "Основной", exchangeIDRaw: "moex")
        let pension = try store.createPortfolio(name: "Пенсионный", exchangeIDRaw: "moex")
        try store.upsertPosition(
            portfolioID: main.id, exchangeIDRaw: "moex",
            symbol: "A", displayName: "А", quantity: 10
        )
        try store.upsertPosition(
            portfolioID: pension.id, exchangeIDRaw: "moex",
            symbol: "A", displayName: "А", quantity: 3
        )
        #expect(try store.position(symbol: "A", portfolioID: main.id)?.quantity == 10)
        #expect(try store.position(symbol: "A", portfolioID: pension.id)?.quantity == 3)
        #expect(try store.allPositions(forExchange: "moex").count == 2)
        #expect(try store.positionSymbols(forExchange: "moex") == ["A"])
    }

    @Test("Duplicating a MANUAL portfolio copies the positions, not the ladder")
    func duplicate() throws {
        let original = try store.createPortfolio(name: "Основной", exchangeIDRaw: "moex")
        try store.upsertPosition(
            portfolioID: original.id, exchangeIDRaw: "moex",
            symbol: "A", displayName: "А", quantity: 10, price: d("990.5")
        )
        let ladderStore = LadderStore(context: container.mainContext)
        try ladderStore.create(
            exchangeIDRaw: "moex", portfolioID: original.id, name: "Лестница",
            startDate: Date(), stepMonths: 6, rungCount: 4
        )

        let copy = try store.duplicatePortfolio(original, name: "Основной (копия)")
        let copied = try store.positions(in: copy.id)
        #expect(copied.map(\.symbol) == ["A"])
        #expect(copied.first?.quantity == 10)
        #expect(copied.first?.purchasePricePerBond == d("990.5"))
        // The ladder stays with the original; the original is untouched.
        #expect(try ladderStore.ladder(forPortfolio: copy.id) == nil)
        #expect(try store.positions(in: original.id).count == 1)
    }

    @Test("Duplicating a strategy-managed portfolio copies the flag and the strategy drafts")
    func duplicateManaged() throws {
        let original = try store.createPortfolio(
            name: "По стратегии", exchangeIDRaw: "moex", isStrategyManaged: true
        )
        try store.upsertPosition(
            portfolioID: original.id, exchangeIDRaw: "moex",
            symbol: "A", displayName: "А", quantity: 10
        )
        let ladderStore = LadderStore(context: container.mainContext)
        let rungsJSON = Data("[[]]".utf8)
        try ladderStore.create(
            exchangeIDRaw: "moex", portfolioID: original.id, name: "Лестница",
            startDate: Date(), stepMonths: 6, rungCount: 4,
            budget: d("100000"), rungsJSON: rungsJSON
        )
        let strategyStore = BondStrategyStore(context: container.mainContext)
        let payload = Data("{}".utf8)
        try strategyStore.create(
            exchangeIDRaw: "moex", portfolioID: original.id,
            kindRaw: "bullet", name: "Пуля", budget: d("50000"), payloadJSON: payload
        )

        let copy = try store.duplicatePortfolio(original, name: "Копия")
        #expect(copy.isStrategyManaged)
        #expect(try store.positions(in: copy.id).map(\.symbol) == ["A"])
        let copiedLadder = try #require(try ladderStore.ladder(forPortfolio: copy.id))
        #expect(copiedLadder.budget == d("100000"))
        #expect(copiedLadder.rungsJSON == rungsJSON)
        let copiedStrategies = try strategyStore.strategies(forPortfolio: copy.id)
        #expect(copiedStrategies.map(\.kindRaw) == ["bullet"])
        #expect(copiedStrategies.first?.payloadJSON == payload)
        // The original keeps its own drafts.
        #expect(try ladderStore.ladder(forPortfolio: original.id) != nil)
        #expect(try strategyStore.strategies(forPortfolio: original.id).count == 1)
    }

    @Test("Pre-split portfolios carrying a strategy draft migrate to strategy-managed once")
    func strategyManagedMigration() throws {
        let withLadder = try store.createPortfolio(name: "С лестницей", exchangeIDRaw: "moex")
        let plain = try store.createPortfolio(name: "Обычный", exchangeIDRaw: "moex")
        let ladderStore = LadderStore(context: container.mainContext)
        try ladderStore.create(
            exchangeIDRaw: "moex", portfolioID: withLadder.id, name: "Лестница",
            startDate: Date(), stepMonths: 6, rungCount: 4
        )

        #expect(try store.migrateStrategyManagedIfNeeded(exchangeIDRaw: "moex"))
        #expect(withLadder.isStrategyManaged)
        #expect(!plain.isStrategyManaged)
        // Idempotent: a second run changes nothing.
        #expect(try !store.migrateStrategyManagedIfNeeded(exchangeIDRaw: "moex"))
    }

    @Test("setStrategyManaged flips the portfolio type")
    func setManaged() throws {
        let portfolio = try store.createPortfolio(
            name: "П", exchangeIDRaw: "moex", isStrategyManaged: true
        )
        try store.setStrategyManaged(portfolio, false)
        #expect(try store.portfolio(id: portfolio.id)?.isStrategyManaged == false)
    }

    @Test("Deleting a portfolio cascades to its positions and its ladder")
    func cascadeDelete() throws {
        let portfolio = try store.createPortfolio(name: "П", exchangeIDRaw: "moex")
        try store.upsertPosition(
            portfolioID: portfolio.id, exchangeIDRaw: "moex",
            symbol: "A", displayName: "А", quantity: 5
        )
        let ladderStore = LadderStore(context: container.mainContext)
        try ladderStore.create(
            exchangeIDRaw: "moex", portfolioID: portfolio.id, name: "Лестница",
            startDate: Date(), stepMonths: 6, rungCount: 4
        )

        try store.deletePortfolio(portfolio)
        #expect(try store.portfolios(forExchange: "moex").isEmpty)
        #expect(try store.allPositions(forExchange: "moex").isEmpty)
        #expect(try ladderStore.ladder(forPortfolio: portfolio.id) == nil)
    }

    @Test("hasPosition sees only live (quantity > 0) positions")
    func hasPosition() throws {
        let portfolio = try store.createPortfolio(name: "П", exchangeIDRaw: "moex")
        let position = try store.upsertPosition(
            portfolioID: portfolio.id, exchangeIDRaw: "moex",
            symbol: "A", displayName: "А", quantity: 5
        )
        #expect(try store.hasPosition(symbol: "A", exchangeIDRaw: "moex"))
        try store.setQuantity(position, quantity: 0)
        #expect(try !store.hasPosition(symbol: "A", exchangeIDRaw: "moex"))
    }

    @Test("Legacy holdings migrate once into a default portfolio")
    func migration() throws {
        let context = container.mainContext
        let legacy = BondEntity(
            exchangeIDRaw: "moex", symbol: "SU26238RMFS4", isin: "RU000A1038V6",
            displayName: "ОФЗ 26238", currencyCode: "RUB", faceValue: 1000
        )
        legacy.quantityHeld = 7
        legacy.purchasePricePerBond = d("547.5")
        context.insert(legacy)
        try context.save()

        #expect(try store.migrateLegacyHoldingsIfNeeded(
            exchangeIDRaw: "moex", defaultName: "Мой портфель"
        ))
        let portfolios = try store.portfolios(forExchange: "moex")
        #expect(portfolios.map(\.name) == ["Мой портфель"])
        let positions = try store.positions(in: portfolios[0].id)
        #expect(positions.map(\.symbol) == ["SU26238RMFS4"])
        #expect(positions.first?.quantity == 7)
        #expect(positions.first?.purchasePricePerBond == d("547.5"))
        // Legacy fields are zeroed so the migration never repeats.
        #expect(legacy.quantityHeld == 0)
        #expect(try !store.migrateLegacyHoldingsIfNeeded(
            exchangeIDRaw: "moex", defaultName: "Мой портфель"
        ))
    }
}
