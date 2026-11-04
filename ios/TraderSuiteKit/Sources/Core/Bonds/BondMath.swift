import Foundation

/// How a quoted yield compounds. Markets disagree: MOEX quotes effective
/// ANNUAL yields; the US Treasury market quotes bond-equivalent yields
/// (SEMIANNUAL compounding) — the same bond has visibly different YTM numbers
/// in the two conventions, so calculators must match the market they show.
public enum YieldCompounding: String, Sendable, Hashable {
    case annual
    case semiannual

    /// Compounding periods per year.
    var periodsPerYear: Double {
        switch self {
        case .annual: 1
        case .semiannual: 2
        }
    }
}

/// Bond yield/price/duration math over an explicit cash-flow schedule.
/// Day count is ACT/365; yields are fractions (0.08 = 8%) in the chosen
/// `YieldCompounding` convention (effective annual by default).
///
/// EXCEPTION to the "all money in Decimal" rule: discounting and yield solving
/// need `pow` with fractional exponents, which has no closed `Decimal` form.
/// Internals run in `Double` and only the API boundary is `Decimal` — a model
/// yield/duration is an estimate, not an accounting value, so Double's ~15
/// significant digits exceed the model's own accuracy. Never feed these outputs
/// back into ledger-style money math that expects exact `Decimal`s.
public enum BondMath {

    /// ACT/365 year fraction between two instants.
    static func yearFraction(from settlement: Date, to date: Date) -> Double {
        date.timeIntervalSince(settlement) / (86_400 * 365)
    }

    /// Discount factor for `t` years at yield `y` under compounding `m`:
    /// (1 + y/m)^(m·t).
    private static func discount(_ y: Double, _ t: Double, _ compounding: YieldCompounding) -> Double {
        let m = compounding.periodsPerYear
        return pow(1 + y / m, m * t)
    }

    /// Accrued coupon income (НКД) per bond: the elapsed part of the current coupon.
    public static func accruedInterest(
        couponValue: Decimal,
        couponPeriodDays: Int,
        daysSinceCouponStart: Int
    ) throws -> Decimal {
        guard couponPeriodDays > 0 else {
            throw CalculationError.invalidInput("couponPeriodDays must be > 0")
        }
        guard (0...couponPeriodDays).contains(daysSinceCouponStart) else {
            throw CalculationError.invalidInput("daysSinceCouponStart must be within the coupon period")
        }
        return couponValue * Decimal(daysSinceCouponStart) / Decimal(couponPeriodDays)
    }

    /// Full ("dirty") price per bond: quoted percent of face + accrued coupon.
    public static func dirtyPrice(
        cleanPricePercent: Decimal,
        faceValue: Decimal,
        accruedInterest: Decimal
    ) -> Decimal {
        faceValue * cleanPricePercent / 100 + accruedInterest
    }

    /// Coupon income per year divided by the clean price paid (money, not percent).
    public static func currentYield(annualCoupon: Decimal, cleanPrice: Decimal) throws -> Decimal {
        guard cleanPrice > 0 else { throw CalculationError.invalidInput("cleanPrice must be > 0") }
        return annualCoupon / cleanPrice
    }

    /// Flows strictly after `settlement`, sorted by date.
    public static func futureFlows(_ flows: [BondCashFlow], settlement: Date) -> [BondCashFlow] {
        flows.filter { $0.date > settlement }.sorted { $0.date < $1.date }
    }

    /// Schedule truncated at an offer (put) date: coupons up to the offer plus
    /// the buyback price as principal on the offer date. Feeding the result to
    /// `yieldToMaturity` gives the yield to offer.
    public static func flowsToOffer(
        _ flows: [BondCashFlow],
        offerDate: Date,
        offerPrice: Decimal
    ) -> [BondCashFlow] {
        var truncated = flows.filter { $0.kind == .coupon && $0.date <= offerDate }
        truncated.append(BondCashFlow(date: offerDate, amount: offerPrice, kind: .principal))
        return truncated.sorted { $0.date < $1.date }
    }

    /// Simple (non-compounding) annual yield: total payout over the dirty price,
    /// spread over the years to the last flow.
    public static func simpleYield(
        dirtyPrice: Decimal,
        flows: [BondCashFlow],
        settlement: Date
    ) throws -> Decimal {
        guard dirtyPrice > 0 else { throw CalculationError.invalidInput("dirtyPrice must be > 0") }
        let future = futureFlows(flows, settlement: settlement)
        guard let last = future.last else {
            throw CalculationError.invalidInput("no cash flows after settlement")
        }
        let years = yearFraction(from: settlement, to: last.date)
        guard years > 0 else { throw CalculationError.invalidInput("last flow is not in the future") }
        let total = future.reduce(Decimal(0)) { $0 + $1.amount }
        return (total - dirtyPrice) / dirtyPrice / Decimal(years)
    }

    /// Model dirty price for a given yield: Σ CF / (1+y/m)^(m·t).
    public static func price(
        yield: Decimal,
        flows: [BondCashFlow],
        settlement: Date,
        compounding: YieldCompounding = .annual
    ) throws -> Decimal {
        guard yield > -1 else { throw CalculationError.invalidInput("yield must be > -100%") }
        let y = NSDecimalNumber(decimal: yield).doubleValue
        return Decimal(priceDouble(
            yield: y,
            flows: futureFlows(flows, settlement: settlement),
            settlement: settlement,
            compounding: compounding
        ))
    }

    /// Yield to maturity in the chosen compounding convention: the `y` that
    /// reprices the schedule to `dirtyPrice`. Solved by bisection (price is
    /// strictly decreasing in `y`). Pass `flowsToOffer(...)` to get the yield
    /// to offer instead.
    public static func yieldToMaturity(
        dirtyPrice: Decimal,
        flows: [BondCashFlow],
        settlement: Date,
        compounding: YieldCompounding = .annual
    ) throws -> Decimal {
        guard dirtyPrice > 0 else { throw CalculationError.invalidInput("dirtyPrice must be > 0") }
        let future = futureFlows(flows, settlement: settlement)
        guard !future.isEmpty else { throw CalculationError.invalidInput("no cash flows after settlement") }

        let target = NSDecimalNumber(decimal: dirtyPrice).doubleValue
        func priceAt(_ y: Double) -> Double {
            priceDouble(yield: y, flows: future, settlement: settlement, compounding: compounding)
        }

        var low = -0.95, high = 10.0
        guard priceAt(low) >= target, priceAt(high) <= target else {
            throw CalculationError.noSolution("yield outside [-95%, +1000%]")
        }
        for _ in 0..<200 {
            let mid = (low + high) / 2
            if priceAt(mid) > target { low = mid } else { high = mid }
        }
        return Decimal((low + high) / 2)
    }

    /// Macaulay duration in years: PV-weighted average time of the flows,
    /// discounted at `yield` (normally the bond's YTM, in the SAME convention).
    public static func macaulayDuration(
        yield: Decimal,
        flows: [BondCashFlow],
        settlement: Date,
        compounding: YieldCompounding = .annual
    ) throws -> Decimal {
        let future = futureFlows(flows, settlement: settlement)
        guard !future.isEmpty else { throw CalculationError.invalidInput("no cash flows after settlement") }
        let y = NSDecimalNumber(decimal: yield).doubleValue
        guard y > -1 else { throw CalculationError.invalidInput("yield must be > -100%") }

        var priceSum = 0.0, weighted = 0.0
        for flow in future {
            let t = yearFraction(from: settlement, to: flow.date)
            let pv = NSDecimalNumber(decimal: flow.amount).doubleValue / discount(y, t, compounding)
            priceSum += pv
            weighted += t * pv
        }
        guard priceSum > 0 else { throw CalculationError.invalidInput("flows discount to zero") }
        return Decimal(weighted / priceSum)
    }

    /// Modified duration: percent price change per 1.00 of yield change,
    /// D_mac / (1 + y/m) for the yield's compounding convention.
    public static func modifiedDuration(
        macaulayDuration: Decimal,
        yield: Decimal,
        compounding: YieldCompounding = .annual
    ) -> Decimal {
        macaulayDuration / (1 + yield / Decimal(compounding.periodsPerYear))
    }

    /// Convexity (discrete compounding, m periods/year):
    /// Σ t·(t + 1/m)·CF/(1+y/m)^(m·t+2) / price — the m=1 case is the familiar
    /// Σ t(t+1)·CF/(1+y)^(t+2) / price.
    public static func convexity(
        yield: Decimal,
        flows: [BondCashFlow],
        settlement: Date,
        compounding: YieldCompounding = .annual
    ) throws -> Decimal {
        let future = futureFlows(flows, settlement: settlement)
        guard !future.isEmpty else { throw CalculationError.invalidInput("no cash flows after settlement") }
        let y = NSDecimalNumber(decimal: yield).doubleValue
        guard y > -1 else { throw CalculationError.invalidInput("yield must be > -100%") }
        let m = compounding.periodsPerYear

        var priceSum = 0.0, weighted = 0.0
        for flow in future {
            let t = yearFraction(from: settlement, to: flow.date)
            let cf = NSDecimalNumber(decimal: flow.amount).doubleValue
            priceSum += cf / discount(y, t, compounding)
            weighted += t * (t + 1 / m) * cf / pow(1 + y / m, m * t + 2)
        }
        guard priceSum > 0 else { throw CalculationError.invalidInput("flows discount to zero") }
        return Decimal(weighted / priceSum)
    }

    /// Second-order estimate of the price move for a yield move:
    /// ΔP ≈ P·(−D·Δy + C·Δy²/2). Answers "what if rates move by X".
    public static func priceChangeEstimate(
        price: Decimal,
        modifiedDuration: Decimal,
        convexity: Decimal,
        yieldChange: Decimal
    ) -> Decimal {
        price * (-modifiedDuration * yieldChange + convexity * yieldChange * yieldChange / 2)
    }

    private static func priceDouble(
        yield y: Double,
        flows: [BondCashFlow],
        settlement: Date,
        compounding: YieldCompounding
    ) -> Double {
        flows.reduce(0.0) { total, flow in
            let t = yearFraction(from: settlement, to: flow.date)
            return total + NSDecimalNumber(decimal: flow.amount).doubleValue / discount(y, t, compounding)
        }
    }
}
