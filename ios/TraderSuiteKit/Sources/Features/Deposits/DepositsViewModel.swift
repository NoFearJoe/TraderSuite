import Foundation
import Observation
import Core
import ExchangeKit
import Persistence

/// Drives the deposit-management screen over a `DepositStore`. Pure of SwiftUI
/// so it can be unit-tested with an in-memory store.
///
/// Deposits are scoped per (exchange, instrument class): the futures screens
/// see futures money, the options screens see options money.
@MainActor
@Observable
public final class DepositsViewModel {
    private let store: DepositStore
    public let assetClass: DepositAssetClass

    /// The exchange whose deposits are shown; changing it reloads the list.
    public var exchangeFilter: ExchangeID {
        didSet { reload() }
    }

    public private(set) var deposits: [DepositEntity] = []
    public var errorMessage: String?

    public init(
        store: DepositStore,
        exchangeFilter: ExchangeID,
        assetClass: DepositAssetClass = .futures
    ) {
        self.store = store
        self.exchangeFilter = exchangeFilter
        self.assetClass = assetClass
        reload()
    }

    public func reload() {
        do {
            deposits = try store.deposits(
                forExchange: exchangeFilter.rawValue,
                assetClass: assetClass
            )
        } catch {
            errorMessage = String(localized: "error_load_deposits")
        }
    }

    /// Validate and create a deposit in the model's class. Returns the new
    /// entity, or nil on invalid input (with `errorMessage` set).
    @discardableResult
    public func addDeposit(
        name: String,
        exchange: ExchangeID,
        balanceText: String
    ) -> DepositEntity? {
        guard let balance = validate(balanceText) else { return nil }
        let trimmedName = name.trimmingCharacters(in: .whitespaces)
        do {
            let deposit = try store.add(
                name: trimmedName.isEmpty ? exchange.displayName : trimmedName,
                exchangeIDRaw: exchange.rawValue,
                assetClass: assetClass,
                balance: balance,
                currencyCode: exchange.currencyCode
            )
            errorMessage = nil
            reload()
            return deposit
        } catch {
            errorMessage = String(localized: "error_save_deposit")
            return nil
        }
    }

    /// Apply edits to an existing deposit. Returns false on invalid input.
    @discardableResult
    public func updateDeposit(
        _ deposit: DepositEntity,
        name: String,
        balanceText: String
    ) -> Bool {
        guard let balance = validate(balanceText) else { return false }
        let trimmedName = name.trimmingCharacters(in: .whitespaces)
        deposit.name = trimmedName.isEmpty ? deposit.name : trimmedName
        deposit.balance = balance
        do {
            try store.save()
            errorMessage = nil
            reload()
            return true
        } catch {
            errorMessage = String(localized: "error_save_changes")
            return false
        }
    }

    public func delete(_ deposit: DepositEntity) {
        do {
            try store.delete(deposit)
            reload()
        } catch {
            errorMessage = String(localized: "error_delete_deposit")
        }
    }

    public func delete(at offsets: IndexSet) {
        for index in offsets where deposits.indices.contains(index) {
            delete(deposits[index])
        }
    }

    private func validate(_ balanceText: String) -> Decimal? {
        guard let balance = parseDecimal(balanceText), balance > 0 else {
            errorMessage = String(localized: "error_balance_positive")
            return nil
        }
        return balance
    }
}
