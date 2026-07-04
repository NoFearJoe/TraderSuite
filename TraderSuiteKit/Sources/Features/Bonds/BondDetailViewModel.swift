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

    public let detail: BondDetail
    private let store: BondStore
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
    public var taxRateText = "13"
    /// Bank-deposit annual rate in percent, for the comparison block.
    public var depositRateText = ""

    // MARK: Schedule

    public private(set) var flows: [BondCashFlow] = []
    public private(set) var isLoadingFlows = false
    public var errorMessage: String?

    /// Whether the bond is in the user's tracked list (drives the star button).
    public private(set) var isTracked = false

    public init(detail: BondDetail, store: BondStore, registry: ExchangeRegistry) {
        self.detail = detail
        self.store = store
        self.registry = registry
        refreshTrackedState()
    }

    // MARK: Tracked list

    public func refreshTrackedState() {
        isTracked = (try? store.bond(
            symbol: detail.symbol, exchangeIDRaw: detail.exchange.rawValue
        )) != nil
    }

    /// Tracked bonds on this exchange — the free-tier cap counts these.
    public var trackedCount: Int {
        (try? store.bonds(forExchange: detail.exchange.rawValue).count) ?? 0
    }

    /// Star button: add the bond to the tracked list or remove it.
    /// Returns the new tracked state.
    @discardableResult
    public func toggleTracked(now: Date = Date()) -> Bool {
        do {
            if let entity = try store.bond(
                symbol: detail.symbol, exchangeIDRaw: detail.exchange.rawValue
            ) {
                try store.delete(entity)
            } else {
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
                    now: now
                )
                // Keep the already-loaded schedule so the card works offline
                // on the next visit without refetching.
                if !flows.isEmpty {
                    try? store.saveCashFlows(entity, flows: flows, updatedAt: now)
                }
            }
            refreshTrackedState()
        } catch {
            errorMessage = String(localized: "error_add_bond")
        }
        return isTracked
    }

    /// Cache-first schedule load: a fresh cached schedule wins; otherwise the
    /// exchange is queried and the result cached; a stale cache is the fallback
    /// when the network fails (so the card works offline).
    public func loadFlows(now: Date = Date()) async {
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
            let fetched = try await provider.fetchBondCashFlows(symbol: detail.symbol)
            flows = fetched
            if let entity {
                try? store.saveCashFlows(entity, flows: fetched, updatedAt: now)
            }
            if fetched.isEmpty {
                errorMessage = String(localized: "error_load_schedule")
            }
        } catch {
            if let entity { flows = entity.cashFlows() }   // stale cache fallback
            if flows.isEmpty {
                errorMessage = String(localized: "error_load_schedule")
            }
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

    /// Accrued coupon (НКД): the exchange-published value when available,
    /// otherwise derived from the coupon size and the days already elapsed
    /// in the current period.
    public func accruedInterest(now: Date = Date()) -> Decimal {
        if let published = detail.accruedInterest { return published }
        guard let couponValue = detail.couponValue,
              let period = detail.couponPeriodDays, period > 0,
              let nextCoupon = detail.nextCouponDate, nextCoupon > now else {
            return 0
        }
        let daysToNext = Int(nextCoupon.timeIntervalSince(now) / 86_400)
        let daysSinceStart = min(max(period - daysToNext, 0), period)
        return (try? BondMath.accruedInterest(
            couponValue: couponValue,
            couponPeriodDays: period,
            daysSinceCouponStart: daysSinceStart
        )) ?? 0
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

        let ytm = try? BondMath.yieldToMaturity(dirtyPrice: dirty, flows: flows, settlement: now)

        var yieldToOffer: Decimal?
        if let offerDate = detail.offerDate, offerDate > now {
            let offerPrice = detail.buybackPrice ?? detail.faceValue
            let offerFlows = BondMath.flowsToOffer(flows, offerDate: offerDate, offerPrice: offerPrice)
            yieldToOffer = try? BondMath.yieldToMaturity(
                dirtyPrice: dirty, flows: offerFlows, settlement: now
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
            macaulay = try? BondMath.macaulayDuration(yield: ytm, flows: flows, settlement: now)
            if let macaulay {
                let mod = BondMath.modifiedDuration(macaulayDuration: macaulay, yield: ytm)
                modified = mod
                if let convexity = try? BondMath.convexity(yield: ytm, flows: flows, settlement: now) {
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
            advantageOverDeposit: advantage
        )
    }
}
