import Foundation

/// The account a portfolio sits on (Russian personal income tax, НДФЛ):
/// `brokerage` an ordinary brokerage account; `iisA` / `iisB` the old individual investment accounts
/// (A: a deduction on contributions, income taxed; B: income exempt); `iis3` the account opened since
/// 2024 (income exempt). The deductions on contributions are out of scope. The ИИС-Б / ИИС-3 exemption
/// assumes the account's terms are met (confirmed by the product owner).
/// Raw values are the web's (`TAX_ACCOUNTS`).
public enum TaxAccount: String, Sendable, Hashable, CaseIterable {
    case brokerage = "BROKERAGE"
    case iisA = "IIS_A"
    case iisB = "IIS_B"
    case iis3 = "IIS_3"

    /// Coupons are taxed on a brokerage account and an ИИС-А, exempt on ИИС-Б and ИИС-3.
    var taxesCoupons: Bool { self == .brokerage || self == .iisA }
    /// Price gains likewise.
    var taxesGains: Bool { self == .brokerage || self == .iisA }
}

public struct TaxSettings: Sendable, Hashable {
    public let account: TaxAccount
    /// 0.13 or 0.15 (see `PortfolioTax.rates`).
    public let rate: Decimal

    public init(account: TaxAccount, rate: Decimal) {
        self.account = account
        self.rate = rate
    }
}

/// One position's tax picture to its horizon (offer or maturity).
public struct PositionTax: Sendable, Hashable {
    public let symbol: String
    /// Coupons still to come, all lots.
    public let coupons: Decimal
    /// Principal still to come minus what the position cost; negative = a loss.
    public let priceResult: Decimal
    /// True when the cost basis is the current price because no purchase price was entered.
    public let costIsAssumed: Bool
    /// When three years of holding are reached.
    public let ldvDate: Date
    /// True when the gain is tax-free at the horizon thanks to ЛДВ.
    public let ldvApplies: Bool
    /// The yield after tax at the current price, a fraction; nil when the model can't solve it.
    public let netYield: Double?
}

public struct PortfolioTaxResult: Sendable, Hashable {
    public let positions: [PositionTax]
    public let coupons: Decimal
    public let priceResult: Decimal
    /// Tax on the coupons alone.
    public let couponTax: Decimal
    /// The rest of the tax: on price gains net of losses (negative when losses lower the coupons' tax).
    public let priceTax: Decimal
    public let totalTax: Decimal
    /// coupons + price result, before and after tax.
    public let grossIncome: Decimal
    public let netIncome: Decimal
    /// Gains ЛДВ frees from tax, and the tax that saves.
    public let ldvExemptGain: Decimal
    public let ldvSaving: Decimal
    /// Value-weighted yield after tax (fraction); nil when no position has one.
    public let netYield: Double?
}

/// Simplified НДФЛ on a bond portfolio held to each bond's horizon (port of the website's
/// `PortfolioTax.ts`, the source of truth):
/// - coupons are taxed at `TaxSettings.rate` on a brokerage account and an ИИС-А, exempt on ИИС-Б and ИИС-3;
/// - the price result (principal back minus cost) joins the same tax base, so a loss lowers the tax on
///   coupons; ЛДВ (brokerage only, bought from 2014, held three years by the horizon) frees a GAIN;
/// - the whole base is taxed once, never below zero. Years are not split (the 2.4 M ₽ threshold is the
///   user's choice of rate), deductions on contributions and currency revaluation are out of scope.
public enum PortfolioTax {

    /// НДФЛ rates on investment income: 13 % up to 2.4 M ₽ a year, 15 % above.
    public static let rates: [Decimal] = [Decimal(string: "0.13")!, Decimal(string: "0.15")!]

    /// The holding period that frees a price gain from tax (ЛДВ, Tax Code art. 219.1): three years.
    public static let ldvYears = 3

    /// ЛДВ covers securities bought from 2014-01-01 (Moscow): 2013-12-31T21:00:00Z.
    static let ldvFrom = Date(timeIntervalSince1970: 1_388_523_600)

    private static let moscow: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Europe/Moscow")!
        return calendar
    }()

    /// The day three years of holding are reached (calendar years in Moscow; Feb 29 -> Feb 28).
    public static func ldvDate(_ purchase: Date) -> Date {
        moscow.date(byAdding: .year, value: ldvYears, to: purchase) ?? purchase
    }

    public static func calculate(
        metrics: [PositionMetrics],
        settings: TaxSettings,
        now: Date,
        compounding: YieldCompounding = .annual
    ) -> PortfolioTaxResult {
        let rate = settings.rate
        let taxCoupons = settings.account.taxesCoupons
        let taxGains = settings.account.taxesGains
        var positions: [PositionTax] = []
        var coupons: Decimal = 0
        var priceResult: Decimal = 0
        var taxedResult: Decimal = 0
        var ldvExemptGain: Decimal = 0
        var weight = 0.0
        var weightedYield = 0.0
        for m in metrics {
            let quantity = Decimal(m.position.quantity)
            // cost / quantity is the price paid per bond; taken directly so a zero quantity can't divide by zero.
            let perBondCost = m.cost != nil ? (m.position.purchasePrice ?? m.dirtyPrice) : m.dirtyPrice
            let positionCoupons = sum(m.horizonFlows, .coupon) * quantity
            let principal = sum(m.horizonFlows, .principal)
            // A perpetual returns no face to hold to: its price result is unknown, not a loss of the cost.
            let result = m.redeems ? (principal - perBondCost) * quantity : 0
            let ldv = ldvDate(m.position.purchaseDate)
            let ldvApplies = settings.account == .brokerage
                && m.position.purchaseDate >= ldvFrom
                && m.horizonDate.map { $0 >= ldv } == true
            coupons += positionCoupons
            priceResult += result
            if taxGains {
                if ldvApplies && result > 0 { ldvExemptGain += result } else { taxedResult += result }
            }
            let netYield = netYieldOf(
                m, costPerBond: perBondCost, rate: rate, taxCoupons: taxCoupons,
                taxGain: taxGains && !ldvApplies, now: now, compounding: compounding
            )
            if let netYield, m.value > 0 {
                let value = ModelBoundary.double(m.value)
                weight += value
                weightedYield += netYield * value
            }
            positions.append(PositionTax(
                symbol: m.position.symbol,
                coupons: positionCoupons,
                priceResult: result,
                costIsAssumed: m.cost == nil,
                ldvDate: ldv,
                ldvApplies: ldvApplies,
                netYield: netYield
            ))
        }
        let couponBase = taxCoupons ? coupons : 0
        let totalTax = max(0, couponBase + taxedResult) * rate
        let couponTax = couponBase * rate
        let grossIncome = coupons + priceResult
        return PortfolioTaxResult(
            positions: positions,
            coupons: coupons,
            priceResult: priceResult,
            couponTax: couponTax,
            priceTax: totalTax - couponTax,
            totalTax: totalTax,
            grossIncome: grossIncome,
            netIncome: grossIncome - totalTax,
            ldvExemptGain: ldvExemptGain,
            ldvSaving: ldvExemptGain * rate,
            netYield: weight > 0 ? weightedYield / weight : nil
        )
    }

    private static func sum(_ flows: [BondCashFlow], _ kind: BondCashFlow.Kind) -> Decimal {
        flows.filter { $0.kind == kind }.reduce(Decimal(0)) { $0 + $1.amount }
    }

    /// The yield at the current dirty price of the flows left after tax: each coupon less its tax, and the
    /// tax on the gain over `costPerBond` taken from the last principal payment.
    private static func netYieldOf(
        _ m: PositionMetrics,
        costPerBond: Decimal,
        rate: Decimal,
        taxCoupons: Bool,
        taxGain: Bool,
        now: Date,
        compounding: YieldCompounding
    ) -> Double? {
        let flows = m.horizonFlows
        guard m.redeems, !flows.isEmpty, m.dirtyPrice > 0 else { return nil }
        let gain = sum(flows, .principal) - costPerBond
        let gainTax = taxGain && gain > 0 ? gain * rate : 0
        let lastPrincipal = flows.lastIndex { $0.kind == .principal }
        let net = flows.enumerated().map { i, f -> BondCashFlow in
            switch f.kind {
            case .coupon:
                taxCoupons
                    ? BondCashFlow(date: f.date, amount: f.amount * (1 - rate), kind: f.kind, isEstimated: f.isEstimated)
                    : f
            case .principal:
                i == lastPrincipal
                    ? BondCashFlow(date: f.date, amount: f.amount - gainTax, kind: f.kind, isEstimated: f.isEstimated)
                    : f
            }
        }
        return (try? BondMath.yieldToMaturity(
            dirtyPrice: m.dirtyPrice, flows: net, settlement: now, compounding: compounding
        )).map(ModelBoundary.double)
    }
}
