import Foundation
import Core

/// Lightweight description of a listed option, returned when listing a chain.
public struct OptionSummary: Sendable, Hashable {
    public let symbol: String            // exchange id, e.g. MOEX SECID
    public let displayName: String
    public let type: OptionType
    public let strike: Decimal
    /// The specific underlying contract, e.g. futures SECID "SiU6".
    public let underlyingSymbol: String
    /// The underlying's family (MOEX ASSETCODE, e.g. "Si") — what a chain is keyed by.
    public let underlyingFamily: String
    public let expiration: Date?
    public let minStep: Decimal
    public let stepPrice: Decimal
    /// Buyer's initial margin per contract (margined options; MOEX IMBUY).
    public let marginBuy: Decimal?
    /// Seller's (uncovered) initial margin per contract (MOEX IMNP).
    public let marginSell: Decimal?
    public let exchangeFeePerSide: Decimal
    public let exerciseFee: Decimal

    public init(
        symbol: String,
        displayName: String,
        type: OptionType,
        strike: Decimal,
        underlyingSymbol: String,
        underlyingFamily: String,
        expiration: Date?,
        minStep: Decimal,
        stepPrice: Decimal,
        marginBuy: Decimal?,
        marginSell: Decimal?,
        exchangeFeePerSide: Decimal,
        exerciseFee: Decimal
    ) {
        self.symbol = symbol
        self.displayName = displayName
        self.type = type
        self.strike = strike
        self.underlyingSymbol = underlyingSymbol
        self.underlyingFamily = underlyingFamily
        self.expiration = expiration
        self.minStep = minStep
        self.stepPrice = stepPrice
        self.marginBuy = marginBuy
        self.marginSell = marginSell
        self.exchangeFeePerSide = exchangeFeePerSide
        self.exerciseFee = exerciseFee
    }
}

/// Optional adapter capability: exchanges that list options.
/// Check with `adapter as? any OptionChainProviding`.
public protocol OptionChainProviding: Sendable {
    /// All listed options on an underlying asset family (e.g. "Si"),
    /// across strikes, types and expirations.
    func fetchOptionChain(underlyingAsset: String) async throws -> [OptionSummary]
}
