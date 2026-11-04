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
    /// Reference premium in points, when the feed carries one (Cboe delayed
    /// bid/ask mid). Informational — the card's premium stays typed manually.
    public let referencePremium: Decimal?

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
        exerciseFee: Decimal,
        referencePremium: Decimal? = nil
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
        self.referencePremium = referencePremium
    }
}

/// One underlying that has listed options — a row of the options board.
public struct OptionUnderlying: Sendable, Hashable {
    /// The adapter's chain key (MOEX ASSETCODE "Si", Cboe symbol "_SPX").
    public let family: String
    public let displayName: String
    /// Board metrics when the exchange can compute them cheaply; nil = the
    /// row renders without counts and the chain loads on demand.
    public let optionCount: Int?
    public let expirationCount: Int?
    public let nearestExpiration: Date?

    public init(
        family: String,
        displayName: String,
        optionCount: Int? = nil,
        expirationCount: Int? = nil,
        nearestExpiration: Date? = nil
    ) {
        self.family = family
        self.displayName = displayName
        self.optionCount = optionCount
        self.expirationCount = expirationCount
        self.nearestExpiration = nearestExpiration
    }
}

/// Optional adapter capability: exchanges that list options.
/// Check with `adapter as? any OptionChainProviding`.
///
/// The board is UNDERLYING-first (list the underlyings, then fetch one
/// chain on demand): MOEX can only fetch its whole board at once (the
/// adapter caches it), while Cboe can only fetch per underlying — this
/// shape serves both.
public protocol OptionChainProviding: Sendable {
    /// Underlyings with listed options — the board's rows.
    func fetchOptionUnderlyings() async throws -> [OptionUnderlying]

    /// All listed options on one underlying (strikes × types × expirations).
    func fetchOptionChain(underlyingAsset: String) async throws -> [OptionSummary]

    /// The current price of an option's underlying (live trade, else the
    /// settlement/close), in price points. Nil when the exchange has no
    /// quote. Used to prefill — never overwrite — the manually-editable
    /// price field on the option card.
    func fetchUnderlyingPrice(symbol: String) async throws -> Decimal?
}
