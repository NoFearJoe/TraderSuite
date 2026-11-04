import Foundation

/// Outcome of holding a bond to the end of its schedule while every payout
/// buys more of the same bond.
public struct BondReinvestmentResult: Sendable, Hashable {
    /// quantity × dirtyPrice — what the position cost on day one.
    public let initialInvestment: Decimal
    /// Cash at the end of the schedule: redemptions plus uninvested remainder.
    public let finalCapital: Decimal
    /// Bonds held at the end (initial + bought with coupons).
    public let finalQuantity: Int
    /// How many bonds the coupons bought along the way.
    public let purchasedQuantity: Int
    /// Annualized rate that turns the investment into `finalCapital`
    /// (model estimate — Double internals, see `BondMath`).
    public let effectiveAnnualYield: Decimal
    /// Final capital if the payouts had just piled up as idle cash.
    public let finalCapitalWithoutReinvestment: Decimal
}

/// Simulation of coupon reinvestment INTO THE SAME BOND, walked through the
/// bond's actual payment schedule: each payout date adds `quantity × amount`
/// of cash, and between payouts the cash buys whole extra bonds at
/// `dirtyPrice`. Assumes the purchase price stays constant — a deliberate
/// simplification the UI must disclose.
public enum BondReinvestment {

    public static func simulate(
        quantity: Int,
        dirtyPrice: Decimal,
        flows: [BondCashFlow],
        settlement: Date
    ) throws -> BondReinvestmentResult {
        guard quantity > 0 else { throw CalculationError.invalidInput("quantity must be > 0") }
        guard dirtyPrice > 0 else { throw CalculationError.invalidInput("dirtyPrice must be > 0") }
        let future = BondMath.futureFlows(flows, settlement: settlement)
        guard let last = future.last else {
            throw CalculationError.invalidInput("no cash flows after settlement")
        }

        // Payments on one date act together (coupon + redemption).
        var groups: [(date: Date, amountPerBond: Decimal)] = []
        for flow in future {
            if let lastIndex = groups.indices.last, groups[lastIndex].date == flow.date {
                groups[lastIndex].amountPerBond += flow.amount
            } else {
                groups.append((flow.date, flow.amount))
            }
        }

        var held = quantity
        var cash: Decimal = 0
        for (index, group) in groups.enumerated() {
            cash += Decimal(held) * group.amountPerBond
            // After the final date the bond is gone — nothing left to buy.
            guard index < groups.count - 1 else { break }
            let bought = DecimalMath.floorLots(cash / dirtyPrice)
            if bought > 0 {
                held += bought
                cash -= Decimal(bought) * dirtyPrice
            }
        }

        let initial = Decimal(quantity) * dirtyPrice
        let years = BondMath.yearFraction(from: settlement, to: last.date)
        let ratio = NSDecimalNumber(decimal: cash).doubleValue
            / NSDecimalNumber(decimal: initial).doubleValue
        let effective = years > 0 && ratio > 0
            ? Decimal(pow(ratio, 1 / years) - 1)
            : Decimal(0)
        let idle = future.reduce(Decimal(0)) { $0 + $1.amount } * Decimal(quantity)

        return BondReinvestmentResult(
            initialInvestment: initial,
            finalCapital: cash,
            finalQuantity: held,
            purchasedQuantity: held - quantity,
            effectiveAnnualYield: effective,
            finalCapitalWithoutReinvestment: idle
        )
    }
}

/// Compound-interest math for "what if I reinvest the coupons" projections.
/// Exact `Decimal` — the exponent is a whole number of periods.
public enum Reinvestment {

    /// Future value after `periods` compounding periods at `ratePerPeriod`.
    public static func futureValue(
        principal: Decimal,
        ratePerPeriod: Decimal,
        periods: Int
    ) throws -> Decimal {
        guard principal > 0 else { throw CalculationError.invalidInput("principal must be > 0") }
        guard periods >= 0 else { throw CalculationError.invalidInput("periods must be >= 0") }
        guard ratePerPeriod > -1 else { throw CalculationError.invalidInput("rate must be > -100%") }
        return principal * pow(1 + ratePerPeriod, periods)
    }

    /// Convenience: an annual rate compounded `compoundingsPerYear` times
    /// (2 for the typical semi-annual coupon) over a whole number of years.
    public static func futureValue(
        principal: Decimal,
        annualRate: Decimal,
        compoundingsPerYear: Int,
        years: Int
    ) throws -> Decimal {
        guard compoundingsPerYear > 0 else {
            throw CalculationError.invalidInput("compoundingsPerYear must be > 0")
        }
        return try futureValue(
            principal: principal,
            ratePerPeriod: annualRate / Decimal(compoundingsPerYear),
            periods: compoundingsPerYear * years
        )
    }
}
