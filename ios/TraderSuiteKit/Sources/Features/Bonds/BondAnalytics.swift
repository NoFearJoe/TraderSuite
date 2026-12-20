import Foundation
import Core
import ExchangeKit
import Persistence

/*
 * Bond portfolio analytics (web 2026-12-06, iOS 2026-12-20; PAID on iOS): yield, duration, breakdowns,
 * issuer concentration, redemptions, the risk map against the government curve, rate shocks, taxes,
 * the income goal and an issuer default scenario; plus the purchase preview and the compare screen.
 * A port of the web's `AnalyticsPositions.ts`, `BondAnalytics.ts` and the compare half of
 * `BondScreener.ts`; the math is `Core/Bonds/PortfolioAnalytics`, `PortfolioTax`, `IncomeGoal`.
 */

enum BondAnalyticsConstants {
    static let moscow = TimeZone(identifier: "Europe/Moscow")!
    /// The published НКД is trusted for a day; after that it's recomputed from the schedule.
    static let accruedMaxAge: TimeInterval = 86_400
    /// The rate moves the scenario table shows, in basis points.
    static let rateShiftsBp = [-300, -200, -100, 100, 200, 300]
    /// Recovery presets for the default scenario, as fractions of the face.
    static let recoveryPresets: [Double] = [0, 0.3, 0.5]
    /// A non-government issuer above this share of the value is flagged (product owner, 2026-12-06).
    static let issuerWarnShare = 0.15

    static var moscowCalendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = moscow
        return calendar
    }
}

private func wholeDays(_ from: Date, _ to: Date) -> Int {
    let calendar = BondAnalyticsConstants.moscowCalendar
    return calendar.dateComponents([.day], from: calendar.startOfDay(for: from), to: calendar.startOfDay(for: to)).day ?? 0
}

/// The accrued coupon per bond in the SCHEDULE's money: from the schedule's current coupon period;
/// else the published НКД while fresh, converted at the schedule's own rate (its principal over the
/// face); else 0.
func accruedInScheduleMoney(published: Decimal?, publishedAt: Date, faceValue: Decimal, flows: [BondCashFlow], now: Date) -> Decimal {
    let coupons = flows.filter { $0.kind == .coupon }
    if let previous = coupons.last(where: { $0.date <= now }), let next = coupons.first(where: { $0.date > now }), next.amount > 0 {
        let period = wholeDays(previous.date, next.date)
        let elapsed = min(max(wholeDays(previous.date, now), 0), period)
        if period > 0, let accrued = try? BondMath.accruedInterest(couponValue: next.amount, couponPeriodDays: period,
                                                                   daysSinceCouponStart: elapsed) {
            return accrued
        }
    }
    if let published, now.timeIntervalSince(publishedAt) < BondAnalyticsConstants.accruedMaxAge {
        let principal = flows.filter { $0.kind == .principal && $0.date > now }.reduce(Decimal(0)) { $0 + $1.amount }
        return principal > 0 && faceValue > 0 ? published * principal / faceValue : published
    }
    return 0
}

/// Legal forms ISS spells out in `emitent_title`, longest first.
private let legalForms = [
    "публичное акционерное общество", "непубличное акционерное общество", "открытое акционерное общество",
    "закрытое акционерное общество", "акционерное общество", "общество с ограниченной ответственностью",
    "государственная корпорация", "пао", "оао", "зао", "нао", "ао", "ооо",
]

/// An issuer's name without its legal form and quotes: `открытое акционерное общество "Российские
/// железные дороги"` -> `Российские железные дороги`. Anything else stays as is.
func shortIssuerName(_ name: String) -> String {
    let trimmed = name.trimmingCharacters(in: .whitespaces)
    var rest = trimmed
    let lower = rest.lowercased()
    if let form = legalForms.first(where: { lower.hasPrefix("\($0) ") || lower.hasPrefix("\($0)\"") || lower.hasPrefix("\($0)«") }) {
        rest = String(rest.dropFirst(form.count)).trimmingCharacters(in: .whitespaces)
    }
    if let first = rest.first, let last = rest.last, rest.count > 2,
       "\"«“".contains(first), "\"»”".contains(last) {
        rest = String(rest.dropFirst().dropLast()).trimmingCharacters(in: .whitespaces)
    }
    return rest.isEmpty ? trimmed : rest
}

/// A held position as the analytics sees it; nil when its bond has no schedule yet.
func analyticsPosition(position: BondPositionEntity, bond: BondEntity?, price: BondPrice?, now: Date) -> AnalyticsPosition? {
    guard let bond, position.quantity > 0 else { return nil }
    let flows = bond.cashFlows()
    guard !flows.isEmpty else { return nil }
    return AnalyticsPosition(
        symbol: position.symbol, name: position.displayName, quantity: position.quantity, flows: flows,
        faceValue: bond.faceValue, marketPricePercent: price?.percent,
        accruedInterest: accruedInScheduleMoney(published: bond.accruedInterest, publishedAt: bond.snapshotUpdatedAt,
                                                faceValue: bond.faceValue, flows: flows, now: now),
        purchasePrice: position.purchasePricePerBond > 0 ? position.purchasePricePerBond : nil,
        purchaseDate: position.purchaseDate ?? position.createdAt,
        categoryKey: bond.categoryRaw, currencyCode: bond.currencyCode,
        issuerID: bond.issuerID, issuerName: shortIssuerName(bond.issuerName),
        isGovernment: bond.categoryRaw == BondCategory.government.rawValue,
        isFloating: bond.couponTypeRaw == BondCouponType.floating.rawValue || bond.couponTypeRaw == BondCouponType.indexed.rawValue,
        offerDate: bond.offerDate, buybackPrice: bond.buybackPrice
    )
}

/// The same for a bond not held yet (the purchase preview, compare): a summary, its schedule and issuer.
func candidatePosition(summary: BondSummary, flows: [BondCashFlow], issuer: BondIssuer?, quantity: Int,
                       price: Decimal?, now: Date) -> AnalyticsPosition {
    AnalyticsPosition(
        symbol: summary.symbol, name: summary.displayName, quantity: quantity, flows: flows,
        faceValue: summary.faceValue, marketPricePercent: summary.lastPricePercent,
        accruedInterest: accruedInScheduleMoney(published: summary.accruedInterest, publishedAt: now,
                                                faceValue: summary.faceValue, flows: flows, now: now),
        purchasePrice: price, purchaseDate: now,
        categoryKey: summary.category?.rawValue ?? "", currencyCode: summary.currencyCode,
        issuerID: issuer?.id ?? "", issuerName: shortIssuerName(issuer?.name ?? ""),
        isGovernment: summary.category == .government,
        isFloating: summary.couponType == .floating || summary.couponType == .indexed,
        offerDate: summary.offerDate, buybackPrice: summary.buybackPrice
    )
}

/// Per-portfolio analytics settings, kept in UserDefaults (`bonds.analytics.<portfolio id>`).
public struct AnalyticsSettings: Codable, Equatable, Sendable {
    public var account: TaxAccount = .brokerage
    /// "0.13" or "0.15".
    public var rate = "0.13"
    /// The monthly income goal as typed; "" = none.
    public var goalText = ""

    public init() {}

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        account = (try? c.decodeIfPresent(String.self, forKey: .account)).flatMap { $0.flatMap(TaxAccount.init(rawValue:)) } ?? .brokerage
        let rate = (try? c.decodeIfPresent(String.self, forKey: .rate)) ?? nil
        self.rate = ["0.13", "0.15"].contains(rate ?? "") ? rate! : "0.13"
        goalText = ((try? c.decodeIfPresent(String.self, forKey: .goalText)) ?? nil) ?? ""
    }

    enum CodingKeys: String, CodingKey { case account, rate, goalText }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(account.rawValue, forKey: .account)
        try c.encode(rate, forKey: .rate)
        try c.encode(goalText, forKey: .goalText)
    }

    static func key(_ portfolioID: UUID) -> String { "bonds.analytics.\(portfolioID.uuidString)" }

    static func load(_ defaults: UserDefaults, portfolioID: UUID) -> AnalyticsSettings {
        guard let data = defaults.data(forKey: key(portfolioID)),
              let value = try? JSONDecoder().decode(AnalyticsSettings.self, from: data) else { return AnalyticsSettings() }
        return value
    }

    func save(_ defaults: UserDefaults, portfolioID: UUID) {
        defaults.set(try? JSONEncoder().encode(self), forKey: Self.key(portfolioID))
    }

    var rateDecimal: Decimal { Decimal(string: rate) ?? Decimal(string: "0.13")! }
}

/// Everything the analytics screen shows, computed at once from the positions' metrics.
public struct AnalyticsReport {
    public let metrics: [PositionMetrics]
    public let summary: PortfolioSummary
    public let categories: [BreakdownSlice]
    public let currencies: [BreakdownSlice]
    public let couponTypes: [BreakdownSlice]
    public let concentration: Concentration
    public let redemptions: [YearAmount]
    public let riskPoints: [RiskPoint]
    public let rateShock: [RateShockRow]
    /// Positions left out: no schedule yet.
    public let missing: [String]
}

public enum BondAnalytics {
    /// The coupon type groups of the breakdown.
    static func couponGroup(_ m: PositionMetrics) -> String {
        if m.position.isFloating { return "floating" }
        if m.isEstimated { return "unknown" }
        return "fixed"
    }

    public static func report(positions: [AnalyticsPosition], missing: [String], curve: YieldCurve?, curveCurrency: String?,
                              now: Date, compounding: YieldCompounding) -> AnalyticsReport {
        let metrics = positions.map { PortfolioAnalytics.metrics($0, now: now, compounding: compounding) }
        let points = curve?.points.map { CurvePoint(years: $0.years, yieldPercent: $0.yieldPercent) }
        return AnalyticsReport(
            metrics: metrics,
            summary: PortfolioAnalytics.summary(metrics, now: now),
            categories: PortfolioAnalytics.breakdown(metrics, key: { $0.position.categoryKey }),
            currencies: PortfolioAnalytics.breakdown(metrics, key: { $0.position.currencyCode }),
            couponTypes: PortfolioAnalytics.breakdown(metrics, key: couponGroup),
            concentration: PortfolioAnalytics.concentration(metrics, warnAbove: BondAnalyticsConstants.issuerWarnShare),
            redemptions: PortfolioAnalytics.redemptionsByYear(metrics, timeZone: BondAnalyticsConstants.moscow),
            riskPoints: PortfolioAnalytics.riskMap(metrics, curve: points, onCurve: { $0.position.currencyCode == curveCurrency }),
            rateShock: PortfolioAnalytics.rateShock(metrics, shiftsBp: BondAnalyticsConstants.rateShiftsBp, now: now, compounding: compounding),
            missing: missing
        )
    }
}

/// Before/after of adding a bond: what the preview shows.
public struct PurchaseImpact {
    public let before: PortfolioSummary?
    public let after: PortfolioSummary
    public let issuerShareAfter: Double
    public let topIssuerShareBefore: Double?
    public let topIssuerShareAfter: Double
    /// True when the candidate's issuer crosses the warning share.
    public let issuerOverweight: Bool
    /// The candidate's own yield (fraction) and duration; nil when the model can't solve them.
    public let candidateYield: Double?
    public let candidateDuration: Double?
}

func purchaseImpact(current: [AnalyticsPosition], candidate: AnalyticsPosition, now: Date, compounding: YieldCompounding) -> PurchaseImpact {
    let before = current.map { PortfolioAnalytics.metrics($0, now: now, compounding: compounding) }
    // Adding a bond already held adds to its quantity.
    let merged: [AnalyticsPosition] = current.contains { $0.symbol == candidate.symbol }
        ? current.map { $0.symbol == candidate.symbol ? $0.with(quantity: $0.quantity + candidate.quantity) : $0 }
        : current + [candidate]
    let after = merged.map { PortfolioAnalytics.metrics($0, now: now, compounding: compounding) }
    let concentrationAfter = PortfolioAnalytics.concentration(after, warnAbove: BondAnalyticsConstants.issuerWarnShare)
    let key = candidate.issuerKey
    let mine = PortfolioAnalytics.metrics(candidate, now: now, compounding: compounding)
    return PurchaseImpact(
        before: before.isEmpty ? nil : PortfolioAnalytics.summary(before, now: now),
        after: PortfolioAnalytics.summary(after, now: now),
        issuerShareAfter: concentrationAfter.issuers.first { $0.key == key }?.share ?? 0,
        topIssuerShareBefore: before.isEmpty ? nil : PortfolioAnalytics.concentration(before).topShare,
        topIssuerShareAfter: concentrationAfter.topShare,
        issuerOverweight: concentrationAfter.overweight.contains(key),
        candidateYield: mine.yield,
        candidateDuration: mine.macaulayYears
    )
}

extension AnalyticsPosition {
    func with(quantity: Int) -> AnalyticsPosition {
        AnalyticsPosition(symbol: symbol, name: name, quantity: quantity, flows: flows, faceValue: faceValue,
                          marketPricePercent: marketPricePercent, accruedInterest: accruedInterest,
                          purchasePrice: purchasePrice, purchaseDate: purchaseDate, categoryKey: categoryKey,
                          currencyCode: currencyCode, issuerID: issuerID, issuerName: issuerName,
                          isGovernment: isGovernment, isFloating: isFloating, offerDate: offerDate, buybackPrice: buybackPrice)
    }
}

/// Drives the portfolio's analytics screen: loads the positions' schedules (through the portfolio
/// model), market prices, issuers and the government curve, then computes the report, the tax
/// picture, the income goal and the default scenario. Settings persist per portfolio.
@MainActor
@Observable
public final class BondAnalyticsViewModel {
    public let base: BondPortfolioViewModel
    private let bondStore: BondStore
    private let portfolioStore: PortfolioStore
    private let registry: ExchangeRegistry
    private let defaults: UserDefaults

    public private(set) var prices: [String: BondPrice] = [:]
    public private(set) var curve: YieldCurve?
    public private(set) var compounding: YieldCompounding = .annual
    public private(set) var isLoading = false
    public private(set) var isLoaded = false
    public var errorMessage: String?
    public private(set) var settings: AnalyticsSettings
    /// The issuer the default scenario hits; nil = the largest non-government one.
    public var defaultIssuer: String?
    public var recovery: Double = 0

    public init(base: BondPortfolioViewModel, bondStore: BondStore, portfolioStore: PortfolioStore,
                registry: ExchangeRegistry, defaults: UserDefaults = .standard) {
        self.base = base
        self.bondStore = bondStore
        self.portfolioStore = portfolioStore
        self.registry = registry
        self.defaults = defaults
        settings = AnalyticsSettings.load(defaults, portfolioID: base.portfolio.id)
    }

    public var exchange: ExchangeID { base.exchange }

    /// Positions, schedules, then prices, issuers and the curve; a failed extra only loses its figure.
    public func load(now: Date = .now) async {
        isLoading = true
        defer {
            isLoading = false
            isLoaded = true
        }
        base.reload()
        await base.loadMissingSchedules(now: now)
        errorMessage = base.errorMessage
        guard let provider = await registry.bondProvider(for: exchange) else { return }
        compounding = provider.yieldCompounding
        let symbols = base.positions.filter { $0.quantity > 0 }.map(\.symbol)
        guard !symbols.isEmpty else { return }
        do {
            prices = try await provider.fetchBondPrices(symbols: symbols)
        } catch {
            errorMessage = L("web_analytics_error_prices")
        }
        if let extras = provider as? any BondIssuerProviding {
            let unknown = symbols.filter { (base.cachedBond($0)?.issuerID ?? "").isEmpty }
            if !unknown.isEmpty, let issuers = try? await extras.fetchBondIssuers(symbols: unknown) {
                for (symbol, issuer) in issuers {
                    if let bond = base.cachedBond(symbol) { try? bondStore.saveIssuer(bond, id: issuer.id, name: issuer.name) }
                }
            }
            curve = (try? await extras.fetchYieldCurve()) ?? nil
        }
    }

    /// The analytics positions and the names of those without a schedule yet.
    func positions(now: Date = .now) -> (positions: [AnalyticsPosition], missing: [String]) {
        var positions: [AnalyticsPosition] = []
        var missing: [String] = []
        for position in base.positions where position.quantity > 0 {
            if let mapped = analyticsPosition(position: position, bond: base.cachedBond(position.symbol),
                                              price: prices[position.symbol], now: now) {
                positions.append(mapped)
            } else {
                missing.append(position.displayName)
            }
        }
        return (positions, missing)
    }

    public func report(now: Date = .now) -> AnalyticsReport {
        let (positions, missing) = positions(now: now)
        return BondAnalytics.report(positions: positions, missing: missing, curve: curve,
                                    curveCurrency: curve == nil ? nil : exchange.currencyCode, now: now, compounding: compounding)
    }

    public func tax(_ report: AnalyticsReport, now: Date = .now) -> PortfolioTaxResult {
        PortfolioTax.calculate(metrics: report.metrics, settings: TaxSettings(account: settings.account, rate: settings.rateDecimal),
                               now: now, compounding: compounding)
    }

    /// The coupon tax rate the income goal applies: 0 on the exempt accounts.
    var couponTaxRate: Decimal {
        settings.account == .brokerage || settings.account == .iisA ? settings.rateDecimal : 0
    }

    var goal: Decimal? { parseDecimal(settings.goalText).flatMap { $0 > 0 ? $0 : nil } }

    public func incomeGoal(_ report: AnalyticsReport, now: Date = .now) -> IncomeGoalResult? {
        guard let target = goal else { return nil }
        let holdings = report.metrics.map { BondHolding(name: $0.position.name, quantity: $0.position.quantity, flows: $0.position.flows) }
        return try? IncomeGoal.calculate(
            payments: BondLadder.calendar(holdings: holdings, from: now, shiftingToBusinessDays: BondAnalyticsConstants.moscowCalendar),
            target: target, couponTaxRate: couponTaxRate, currentYield: report.summary.currentYield,
            now: now, timeZone: BondAnalyticsConstants.moscow
        )
    }

    /// The issuer the scenario hits: the chosen one while held, else the largest non-government one,
    /// else the largest.
    public func scenarioIssuer(_ report: AnalyticsReport) -> String? {
        let issuers = report.concentration.issuers
        if let defaultIssuer, issuers.contains(where: { $0.key == defaultIssuer }) { return defaultIssuer }
        return (issuers.first { !$0.isGovernment } ?? issuers.first)?.key
    }

    public func defaultScenario(_ report: AnalyticsReport) -> DefaultScenario? {
        scenarioIssuer(report).map { PortfolioAnalytics.issuerDefault(report.metrics, issuerKey: $0, recovery: recovery) }
    }

    public func updateSettings(_ change: (inout AnalyticsSettings) -> Void) {
        change(&settings)
        settings.save(defaults, portfolioID: base.portfolio.id)
    }

    /// Manual portfolios only: a strategy-created one changes through its strategy.
    public var canEditPositions: Bool { !base.isManaged }

    public func purchaseDate(_ position: BondPositionEntity) -> Date { position.purchaseDate ?? position.createdAt }

    public func setPurchaseDate(_ position: BondPositionEntity, _ date: Date?) {
        try? portfolioStore.setPurchaseDate(position, date: date)
    }
}

/// The add screen's preview: fetches the candidate's schedule and issuer once per bond, then compares
/// the portfolio before and after for a quantity and price.
@MainActor
@Observable
public final class PurchasePreviewModel {
    private let registry: ExchangeRegistry
    private let exchange: ExchangeID
    private let heldSymbols: () -> [String]
    private let current: ([String: BondPrice]) -> [AnalyticsPosition]
    /// The held bonds' market prices, fetched once with the first selection.
    private var prices: [String: BondPrice]?

    public private(set) var summary: BondSummary?
    public private(set) var flows: [BondCashFlow]?
    public private(set) var issuer: BondIssuer?
    public private(set) var compounding: YieldCompounding = .annual
    public private(set) var isLoading = false
    public private(set) var failed = false
    private var generation = 0

    init(registry: ExchangeRegistry, exchange: ExchangeID, heldSymbols: @escaping () -> [String],
         current: @escaping ([String: BondPrice]) -> [AnalyticsPosition]) {
        self.registry = registry
        self.exchange = exchange
        self.heldSymbols = heldSymbols
        self.current = current
    }

    /// The portfolio model's held positions as the analytics sees them.
    convenience init(registry: ExchangeRegistry, portfolio: BondPortfolioViewModel) {
        self.init(
            registry: registry, exchange: portfolio.exchange,
            heldSymbols: { portfolio.positions.filter { $0.quantity > 0 }.map(\.symbol) },
            current: { prices in
                portfolio.positions.compactMap {
                    analyticsPosition(position: $0, bond: portfolio.cachedBond($0.symbol), price: prices[$0.symbol], now: .now)
                }
            }
        )
    }

    public func select(_ summary: BondSummary) async {
        generation += 1
        let mine = generation
        self.summary = summary
        flows = nil
        issuer = nil
        failed = false
        isLoading = true
        defer { if mine == generation { isLoading = false } }
        guard let provider = await registry.bondProvider(for: exchange) else {
            failed = true
            return
        }
        compounding = provider.yieldCompounding
        if prices == nil {
            let symbols = heldSymbols()
            prices = symbols.isEmpty ? [:] : ((try? await provider.fetchBondPrices(symbols: symbols)) ?? [:])
        }
        do {
            let schedule = try await provider.fetchBondSchedule(symbol: summary.symbol)
            let issuers = await (try? (provider as? any BondIssuerProviding)?.fetchBondIssuers(symbols: [summary.symbol])) ?? nil
            guard mine == generation else { return }
            flows = schedule.flows
            issuer = issuers?[summary.symbol]
        } catch {
            if mine == generation { failed = true }
        }
    }

    public func impact(quantityText: String, priceText: String, now: Date = .now) -> PurchaseImpact? {
        guard let summary, let flows, !flows.isEmpty,
              let quantity = Int(quantityText.trimmingCharacters(in: .whitespaces)), quantity >= 1 else { return nil }
        let price = parseDecimal(priceText).flatMap { $0 > 0 ? $0 : nil }
        let candidate = candidatePosition(summary: summary, flows: flows, issuer: issuer, quantity: quantity, price: price, now: now)
        return purchaseImpact(current: current(prices ?? [:]), candidate: candidate, now: now, compounding: compounding)
    }
}

// MARK: - Compare

/// One bond's column on the compare screen.
public struct CompareColumn: Identifiable {
    public let summary: BondSummary
    public let issuer: BondIssuer?
    /// Model figures for one bond at the market price; nil until the schedule is loaded or without one.
    public let metrics: PositionMetrics?
    /// The yield after 13 % НДФЛ on a brokerage account, bought today (fraction).
    public let netYield: Double?
    /// Price change if rates rise by 1 percentage point, as a share of the price.
    public let shockUp: Double?
    public let nextCoupon: Date?
    public let couponsPerYear: Int?
    public let failed: Bool
    public var id: String { summary.symbol }
}

public let maxCompared = 3

func compareColumn(summary: BondSummary, issuer: BondIssuer?, flows: [BondCashFlow]?, compounding: YieldCompounding, now: Date) -> CompareColumn {
    let nextCoupon = flows?.first { $0.kind == .coupon && $0.date > now }?.date ?? summary.nextCouponDate
    let couponsPerYear = summary.couponPeriodDays.flatMap { $0 > 0 ? Int((365.0 / Double($0)).rounded()) : nil }
    guard let flows, !flows.isEmpty else {
        return CompareColumn(summary: summary, issuer: issuer, metrics: nil, netYield: nil, shockUp: nil,
                             nextCoupon: nextCoupon, couponsPerYear: couponsPerYear, failed: flows == nil)
    }
    let position = candidatePosition(summary: summary, flows: flows, issuer: issuer, quantity: 1, price: nil, now: now)
    let metrics = PortfolioAnalytics.metrics(position, now: now, compounding: compounding)
    let tax = PortfolioTax.calculate(metrics: [metrics], settings: TaxSettings(account: .brokerage, rate: Decimal(string: "0.13")!),
                                     now: now, compounding: compounding)
    let shock = PortfolioAnalytics.rateShock([metrics], shiftsBp: [100], now: now, compounding: compounding).first
    let value = NSDecimalNumber(decimal: metrics.value).doubleValue
    let shockUp: Double? = position.isFloating ? 0
        : (value > 0 && !(shock?.byPosition.isEmpty ?? true)) ? NSDecimalNumber(decimal: shock!.change).doubleValue / value : nil
    return CompareColumn(summary: summary, issuer: issuer, metrics: metrics, netYield: tax.netYield, shockUp: shockUp,
                         nextCoupon: nextCoupon, couponsPerYear: couponsPerYear, failed: false)
}

/// The compare screen: up to three bonds side by side.
@MainActor
@Observable
public final class BondCompareViewModel {
    private let registry: ExchangeRegistry
    public let exchange: ExchangeID

    public private(set) var columns: [CompareColumn] = []
    public private(set) var symbols: [String] = []
    public private(set) var isLoading = false
    public var errorMessage: String?
    /// The market list, for the "add a bond" search.
    public private(set) var list: [BondSummary] = []

    public init(registry: ExchangeRegistry, exchange: ExchangeID, symbols: [String] = []) {
        self.registry = registry
        self.exchange = exchange
        self.symbols = Array(NSOrderedSet(array: symbols).array as? [String] ?? []).prefix(maxCompared).map { $0 }
    }

    public func add(_ symbol: String, now: Date = .now) async {
        guard !symbols.contains(symbol), symbols.count < maxCompared else { return }
        symbols.append(symbol)
        await load(now: now)
    }

    public func remove(_ symbol: String) {
        symbols.removeAll { $0 == symbol }
        columns.removeAll { $0.summary.symbol == symbol }
    }

    public func load(now: Date = .now) async {
        guard let provider = await registry.bondProvider(for: exchange) else {
            errorMessage = String(localized: "error_bonds_unavailable")
            return
        }
        isLoading = true
        defer { isLoading = false }
        if list.isEmpty {
            do {
                list = try await provider.fetchBonds()
            } catch {
                errorMessage = String(localized: "error_load_bonds")
                return
            }
        }
        let known = symbols.compactMap { symbol in list.first { $0.symbol == symbol } }
        let issuers = await (try? (provider as? any BondIssuerProviding)?.fetchBondIssuers(symbols: known.map(\.symbol))) ?? nil
        var result: [CompareColumn] = []
        for summary in known {
            if let existing = columns.first(where: { $0.summary.symbol == summary.symbol && !$0.failed }) {
                result.append(existing)
                continue
            }
            let flows = try? await provider.fetchBondSchedule(symbol: summary.symbol).flows
            result.append(compareColumn(summary: summary, issuer: issuers?[summary.symbol], flows: flows,
                                        compounding: provider.yieldCompounding, now: now))
        }
        columns = result
    }

    /// Market list rows matching a query, not already compared.
    public func search(_ query: String) -> [BondSummary] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        guard !q.isEmpty else { return [] }
        return Array(list.filter { !symbols.contains($0.symbol) && matchesBond($0, q) }.prefix(50))
    }
}
