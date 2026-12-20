import Testing
import Foundation
import SwiftData
import Core
import ExchangeKit
import Persistence
@testable import Features

@MainActor
@Suite("DepositsViewModel")
struct DepositsViewModelTests {
    let container: ModelContainer       // retained for the test's lifetime
    let store: DepositStore
    let model: DepositsViewModel

    init() throws {
        container = try PersistenceContainer.make(inMemory: true)
        store = DepositStore(context: container.mainContext)
        model = DepositsViewModel(store: store, exchangeFilter: .moex)
    }

    @Test("Add stores a deposit in the model's exchange and class")
    func addValid() {
        let created = model.addDeposit(
            name: "Основной", exchange: .moex, balanceText: "1 000 000"
        )
        #expect(created != nil)
        #expect(model.deposits.count == 1)
        #expect(model.deposits.first?.balance == 1_000_000)
        #expect(model.deposits.first?.currencyCode == "RUB")
        #expect(model.deposits.first?.assetClassRaw == "futures")
        #expect(model.errorMessage == nil)
    }

    @Test("Blank name falls back to the exchange name")
    func blankNameDefaults() {
        let created = model.addDeposit(name: "   ", exchange: .moex, balanceText: "500000")
        #expect(created?.name == "MOEX")
    }

    @Test("Rejects a non-positive balance")
    func rejectsBadBalance() {
        let created = model.addDeposit(name: "x", exchange: .moex, balanceText: "0")
        #expect(created == nil)
        #expect(model.deposits.isEmpty)
        #expect(model.errorMessage != nil)
    }

    @Test("Update edits the stored deposit")
    func update() throws {
        let deposit = try #require(
            model.addDeposit(name: "A", exchange: .moex, balanceText: "100")
        )
        let ok = model.updateDeposit(deposit, name: "B", balanceText: "250")
        #expect(ok)
        #expect(model.deposits.first?.name == "B")
        #expect(model.deposits.first?.balance == 250)
    }

    @Test("Delete removes the deposit")
    func delete() throws {
        let deposit = try #require(
            model.addDeposit(name: "A", exchange: .moex, balanceText: "100")
        )
        model.delete(deposit)
        #expect(model.deposits.isEmpty)
    }

    @Test("Deposits are scoped per exchange and per instrument class")
    func scoping() {
        model.addDeposit(name: "Фьючерсный", exchange: .moex, balanceText: "100")

        let options = DepositsViewModel(store: store, exchangeFilter: .moex, assetClass: .options)
        options.addDeposit(name: "Опционный", exchange: .moex, balanceText: "200")

        // Each screen sees only its own class…
        model.reload()
        #expect(model.deposits.map(\.name) == ["Фьючерсный"])
        #expect(options.deposits.map(\.name) == ["Опционный"])
        #expect(options.deposits.first?.assetClassRaw == "options")

        // …and switching the exchange filter rescopes the list.
        options.exchangeFilter = .cme
        #expect(options.deposits.isEmpty)
    }

    @Test("A deposit keeps an optional default risk: blank is none, 0 or over 100 is refused")
    func defaultRisk() throws {
        let deposit = try #require(model.addDeposit(name: "A", exchange: .moex, balanceText: "100000", riskText: "1,5"))
        #expect(deposit.defaultRiskPercent == Decimal(string: "1.5"))
        #expect(model.addDeposit(name: "B", exchange: .moex, balanceText: "1000", riskText: "101") == nil)
        #expect(model.errorMessage != nil)
        #expect(model.updateDeposit(deposit, name: "A", balanceText: "100000", riskText: ""))
        #expect(deposit.defaultRiskPercent == nil)
        #expect(!model.updateDeposit(deposit, name: "A", balanceText: "100000", riskText: "0"))
        // Without a risk text (options money) the risk stays as it is.
        deposit.defaultRiskPercent = 2
        #expect(model.updateDeposit(deposit, name: "A", balanceText: "5000"))
        #expect(deposit.defaultRiskPercent == 2)
    }
}
