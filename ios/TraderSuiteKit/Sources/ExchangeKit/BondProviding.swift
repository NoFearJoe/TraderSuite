import Foundation
import Core

/// Issuer category of a bond, for iconography and (later) filtering.
/// Coarse on purpose — exchanges classify differently; adapters map their
/// native codes onto these three.
public enum BondCategory: String, Sendable, Hashable, CaseIterable {
    /// Sovereign debt (MOEX: ОФЗ).
    case government
    /// Regional and municipal issues.
    case regional
    /// Corporate issues, including exchange-listed programs.
    case corporate
}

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
    /// Issuer category; nil when the exchange code didn't map.
    public let category: BondCategory?
    /// Current market price in percent of face (last trade, falling back to
    /// the weighted average); nil when the bond hasn't traded.
    public let lastPricePercent: Decimal?
    /// Day change of the price in percent; nil when unknown.
    public let priceChangePercent: Decimal?
    /// The yield the exchange quotes at the market price, in percent, to the offer when
    /// `yieldToOffer` else to maturity (MOEX `marketdata_yields.EFFECTIVEYIELD`); nil when not quoted.
    public var yieldPercent: Decimal?
    public var yieldToOffer: Bool = false
    /// Macaulay duration in days as the exchange quotes it (MOEX `DURATION`); nil when not quoted.
    public var durationDays: Int?
    /// Spread to the government zero-coupon curve in basis points (MOEX `GSPREADBP`).
    public var spreadBp: Int?
    /// How the coupon is set; nil when the exchange doesn't say.
    public var couponType: BondCouponType?
    /// True when the face is repaid in parts before maturity; nil when the exchange doesn't say.
    public var isAmortizing: Bool?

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
        listingLevel: Int? = nil,
        category: BondCategory? = nil,
        lastPricePercent: Decimal? = nil,
        priceChangePercent: Decimal? = nil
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
        self.category = category
        self.lastPricePercent = lastPricePercent
        self.priceChangePercent = priceChangePercent
    }
}

/// How a bond's coupon is set: known/fixed, tied to a rate (key rate, RUONIA), or indexed to CPI.
public enum BondCouponType: String, Sendable, Hashable, CaseIterable {
    case fixed, floating, indexed
}

/// Who owes a bond: the exchange's own issuer id and the name it publishes.
public struct BondIssuer: Sendable, Hashable {
    public let id: String
    public let name: String

    public init(id: String, name: String) {
        self.id = id
        self.name = name
    }
}

/// A government zero-coupon yield curve: (term in years, yield in percent) points ascending by term
/// (MOEX: the ОФЗ G-curve, `engines/stock/zcyc` `yearyields`).
public struct YieldCurve: Sendable, Hashable {
    public struct Point: Sendable, Hashable {
        public let years: Double
        public let yieldPercent: Double
        public init(years: Double, yieldPercent: Double) {
            self.years = years
            self.yieldPercent = yieldPercent
        }
    }
    public let points: [Point]
    /// The trading day the curve is for ("yyyy-MM-dd").
    public let date: String?

    public init(points: [Point], date: String?) {
        self.points = points
        self.date = date
    }
}

/// A bond's payment schedule plus what the exchange could NOT tell us: whether
/// some future coupons are still undetermined (floaters/linkers). Yield math
/// over such a schedule is an estimate — the UI must say so.
public struct BondSchedule: Sendable, Hashable {
    /// Dated, valued payments per bond (past and future), ready for `Core.BondMath`.
    public let flows: [BondCashFlow]
    /// True when the exchange lists coupons whose value is not set yet.
    public let hasUndeterminedCoupons: Bool

    public init(flows: [BondCashFlow], hasUndeterminedCoupons: Bool) {
        self.flows = flows
        self.hasUndeterminedCoupons = hasUndeterminedCoupons
    }
}

/// A bond's market quote: price in percent of face + day change in percent.
public struct BondPrice: Sendable, Hashable {
    public let percent: Decimal
    public let changePercent: Decimal?

    public init(percent: Decimal, changePercent: Decimal?) {
        self.percent = percent
        self.changePercent = changePercent
    }
}

/// Optional adapter capability: exchanges with a bond market. Check with
/// `adapter as? any BondProviding` — exchanges without one (e.g. pure
/// derivatives venues) simply don't conform, and the feature stays hidden.
public protocol BondProviding: Sendable {
    /// List bonds tradable on this exchange.
    func fetchBonds() async throws -> [BondSummary]

    /// Current quotes for SPECIFIC bonds — a targeted request (the full
    /// market list is orders of magnitude heavier), for watch-list rows and
    /// pull-to-refresh.
    func fetchBondPrices(symbols: [String]) async throws -> [String: BondPrice]

    /// Fresh reference data for one bond (НКД, next coupon, offer) — used to
    /// refresh a stale snapshot without refetching the whole market list.
    /// nil when the exchange no longer lists the symbol.
    func fetchBond(symbol: String) async throws -> BondSummary?

    /// Full payment schedule (coupons + amortizations + redemption) per bond.
    /// Coupons whose value the exchange has not yet determined are omitted
    /// from `flows` and reported via `hasUndeterminedCoupons`.
    func fetchBondSchedule(symbol: String) async throws -> BondSchedule

    /// The yield convention this market quotes in — the card's YTM must match
    /// the numbers the trader sees in their terminal (MOEX: effective annual;
    /// US Treasuries: semiannual bond-equivalent).
    var yieldCompounding: YieldCompounding { get }
}

public extension BondProviding {
    /// Most markets in the app quote effective annual yields.
    var yieldCompounding: YieldCompounding { .annual }
}

/// Optional bond-market extras (MOEX): the issuers, for the portfolio's concentration, and the
/// government curve. A market without them shows no issuer split and no curve.
public protocol BondIssuerProviding: Sendable {
    /// The issuer of each of `symbols`; symbols the exchange doesn't know are absent.
    func fetchBondIssuers(symbols: [String]) async throws -> [String: BondIssuer]
    /// The market's government zero-coupon curve; nil when it publishes none.
    func fetchYieldCurve() async throws -> YieldCurve?
}
