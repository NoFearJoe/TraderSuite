import Foundation

/// Call or put.
public enum OptionType: String, Sendable, Hashable, CaseIterable {
    case call
    case put
}

/// One leg of an option position or strategy.
///
/// Prices, strikes and premiums are all in the same unit (price points of the
/// underlying, or money — the math does not care as long as they agree).
/// For futures options in points, multiply results by the contract's point
/// value (stepPrice / minStep) to get money.
public struct OptionLeg: Sendable, Hashable {
    public enum Kind: Sendable, Hashable {
        case option(OptionType, strike: Decimal)
        /// The underlying itself (e.g. a futures contract) at its entry price —
        /// lets strategies like a covered call include the base position.
        case underlying(entryPrice: Decimal)
    }

    public let kind: Kind
    /// `.long` = bought, `.short` = sold/written.
    public let side: TradeDirection
    /// Premium per contract: paid when long, received when short. 0 for underlying legs.
    public let premium: Decimal
    public let quantity: Int

    public init(kind: Kind, side: TradeDirection, premium: Decimal, quantity: Int) {
        self.kind = kind
        self.side = side
        self.premium = premium
        self.quantity = quantity
    }
}
