import Foundation

/// One future payment of a bond, per one bond (not per lot).
/// Schedules come from an exchange adapter (e.g. MOEX ISS `bondization`)
/// or are entered by hand; the math in `BondMath` is the same either way.
public struct BondCashFlow: Sendable, Hashable {
    public enum Kind: Sendable, Hashable {
        /// Coupon payment.
        case coupon
        /// Principal return: amortization, final redemption or an offer buyback.
        case principal
    }

    public let date: Date
    /// Money paid per bond on `date`, in the bond's currency.
    public let amount: Decimal
    public let kind: Kind
    /// True when the amount is an estimate — e.g. a floater coupon the
    /// exchange hasn't set yet, projected from the last known one. Estimated
    /// flows keep yield math meaningful but must be marked in the UI.
    public let isEstimated: Bool

    public init(date: Date, amount: Decimal, kind: Kind, isEstimated: Bool = false) {
        self.date = date
        self.amount = amount
        self.kind = kind
        self.isEstimated = isEstimated
    }
}
