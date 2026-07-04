import Foundation
import Core

/// Lightweight description of a listed bond, returned when listing the market.
/// The full payment schedule is fetched separately as `[BondCashFlow]`.
public struct BondSummary: Sendable, Hashable {
    public let symbol: String            // exchange id, e.g. MOEX SECID
    public let isin: String?
    public let displayName: String
    /// Current face value per bond (amortized bonds shrink it over time).
    public let faceValue: Decimal
    public let currencyCode: String
    /// Money per coupon payment; nil when the exchange does not publish it
    /// (e.g. an unknown future floater coupon).
    public let couponValue: Decimal?
    /// Annual coupon rate in percent (e.g. 8.15).
    public let couponPercent: Decimal?
    public let couponPeriodDays: Int?
    public let nextCouponDate: Date?
    public let maturityDate: Date?
    /// Offer (put) date and its buyback price, when the issue has one.
    public let offerDate: Date?
    public let buybackPrice: Decimal?
    /// Accrued coupon (НКД) per bond, when the exchange publishes it.
    public let accruedInterest: Decimal?
    /// Exchange listing level (MOEX: 1 = highest reliability tier, 3 = lowest);
    /// nil when the exchange has no such concept.
    public let listingLevel: Int?

    public init(
        symbol: String,
        isin: String?,
        displayName: String,
        faceValue: Decimal,
        currencyCode: String,
        couponValue: Decimal?,
        couponPercent: Decimal?,
        couponPeriodDays: Int?,
        nextCouponDate: Date?,
        maturityDate: Date?,
        offerDate: Date?,
        buybackPrice: Decimal?,
        accruedInterest: Decimal?,
        listingLevel: Int? = nil
    ) {
        self.symbol = symbol
        self.isin = isin
        self.displayName = displayName
        self.faceValue = faceValue
        self.currencyCode = currencyCode
        self.couponValue = couponValue
        self.couponPercent = couponPercent
        self.couponPeriodDays = couponPeriodDays
        self.nextCouponDate = nextCouponDate
        self.maturityDate = maturityDate
        self.offerDate = offerDate
        self.buybackPrice = buybackPrice
        self.accruedInterest = accruedInterest
        self.listingLevel = listingLevel
    }
}

/// Optional adapter capability: exchanges with a bond market. Check with
/// `adapter as? any BondProviding` — exchanges without one (e.g. pure
/// derivatives venues) simply don't conform, and the feature stays hidden.
public protocol BondProviding: Sendable {
    /// List bonds tradable on this exchange.
    func fetchBonds() async throws -> [BondSummary]

    /// Full payment schedule (coupons + amortizations + redemption) per bond,
    /// ready for `Core.BondMath`. Coupons whose value the exchange has not yet
    /// determined (floaters) are omitted.
    func fetchBondCashFlows(symbol: String) async throws -> [BondCashFlow]
}
