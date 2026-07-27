import Foundation
import Observation
import Core
import ExchangeKit
import Persistence

/// Drives the bond card: loads the payment schedule (cache-first), parses the
/// user's inputs and computes yields/duration/tax/sizing via `Core`.
/// SwiftUI-free for unit testing.
@MainActor
@Observable
public final class BondDetailViewModel {
    /// How long a cached schedule stays fresh. Coupon schedules change rarely
    /// (new floater coupons, offers) — a day is plenty.
    private static let flowsMaxAge: TimeInterval = 86_400
    /// How long the exchange's НКД snapshot is trusted. НКД grows every day,
    /// so past this age it is recomputed from the schedule instead.
    private static let accruedMaxAge: TimeInterval = 86_400

    /// Reference snapshot shown by the card; replaced by `refresh()`.
    public private(set) var detail: BondDetail
    private let store: BondStore
    private let portfolioStore: PortfolioStore
    private let registry: ExchangeRegistry

    // MARK: Inputs (bound to text fields)

    /// How the user types the price: brokers' apps show money, terminals quote
    /// percent of face. Money is the default; percent is the fallback.
    public enum PriceInputMode: String, Sendable, CaseIterable {
        case money
        case percent
    }

    public var priceMode: PriceInputMode = .money
    /// Clean price, interpreted per `priceMode` (money or percent of face).
    public var priceText = ""
    /// Broker commission in percent of trade value (bond fees are percentage).
    public var commissionText = ""
    /// Tax rate in percent. 13 is the common RU retail rate.
    public var taxRateText = BondCalcDraft.defaultTaxText
    /// Bank-deposit annual rate in percent, for the comparison block.
    public var depositRateText = ""
    /// How many bonds to buy for the coupon-reinvestment simulation.
    public var reinvestQuantityText = ""

    // MARK: Draft persistence

    /// Snapshot of the inputs for `CalcDraftStore` (see the futures calculators).
    var draft: BondCalcDraft {
        BondCalcDraft(
            isMoneyPrice: priceMode == .money,
            priceText: priceText,
            commissionText: commissionText,
            taxRateText: taxRateText,
            depositRateText: depositRateText,
            reinvestQuantityText: reinvestQuantityText
        )
    }

    func apply(_ draft: BondCalcDraft) {
        priceMode = draft.isMoneyPrice ? .money : .percent
        priceText = draft.priceText
        commissionText = draft.commissionText
        taxRateText = draft.taxRateText
        depositRateText = draft.depositRateText
        reinvestQuantityText = draft.reinvestQuantityText ?? ""
    }

    // MARK: Schedule

    public private(set) var flows: [BondCashFlow] = []
    /// True when the exchange lists future coupons it hasn't set yet
    /// (floaters) — every yield on the card is then an estimate and the UI
    /// shows a warning badge.
    public private(set) var hasUndeterminedCoupons = false
    public private(set) var isLoadingFlows = false
    public var errorMessage: String?

    /// Whether the bond is a FAVORITE (drives the star button). Independent
    /// of the portfolio positions below.
    public private(set) var isTracked = false
    /// Portfolios of the exchange, for the card's portfolio picker.
    public private(set) var portfolios: [BondPortfolioEntity] = []
    /// The portfolio the card's quantity field edits.
    public var selectedPortfolioID: UUID? {
        didSet { refreshPortfolioQuantity() }
    }
    /// Position size in the selected portfolio.
    public private(set) var portfolioQuantityText = ""

    public init(
        detail: BondDetail,
        store: BondStore,
        portfolioStore: PortfolioStore,
        registry: ExchangeRegistry
    ) {
        self.detail = detail
        self.store = store
        self.portfolioStore = portfolioStore
        self.registry = registry
        refreshTrackedState()
    }

    // MARK: Roles (favorite / portfolios)

    public func refreshTrackedState() {
        let entity = try? store.bond(
            symbol: detail.symbol, exchangeIDRaw: detail.exchange.rawValue
        )
        isTracked = entity?.isFavorite ?? false
        // Only manual portfolios: a strategy-managed one changes solely
        // through its strategy, so the card must not edit it.
        portfolios = ((try? portfolioStore.portfolios(
            forExchange: detail.exchange.rawValue
        )) ?? []).filter { !$0.isStrategyManaged }
        if selectedPortfolioID == nil || !portfolios.contains(where: { $0.id == selectedPortfolioID }) {
            selectedPortfolioID = portfolios.first?.id
        } else {
            refreshPortfolioQuantity()
        }
    }

    private func refreshPortfolioQuantity() {
        guard let selectedPortfolioID,
              let position = try? portfolioStore.position(
                  symbol: detail.symbol, portfolioID: selectedPortfolioID
              ) else {
            portfolioQuantityText = ""
            return
        }
        portfolioQuantityText = position.quantity > 0 ? String(position.quantity) : ""
    }

    /// Favorites on this exchange — the free-tier cap counts these.
    public var trackedCount: Int {
        (try? store.favorites(forExchange: detail.exchange.rawValue).count) ?? 0
    }

    /// Star button: toggle the favorite role. An entity held by any portfolio
    /// survives un-starring (it stays a cache row for the positions).
    /// Returns the new favorite state.
    @discardableResult
    public func toggleTracked(now: Date = Date()) -> Bool {
        do {
            if let entity = try store.bond(
                symbol: detail.symbol, exchangeIDRaw: detail.exchange.rawValue
            ) {
                if entity.isFavorite {
                    let hasPosition = (try? portfolioStore.hasPosition(
                        symbol: detail.symbol, exchangeIDRaw: detail.exchange.rawValue
                    )) ?? false
                    try store.removeFromFavorites(entity, hasPosition: hasPosition)
                } else {
                    try store.setFavorite(entity, true)
                }
            } else {
                try ensureEntity(isFavorite: true, now: now)
            }
            refreshTrackedState()
        } catch {
            errorMessage = String(localized: "error_add_bond")
        }
        return isTracked
    }

    /// Portfolio field on the card: persist the typed position size in the
    /// SELECTED portfolio. With no portfolio yet, typing a quantity creates
    /// the default one. The bond's cache row is created holding-only when
    /// missing (NOT a favorite) — the roles stay independent.
    public func setPortfolioQuantity(_ text: String, now: Date = Date()) {
        portfolioQuantityText = text
        let quantity = parseDecimal(text)
            .map { max(0, NSDecimalNumber(decimal: $0).intValue) } ?? 0
        do {
            if selectedPortfolioID == nil, quantity > 0 {
                let created = try portfolioStore.createPortfolio(
                    name: String(localized: "portfolio_default_name"),
                    exchangeIDRaw: detail.exchange.rawValue,
                    now: now
                )
                portfolios = try portfolioStore.portfolios(forExchange: detail.exchange.rawValue)
                selectedPortfolioID = created.id
                portfolioQuantityText = text            // the didSet reset it
            }
            guard let selectedPortfolioID else { return }
            if (try store.bond(
                symbol: detail.symbol, exchangeIDRaw: detail.exchange.rawValue
            )) == nil, quantity > 0 {
                try ensureEntity(isFavorite: false, now: now)
            }
            try portfolioStore.upsertPosition(
                portfolioID: selectedPortfolioID,
                exchangeIDRaw: detail.exchange.rawValue,
                symbol: detail.symbol,
                displayName: detail.displayName,
                quantity: quantity,
                now: now
            )
        } catch {
            errorMessage = String(localized: "error_add_bond")
        }
    }

    /// Create the entity from the card's snapshot, caching the already-loaded
    /// schedule so the row works offline right away.
    @discardableResult
    private func ensureEntity(isFavorite: Bool, now: Date) throws -> BondEntity {
        let entity = try store.add(
            exchangeIDRaw: detail.exchange.rawValue,
            symbol: detail.symbol,
            isin: detail.isin,
            displayName: detail.displayName,
            currencyCode: detail.currencyCode,
            faceValue: detail.faceValue,
            couponValue: detail.couponValue,
            couponPercent: detail.couponPercent,
            couponPeriodDays: detail.couponPeriodDays ?? 0,
            nextCouponDate: detail.nextCouponDate,
            maturityDate: detail.maturityDate,
            offerDate: detail.offerDate,
            buybackPrice: detail.buybackPrice,
            accruedInterest: detail.accruedInterest,
            listingLevel: detail.listingLevel ?? 0,
            categoryRaw: detail.category?.rawValue ?? "",
            isFavorite: isFavorite,
            now: now
        )
        if !flows.isEmpty {
            try? store.saveCashFlows(
                entity,
                flows: flows,
                hasUndeterminedCoupons: hasUndeterminedCoupons,
                updatedAt: now
            )
        }
        return entity
    }

    /// The market's yield-quoting convention: the card's YTM must match the
    /// terminal (MOEX = effective annual; US Treasuries = semiannual BEY).
    public private(set) var yieldCompounding: YieldCompounding = .annual

    /// Cache-first schedule load: a fresh cached schedule wins; otherwise the
    /// exchange is queried and the result cached; a stale cache is the fallback
    /// when the network fails (so the card works offline).
    public func loadFlows(now: Date = Date()) async {
        // Resolve the yield convention first — it must be right even when the
        // schedule comes from the cache and the provider is never queried.
        if let provider = await registry.bondProvider(for: detail.exchange) {
            yieldCompounding = provider.yieldCompounding
        }
        guard flows.isEmpty else { return }
        let entity = try? store.bond(
            symbol: detail.symbol, exchangeIDRaw: detail.exchange.rawValue
        )
        if let entity,
           let updatedAt = entity.flowsUpdatedAt,
           now.timeIntervalSince(updatedAt) < Self.flowsMaxAge {
            let cached = entity.cashFlows()
            if !cached.isEmpty {
                flows = cached
                hasUndeterminedCoupons = entity.hasUndeterminedCoupons
                return
            }
        }

        guard let provider = await registry.bondProvider(for: detail.exchange) else {
            errorMessage = String(localized: "error_bonds_unavailable")
            return
        }
        isLoadingFlows = true
        defer { isLoadingFlows = false }
        do {
            let schedule = try await provider.fetchBondSchedule(symbol: detail.symbol)
            flows = schedule.flows
            hasUndeterminedCoupons = schedule.hasUndeterminedCoupons
            if let entity {
                try? store.saveCashFlows(
                    entity,
                    flows: schedule.flows,
                    hasUndeterminedCoupons: schedule.hasUndeterminedCoupons,
                    updatedAt: now
                )
            }
            if schedule.flows.isEmpty {
                errorMessage = String(localized: "error_load_schedule")
            }
        } catch {
            if let entity {                                 // stale cache fallback
                flows = entity.cashFlows()
                hasUndeterminedCoupons = entity.hasUndeterminedCoupons
            }
            if flows.isEmpty {
                errorMessage = String(localized: "error_load_schedule")
            }
        }
    }

    /// Pull-to-refresh: refetch the reference snapshot (НКД, next coupon,
    /// offer) and the schedule, bypassing both caches. A tracked entity gets
    /// the fresh data persisted.
    public func refresh(now: Date = Date()) async {
        guard let provider = await registry.bondProvider(for: detail.exchange) else {
            errorMessage = String(localized: "error_bonds_unavailable")
            return
        }
        do {
            if let summary = try await provider.fetchBond(symbol: detail.symbol) {
                detail = BondDetail(summary: summary, exchange: detail.exchange, accruedAsOf: now)
                if (try? store.bond(
                    symbol: detail.symbol, exchangeIDRaw: detail.exchange.rawValue
                )) != nil {
                    _ = try? store.add(
                        exchangeIDRaw: detail.exchange.rawValue,
                        symbol: detail.symbol,
                        isin: detail.isin,
                        displayName: detail.displayName,
                        currencyCode: detail.currencyCode,
                        faceValue: detail.faceValue,
                        couponValue: detail.couponValue,
                        couponPercent: detail.couponPercent,
                        couponPeriodDays: detail.couponPeriodDays ?? 0,
                        nextCouponDate: detail.nextCouponDate,
                        maturityDate: detail.maturityDate,
                        offerDate: detail.offerDate,
                        buybackPrice: detail.buybackPrice,
                        accruedInterest: detail.accruedInterest,
                        listingLevel: detail.listingLevel ?? 0,
                        categoryRaw: detail.category?.rawValue ?? "",
                        now: now
                    )
                }
            }
            let schedule = try await provider.fetchBondSchedule(symbol: detail.symbol)
            flows = schedule.flows
            hasUndeterminedCoupons = schedule.hasUndeterminedCoupons
            if let entity = try? store.bond(
                symbol: detail.symbol, exchangeIDRaw: detail.exchange.rawValue
            ) {
                try? store.saveCashFlows(
                    entity,
                    flows: schedule.flows,
                    hasUndeterminedCoupons: schedule.hasUndeterminedCoupons,
                    updatedAt: now
                )
            }
            errorMessage = nil
        } catch {
            errorMessage = String(localized: "error_refresh_bond")
        }
    }

    // MARK: Derived inputs

    /// Parsed clean price normalized to percent of face (the unit `BondMath`
    /// expects); nil until the user types a valid one.
    public var cleanPricePercent: Decimal? {
        guard let value = parseDecimal(priceText), value > 0 else { return nil }
        switch priceMode {
        case .percent:
            return value
        case .money:
            guard detail.faceValue > 0 else { return nil }
            return value / detail.faceValue * 100
        }
    }

    /// Commission as a fraction of trade value (0.003 for "0,3").
    var commissionRate: Decimal {
        max(0, (parseDecimal(commissionText) ?? 0) / 100)
    }

    /// Tax as a fraction, clamped to a sane [0, 1) range.
    var taxRate: Decimal {
        min(max((parseDecimal(taxRateText) ?? 0) / 100, 0), Decimal(string: "0.99")!)
    }

    /// Accrued coupon (НКД). The exchange-published value is trusted only
    /// while fresh — НКД grows daily, so a stale snapshot is recomputed from
    /// the cached schedule (previous/next coupon dates), falling back to the
    /// summary's coupon fields, and only then to the stale published value.
    public func accruedInterest(now: Date = Date()) -> Decimal {
        if let published = detail.accruedInterest,
           let asOf = detail.accruedAsOf,
           now >= asOf,
           now.timeIntervalSince(asOf) < Self.accruedMaxAge {
            return published
        }
        if let fromSchedule = accruedFromSchedule(now: now) { return fromSchedule }
        if let fromFields = accruedFromCouponFields(now: now) { return fromFields }
        return detail.accruedInterest ?? 0
    }

    /// Elapsed share of the current coupon, from the schedule's previous and
    /// next coupon dates. nil when the schedule doesn't bracket `now`.
    private func accruedFromSchedule(now: Date) -> Decimal? {
        let coupons = flows.filter { $0.kind == .coupon }
        guard let previous = coupons.last(where: { $0.date <= now }),
              let next = coupons.first(where: { $0.date > now }),
              next.amount > 0 else {
            return nil
        }
        let periodDays = Int(next.date.timeIntervalSince(previous.date) / 86_400)
        let elapsedDays = Int(now.timeIntervalSince(previous.date) / 86_400)
        return try? BondMath.accruedInterest(
            couponValue: next.amount,
            couponPeriodDays: periodDays,
            daysSinceCouponStart: min(max(elapsedDays, 0), periodDays)
        )
    }

    /// Elapsed share of the current coupon from the summary fields alone —
    /// works before the schedule has loaded.
    private func accruedFromCouponFields(now: Date) -> Decimal? {
        guard let couponValue = detail.couponValue,
              let period = detail.couponPeriodDays, period > 0,
              let nextCoupon = detail.nextCouponDate, nextCoupon > now else {
            return nil
        }
        let daysToNext = Int(nextCoupon.timeIntervalSince(now) / 86_400)
        let daysSinceStart = min(max(period - daysToNext, 0), period)
        return try? BondMath.accruedInterest(
            couponValue: couponValue,
            couponPeriodDays: period,
            daysSinceCouponStart: daysSinceStart
        )
    }

    /// Coupon money per year, for the current yield: prefer the published
    /// annual rate, else annualize the per-period coupon.
    private var annualCoupon: Decimal? {
        if let percent = detail.couponPercent, percent > 0 {
            return detail.faceValue * percent / 100
        }
        if let value = detail.couponValue, let period = detail.couponPeriodDays, period > 0 {
            return value * 365 / Decimal(period)
        }
        return nil
    }

    // MARK: Output

    /// Everything the card shows, computed from the current inputs.
    /// Individual metrics are nil when their inputs don't apply (no offer,
    /// no budget typed, solver out of range).
    public struct Output {
        public let accrued: Decimal
        public let dirtyPrice: Decimal
        public let yieldToMaturity: Decimal?
        public let yieldToOffer: Decimal?
        public let currentYield: Decimal?
        public let macaulayYears: Decimal?
        public let modifiedDuration: Decimal?
        /// Estimated price change (money per bond) if rates rise 1 п.п.
        public let priceChangePlus1pp: Decimal?
        public let taxAmount: Decimal?
        public let netAnnualYield: Decimal?
        public let advantageOverDeposit: Decimal?
        /// Coupon-reinvestment simulation for the typed quantity, walked
        /// through this bond's actual schedule.
        public let reinvestment: BondReinvestmentResult?
    }

    /// nil until the price is typed and the schedule is loaded.
    public func output(now: Date = Date()) -> Output? {
        guard let clean = cleanPricePercent, !flows.isEmpty else { return nil }

        let accrued = accruedInterest(now: now)
        let dirty = BondMath.dirtyPrice(
            cleanPricePercent: clean,
            faceValue: detail.faceValue,
            accruedInterest: accrued
        )

        let ytm = try? BondMath.yieldToMaturity(
            dirtyPrice: dirty, flows: flows, settlement: now, compounding: yieldCompounding
        )

        var yieldToOffer: Decimal?
        if let offerDate = detail.offerDate, offerDate > now {
            let offerPrice = detail.buybackPrice ?? detail.faceValue
            let offerFlows = BondMath.flowsToOffer(flows, offerDate: offerDate, offerPrice: offerPrice)
            yieldToOffer = try? BondMath.yieldToMaturity(
                dirtyPrice: dirty, flows: offerFlows, settlement: now, compounding: yieldCompounding
            )
        }

        let currentYield = annualCoupon.flatMap {
            try? BondMath.currentYield(
                annualCoupon: $0,
                cleanPrice: detail.faceValue * clean / 100
            )
        }

        var macaulay: Decimal?
        var modified: Decimal?
        var priceChange: Decimal?
        if let ytm {
            macaulay = try? BondMath.macaulayDuration(
                yield: ytm, flows: flows, settlement: now, compounding: yieldCompounding
            )
            if let macaulay {
                let mod = BondMath.modifiedDuration(
                    macaulayDuration: macaulay, yield: ytm, compounding: yieldCompounding
                )
                modified = mod
                if let convexity = try? BondMath.convexity(
                    yield: ytm, flows: flows, settlement: now, compounding: yieldCompounding
                ) {
                    priceChange = BondMath.priceChangeEstimate(
                        price: dirty,
                        modifiedDuration: mod,
                        convexity: convexity,
                        yieldChange: Decimal(string: "0.01")!
                    )
                }
            }
        }

        let holding = try? BondTax.holdingResult(
            purchaseDirtyPrice: dirty,
            purchaseCommission: dirty * commissionRate,
            flows: flows,
            settlement: now,
            taxRate: taxRate
        )
        var advantage: Decimal?
        if let holding, let depositPercent = parseDecimal(depositRateText) {
            advantage = BondTax.advantageOverDeposit(
                netAnnualYield: holding.netAnnualYield,
                depositAnnualRate: depositPercent / 100
            )
        }

        var reinvestment: BondReinvestmentResult?
        if let quantityDecimal = parseDecimal(reinvestQuantityText),
           quantityDecimal >= 1 {
            reinvestment = try? BondReinvestment.simulate(
                quantity: NSDecimalNumber(decimal: quantityDecimal).intValue,
                dirtyPrice: dirty,
                flows: flows,
                settlement: now
            )
        }

        return Output(
            accrued: accrued,
            dirtyPrice: dirty,
            yieldToMaturity: ytm,
            yieldToOffer: yieldToOffer,
            currentYield: currentYield,
            macaulayYears: macaulay,
            modifiedDuration: modified,
            priceChangePlus1pp: priceChange,
            taxAmount: holding?.tax,
            netAnnualYield: holding?.netAnnualYield,
            advantageOverDeposit: advantage,
            reinvestment: reinvestment
        )
    }
}
