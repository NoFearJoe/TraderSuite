import Foundation

/// Crossings of the model boundary (the documented exception: model math runs in `Double`).
enum ModelBoundary {
    /// A `Decimal` as a model `Double`.
    static func double(_ value: Decimal) -> Double {
        NSDecimalNumber(decimal: value).doubleValue
    }

    /// A model `Double` back as a `Decimal`, using the shortest round-trip representation
    /// (as the web's `toModelDecimal` and Java's `BigDecimal.valueOf(double)`): 0.12 -> exactly 0.12.
    /// NaN or infinity has no meaningful answer and surfaces as an error.
    static func decimal(_ value: Double) throws -> Decimal {
        guard value.isFinite, let decimal = Decimal(string: "\(value)", locale: Locale(identifier: "en_US_POSIX")) else {
            throw CalculationError.invalidInput("model output is not finite")
        }
        return decimal
    }
}

/// Where a position's price came from: the exchange, the price the user paid, or the face (100 %).
public enum PriceSource: String, Sendable, Hashable, CaseIterable {
    case market = "MARKET"
    case purchase = "PURCHASE"
    case face = "FACE"
}

/// One position as the analytics sees it. Amounts are per bond unless named otherwise.
public struct AnalyticsPosition: Sendable, Hashable {
    public let symbol: String
    public let name: String
    public let quantity: Int
    /// The whole cached schedule (past flows are ignored).
    public let flows: [BondCashFlow]
    /// Current face per bond in the face currency.
    public let faceValue: Decimal
    /// Market clean price in percent of face; nil when the market has none.
    public let marketPricePercent: Decimal?
    /// Accrued coupon per bond in the SCHEDULE's money (see `scheduleNotional`); nil = unknown (taken as 0).
    public let accruedInterest: Decimal?
    /// What the user paid per bond, in the portfolio's money; nil = not entered.
    public let purchasePrice: Decimal?
    /// When the bonds were bought.
    public let purchaseDate: Date
    /// Opaque keys the breakdowns group by ("" = unknown).
    public let categoryKey: String
    public let currencyCode: String
    public let issuerID: String
    public let issuerName: String
    /// True for bonds of the state (no credit concentration warning for them).
    public let isGovernment: Bool
    /// True for floaters and linkers: their price hardly moves with rates.
    public let isFloating: Bool
    /// A put/call offer the bond is valued to, with its buyback price (MOEX: percent of face).
    public let offerDate: Date?
    public let buybackPrice: Decimal?

    public init(
        symbol: String,
        name: String,
        quantity: Int,
        flows: [BondCashFlow],
        faceValue: Decimal,
        marketPricePercent: Decimal?,
        accruedInterest: Decimal?,
        purchasePrice: Decimal?,
        purchaseDate: Date,
        categoryKey: String = "",
        currencyCode: String = "",
        issuerID: String = "",
        issuerName: String = "",
        isGovernment: Bool = false,
        isFloating: Bool = false,
        offerDate: Date? = nil,
        buybackPrice: Decimal? = nil
    ) {
        self.symbol = symbol
        self.name = name
        self.quantity = quantity
        self.flows = flows
        self.faceValue = faceValue
        self.marketPricePercent = marketPricePercent
        self.accruedInterest = accruedInterest
        self.purchasePrice = purchasePrice
        self.purchaseDate = purchaseDate
        self.categoryKey = categoryKey
        self.currencyCode = currencyCode
        self.issuerID = issuerID
        self.issuerName = issuerName
        self.isGovernment = isGovernment
        self.isFloating = isFloating
        self.offerDate = offerDate
        self.buybackPrice = buybackPrice
    }

    /// The key `concentration` and `issuerDefault` group a position by: the issuer, or the bond's
    /// own symbol when the issuer is unknown.
    public var issuerKey: String {
        issuerID.isEmpty ? "symbol:\(symbol)" : issuerID
    }
}

/// Per-position figures.
public struct PositionMetrics: Sendable, Hashable {
    public let position: AnalyticsPosition
    /// Dirty price per bond in the schedule's money.
    public let dirtyPrice: Decimal
    public let priceSource: PriceSource
    /// dirtyPrice × quantity.
    public let value: Decimal
    /// purchasePrice × quantity; nil when the price wasn't entered.
    public let cost: Decimal?
    /// The flows the bond is valued to: up to the offer when it has one, else to maturity.
    public let horizonFlows: [BondCashFlow]
    /// The last horizon date: the offer or maturity; nil when nothing is left to pay.
    public let horizonDate: Date?
    public let toOffer: Bool
    /// False for a bond whose horizon returns no face (a perpetual): no yield, duration or horizon date.
    public let redeems: Bool
    /// Yield to the horizon as a fraction (0.15 = 15 %); nil when the model can't solve it.
    public let yield: Double?
    public let macaulayYears: Double?
    public let modifiedDuration: Double?
    public let convexity: Double?
    /// Coupons of the next 12 months over the clean price (fraction); nil when unknown.
    public let currentYield: Double?
    /// True when some horizon flow is an estimate (an unset floater coupon).
    public let isEstimated: Bool
    /// More than one principal payment ahead: the face is repaid in parts.
    public let isAmortizing: Bool
}

public struct PortfolioSummary: Sendable, Hashable {
    public let positionCount: Int
    public let value: Decimal
    /// What the positions with an entered price cost; nil when none has one.
    public let cost: Decimal?
    /// Gain over the positions that have a price paid: their value minus what they cost.
    public let unrealizedGain: Decimal?
    /// Value-weighted model figures; nil when no position has them. Yields are fractions.
    public let yield: Double?
    public let macaulayYears: Double?
    public let modifiedDuration: Double?
    public let currentYield: Double?
    public let yearsToRedemption: Double?
    /// Shares of the value, 0...1.
    public let floatingShare: Double
    public let offerShare: Double
    public let amortizingShare: Double
    public let estimatedShare: Double
    public let marketPricedShare: Double
    /// True when any figure rests on an estimate (an unset coupon, or no market price).
    public let isEstimated: Bool
}

public struct BreakdownSlice: Sendable, Hashable {
    public let key: String
    public let label: String
    public let value: Decimal
    /// 0...1 of the portfolio's value.
    public let share: Double
    public let symbols: [String]
}

public struct IssuerSlice: Sendable, Hashable {
    public let key: String
    public let label: String
    public let value: Decimal
    /// 0...1 of the portfolio's value.
    public let share: Double
    public let symbols: [String]
    public let isGovernment: Bool
}

public struct Concentration: Sendable, Hashable {
    public let issuers: [IssuerSlice]
    public let topShare: Double
    public let top5Share: Double
    /// Σ share²: 1 = one issuer, 1/N = N equal issuers.
    public let herfindahl: Double
    /// 1 / Herfindahl: "as diversified as N equal issuers".
    public let effectiveIssuers: Double
    /// Keys of non-government issuers over `warnAbove`.
    public let overweight: [String]
    public let warnAbove: Double
}

public struct YearAmount: Sendable, Hashable {
    public let year: Int
    public let amount: Decimal
    public let names: [String]
}

public struct CurvePoint: Sendable, Hashable {
    public let years: Double
    public let yieldPercent: Double

    public init(years: Double, yieldPercent: Double) {
        self.years = years
        self.yieldPercent = yieldPercent
    }
}

public struct RiskPoint: Sendable, Hashable {
    public let symbol: String
    public let name: String
    public let years: Double
    public let yieldPercent: Double
    public let spreadBp: Int?
    /// 0...1 of the portfolio's value: the dot's size.
    public let share: Double
    public let isEstimated: Bool
}

public struct RateShockRow: Sendable, Hashable {
    public struct PositionChange: Sendable, Hashable {
        public let symbol: String
        public let change: Decimal
    }

    public let shiftBp: Int
    public let change: Decimal
    /// change / portfolio value.
    public let changeShare: Double
    /// Most negative first.
    public let byPosition: [PositionChange]
}

public struct DefaultScenario: Sendable, Hashable {
    public let issuerKey: String
    public let symbols: [String]
    public let exposure: Decimal
    public let exposureShare: Double
    public let recovered: Decimal
    public let loss: Decimal
    public let lossShare: Double
    /// Everything the portfolio still pays to the horizons, before and after the default.
    public let paymentsBefore: Decimal
    public let paymentsAfter: Decimal
}

/// Portfolio analytics: what a bond portfolio is worth, yields and risks, built from each
/// position's cached schedule and a price. Pure and deterministic: the caller passes `now`.
/// Ported from the website (`web/src/core/bonds/PortfolioAnalytics.ts`), which is the source of truth.
///
/// Money (values, flows, losses) stays `Decimal`. Yields, durations and the rate-shock repricing are
/// model math in `Double` (see `BondMath`): estimates, shown with "≈", never fed back into exact money.
public enum PortfolioAnalytics {

    private static let yearSeconds: TimeInterval = 365 * 86_400

    /// The key `concentration` and `issuerDefault` group a position by.
    public static func issuerKey(of position: AnalyticsPosition) -> String {
        position.issuerKey
    }

    /// The figures of one position at `now`.
    public static func metrics(
        _ position: AnalyticsPosition,
        now: Date,
        compounding: YieldCompounding = .annual
    ) -> PositionMetrics {
        let (price, source) = dirtyPrice(position, now: now)
        let (flows, toOffer) = horizon(position, now: now)
        // A perpetual (no maturity, no amortization, no offer) never returns its face: the schedule ISS
        // publishes stops at some coupon, and a yield over it would read as losing the face. No yield then.
        let redeems = flows.contains { $0.kind == .principal }
        let ytm: Decimal? = redeems && price > 0
            ? try? BondMath.yieldToMaturity(dirtyPrice: price, flows: flows, settlement: now, compounding: compounding)
            : nil
        let macaulay = ytm.flatMap {
            try? BondMath.macaulayDuration(yield: $0, flows: flows, settlement: now, compounding: compounding)
        }
        let modified: Decimal? = if let ytm, let macaulay {
            BondMath.modifiedDuration(macaulayDuration: macaulay, yield: ytm, compounding: compounding)
        } else {
            nil
        }
        let convexity = ytm.flatMap {
            try? BondMath.convexity(yield: $0, flows: flows, settlement: now, compounding: compounding)
        }
        let yearAhead = now.addingTimeInterval(yearSeconds)
        let coupons12 = sum(
            position.flows.filter { $0.kind == .coupon && $0.date > now && $0.date <= yearAhead },
            \.amount
        )
        let clean = price - (position.accruedInterest ?? 0)
        let principalsAhead = position.flows.filter { $0.kind == .principal && $0.date > now }.count
        let paid = position.purchasePrice.flatMap { $0 > 0 ? $0 : nil }
        return PositionMetrics(
            position: position,
            dirtyPrice: price,
            priceSource: source,
            value: price * Decimal(position.quantity),
            cost: paid.map { $0 * Decimal(position.quantity) },
            horizonFlows: flows,
            horizonDate: redeems ? flows.last?.date : nil,
            toOffer: toOffer,
            redeems: redeems,
            yield: ytm.map(ModelBoundary.double),
            macaulayYears: macaulay.map(ModelBoundary.double),
            modifiedDuration: modified.map(ModelBoundary.double),
            convexity: convexity.map(ModelBoundary.double),
            currentYield: clean > 0 && coupons12 > 0
                ? ModelBoundary.double(coupons12) / ModelBoundary.double(clean)
                : nil,
            isEstimated: flows.contains { $0.isEstimated },
            isAmortizing: principalsAhead > 1
        )
    }

    /// The portfolio's totals and value-weighted averages.
    public static func summary(_ metrics: [PositionMetrics], now: Date) -> PortfolioSummary {
        let value = sum(metrics, \.value)
        let priced = metrics.filter { $0.cost != nil }
        let cost: Decimal? = priced.isEmpty ? nil : sum(priced) { $0.cost ?? 0 }
        func share(_ pick: (PositionMetrics) -> Bool) -> Double {
            value > 0 ? ModelBoundary.double(sum(metrics.filter(pick), \.value)) / ModelBoundary.double(value) : 0
        }
        return PortfolioSummary(
            positionCount: metrics.count,
            value: value,
            cost: cost,
            unrealizedGain: cost.map { sum(priced, \.value) - $0 },
            yield: weighted(metrics) { $0.yield },
            macaulayYears: weighted(metrics) { $0.macaulayYears },
            modifiedDuration: weighted(metrics) { $0.modifiedDuration },
            currentYield: weighted(metrics) { $0.currentYield },
            yearsToRedemption: weighted(metrics) { m in
                m.horizonDate.map { max(0, $0.timeIntervalSince(now) / yearSeconds) }
            },
            floatingShare: share { $0.position.isFloating },
            offerShare: share { $0.toOffer },
            amortizingShare: share { $0.isAmortizing },
            estimatedShare: share { $0.isEstimated },
            marketPricedShare: share { $0.priceSource == .market },
            isEstimated: metrics.contains { $0.isEstimated || $0.priceSource != .market }
        )
    }

    /// Value by a key, largest first (ties by key); `label` names a group (the first position's).
    public static func breakdown(
        _ metrics: [PositionMetrics],
        key: (PositionMetrics) -> String,
        label: ((PositionMetrics) -> String)? = nil
    ) -> [BreakdownSlice] {
        let total = sum(metrics, \.value)
        var order: [String] = []
        var groups: [String: (label: String, value: Decimal, symbols: [String])] = [:]
        for m in metrics {
            let k = key(m)
            if groups[k] == nil {
                order.append(k)
                groups[k] = (label?(m) ?? k, 0, [])
            }
            groups[k]!.value += m.value
            groups[k]!.symbols.append(m.position.symbol)
        }
        return order
            .map { k in
                let g = groups[k]!
                return BreakdownSlice(
                    key: k,
                    label: g.label,
                    value: g.value,
                    share: total > 0 ? ModelBoundary.double(g.value) / ModelBoundary.double(total) : 0,
                    symbols: g.symbols
                )
            }
            .sorted { a, b in a.value != b.value ? a.value > b.value : a.key < b.key }
    }

    /// Issuer concentration. Bonds with an unknown issuer group by their own symbol (each is its own
    /// debtor as far as we know). `warnAbove`: a non-government issuer above this share is flagged.
    public static func concentration(_ metrics: [PositionMetrics], warnAbove: Double = 0.15) -> Concentration {
        let issuers = breakdown(metrics, key: { $0.position.issuerKey }) { m in
            m.position.issuerName.isEmpty ? m.position.name : m.position.issuerName
        }
        let government = Set(metrics.filter { $0.position.isGovernment }.map { $0.position.issuerKey })
        let hhi = issuers.reduce(0.0) { $0 + $1.share * $1.share }
        return Concentration(
            issuers: issuers.map {
                IssuerSlice(
                    key: $0.key, label: $0.label, value: $0.value, share: $0.share, symbols: $0.symbols,
                    isGovernment: government.contains($0.key)
                )
            },
            topShare: issuers.first?.share ?? 0,
            top5Share: issuers.prefix(5).reduce(0.0) { $0 + $1.share },
            herfindahl: hhi,
            effectiveIssuers: hhi > 0 ? 1 / hhi : 0,
            overweight: issuers.filter { !government.contains($0.key) && $0.share > warnAbove }.map(\.key),
            warnAbove: warnAbove
        )
    }

    /// Principal coming back per calendar year (in `timeZone`), to the horizon: an offer bond returns
    /// its face at the offer. Amortizations spread over their years. Ascending by year.
    public static func redemptionsByYear(_ metrics: [PositionMetrics], timeZone: TimeZone) -> [YearAmount] {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        var byYear: [Int: (amount: Decimal, names: Set<String>)] = [:]
        for m in metrics {
            for flow in m.horizonFlows where flow.kind == .principal {
                let year = calendar.component(.year, from: flow.date)
                var entry = byYear[year] ?? (0, [])
                entry.amount += flow.amount * Decimal(m.position.quantity)
                entry.names.insert(m.position.name)
                byYear[year] = entry
            }
        }
        return byYear.keys.sorted().map { year in
            YearAmount(year: year, amount: byYear[year]!.amount, names: byYear[year]!.names.sorted())
        }
    }

    /// The curve's yield (percent) at `years`: linear between points, flat beyond the ends.
    public static func curveYield(_ curve: [CurvePoint], years: Double) -> Double? {
        guard let first = curve.first, let last = curve.last, years.isFinite else { return nil }
        if years <= first.years { return first.yieldPercent }
        if years >= last.years { return last.yieldPercent }
        for i in 1..<curve.count {
            let right = curve[i]
            if years <= right.years {
                let left = curve[i - 1]
                let t = (years - left.years) / (right.years - left.years)
                return left.yieldPercent + t * (right.yieldPercent - left.yieldPercent)
            }
        }
        return last.yieldPercent
    }

    /// Points of the risk/yield map: duration (Macaulay, years) against yield (percent), and the spread
    /// over `curve` in basis points when one is given and `onCurve` says the bond belongs to it.
    public static func riskMap(
        _ metrics: [PositionMetrics],
        curve: [CurvePoint]?,
        onCurve: (PositionMetrics) -> Bool = { _ in true }
    ) -> [RiskPoint] {
        let total = metrics.reduce(0.0) { $0 + ModelBoundary.double($1.value) }
        return metrics.compactMap { m -> RiskPoint? in
            guard let yield = m.yield, let years = m.macaulayYears else { return nil }
            let yieldPercent = yield * 100
            let curveAt = curve.flatMap { onCurve(m) ? curveYield($0, years: years) : nil }
            // The share of the FIRST position with this symbol, as the web looks it up.
            let owner = metrics.first { $0.position.symbol == m.position.symbol }
            return RiskPoint(
                symbol: m.position.symbol,
                name: m.position.name,
                years: years,
                yieldPercent: yieldPercent,
                spreadBp: curveAt.map { jsRound((yieldPercent - $0) * 100) },
                share: owner != nil && total > 0 ? ModelBoundary.double(owner!.value) / total : 0,
                isEstimated: m.isEstimated || m.priceSource != .market
            )
        }
    }

    /// Every rate moves by `shiftsBp`: each fixed-coupon bond is repriced EXACTLY over its horizon flows
    /// at its yield + the shift (not the duration approximation). Floaters and linkers reset their
    /// coupons with rates and are taken as unchanged. Positions the model can't price are left out.
    public static func rateShock(
        _ metrics: [PositionMetrics],
        shiftsBp: [Int],
        now: Date,
        compounding: YieldCompounding = .annual
    ) -> [RateShockRow] {
        let total = sum(metrics, \.value)
        return shiftsBp.map { shift in
            var change: Decimal = 0
            var byPosition: [RateShockRow.PositionChange] = []
            for m in metrics {
                guard let yield = m.yield, !m.position.isFloating else { continue }
                let shifted = yield + Double(shift) / 10_000
                if shifted <= -0.95 { continue }
                func priceAt(_ rate: Double) -> Decimal? {
                    guard let decimal = try? ModelBoundary.decimal(rate) else { return nil }
                    return try? BondMath.price(
                        yield: decimal, flows: m.horizonFlows, settlement: now, compounding: compounding
                    )
                }
                guard let price = priceAt(shifted) else { continue }
                // The model reprices the dirty price at the bond's own yield exactly: the move is the difference.
                guard let base = priceAt(yield) else { continue }
                let delta = (price - base) * Decimal(m.position.quantity)
                change += delta
                byPosition.append(.init(symbol: m.position.symbol, change: delta))
            }
            return RateShockRow(
                shiftBp: shift,
                change: change,
                changeShare: total > 0 ? ModelBoundary.double(change) / ModelBoundary.double(total) : 0,
                byPosition: byPosition.enumerated()
                    .sorted { a, b in a.element.change != b.element.change ? a.element.change < b.element.change : a.offset < b.offset }
                    .map(\.element)
            )
        }
    }

    /// An issuer stops paying today and later returns `recovery` (0...1) of the remaining face. The
    /// loss is what its bonds are worth now minus that recovery (never below zero); the income lost
    /// is what its bonds would still pay to the horizon minus the recovery.
    public static func issuerDefault(_ metrics: [PositionMetrics], issuerKey: String, recovery: Double) -> DefaultScenario {
        let hit = metrics.filter { $0.position.issuerKey == issuerKey }
        let clamped = min(1, max(0, recovery.isNaN ? 0 : recovery))
        let r = (try? ModelBoundary.decimal(clamped)) ?? 0
        let value = sum(metrics, \.value)
        let hitValue = sum(hit, \.value)
        // The face still owed: the horizon's principal, or the face of a perpetual.
        func owed(_ m: PositionMetrics) -> Decimal {
            m.redeems ? sum(m.horizonFlows.filter { $0.kind == .principal }, \.amount) : m.position.faceValue
        }
        func payments(_ m: PositionMetrics) -> Decimal {
            sum(m.horizonFlows, \.amount) * Decimal(m.position.quantity)
        }
        let recovered = sum(hit) { owed($0) * Decimal($0.position.quantity) } * r
        let loss = max(0, hitValue - recovered)
        let incomeAll = sum(metrics, payments)
        let incomeHit = sum(hit, payments)
        return DefaultScenario(
            issuerKey: issuerKey,
            symbols: hit.map(\.position.symbol),
            exposure: hitValue,
            exposureShare: value > 0 ? ModelBoundary.double(hitValue) / ModelBoundary.double(value) : 0,
            recovered: recovered,
            loss: loss,
            lossShare: value > 0 ? ModelBoundary.double(loss) / ModelBoundary.double(value) : 0,
            paymentsBefore: incomeAll,
            paymentsAfter: incomeAll - incomeHit + recovered
        )
    }

    // MARK: - Helpers

    static func sum<T>(_ items: [T], _ amount: (T) -> Decimal) -> Decimal {
        items.reduce(Decimal(0)) { $0 + amount($1) }
    }

    /// JavaScript's `Math.round`: halves go toward +∞ (-1.5 -> -1), unlike Swift's `.rounded()`.
    private static func jsRound(_ value: Double) -> Int {
        Int((value + 0.5).rounded(.down))
    }

    /// Value-weighted average of a model figure over the metrics that have it; nil when none do.
    private static func weighted(_ metrics: [PositionMetrics], _ figure: (PositionMetrics) -> Double?) -> Double? {
        var weight = 0.0, total = 0.0
        for m in metrics {
            let w = ModelBoundary.double(m.value)
            guard let value = figure(m), value.isFinite, w > 0 else { continue }
            weight += w
            total += value * w
        }
        return weight > 0 ? total / weight : nil
    }

    /// The money of a bond's remaining face in the schedule's currency: the sum of its future principal
    /// flows. MOEX pays currency bonds' flows in rubles (`value_rub`) while the face is quoted in the face
    /// currency, so a price in percent of face is applied to THIS amount. Falls back to the face when the
    /// schedule shows no principal (a truncated schedule).
    private static func scheduleNotional(_ position: AnalyticsPosition, now: Date) -> Decimal {
        let principal = sum(position.flows.filter { $0.kind == .principal && $0.date > now }, \.amount)
        return principal > 0 ? principal : position.faceValue
    }

    /// Dirty price per bond: the market price, else the price paid, else the face.
    private static func dirtyPrice(_ position: AnalyticsPosition, now: Date) -> (Decimal, PriceSource) {
        let notional = scheduleNotional(position, now: now)
        let accrued = position.accruedInterest ?? 0
        if let market = position.marketPricePercent, market > 0 {
            return (notional * market / 100 + accrued, .market)
        }
        if let paid = position.purchasePrice, paid > 0 { return (paid, .purchase) }
        return (notional + accrued, .face)
    }

    /// Flows to the offer (coupons up to it + the buyback) when the bond has a future one, else all future flows.
    private static func horizon(_ position: AnalyticsPosition, now: Date) -> ([BondCashFlow], Bool) {
        let future = BondMath.futureFlows(position.flows, settlement: now)
        if let offer = position.offerDate, offer > now, future.last.map({ offer < $0.date }) ?? true {
            // MOEX `BUYBACKPRICE` is in percent of face (verified live 2026-12-06: 100 on a 1000 face).
            let notional = scheduleNotional(position, now: now)
            let buyback = position.buybackPrice.flatMap { $0 > 0 ? notional * $0 / 100 : nil } ?? notional
            return (BondMath.flowsToOffer(future, offerDate: offer, offerPrice: buyback), true)
        }
        return (future, false)
    }
}
