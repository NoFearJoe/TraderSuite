import Foundation
import SwiftData
import Core

// NOTE on CloudKit (Phase 3): to sync via CloudKit every stored property must
// have a default value, there can be no `.unique` attribute, and relationships
// must be optional. The models below already follow these rules so enabling
// sync later is just a configuration + entitlement change.

/// The instrument class a deposit serves. Deposits are scoped per class
/// (2026-07-08): futures and options each get their own money.
public enum DepositAssetClass: String, Sendable, CaseIterable {
    case futures
    case options
}

/// A trading deposit, tied to one exchange and one instrument class.
/// The user may have several.
@Model
public final class DepositEntity {
    public var id: UUID = UUID()
    public var name: String = ""
    public var exchangeIDRaw: String = ""      // ExchangeID.rawValue
    /// `DepositAssetClass.rawValue`; the default migrates pre-split deposits
    /// (they were all futures money).
    public var assetClassRaw: String = "futures"
    public var balance: Decimal = 0
    public var currencyCode: String = ""
    /// LEGACY (removed from the product 2026-07-08): risk lives on the
    /// calculators now. Kept so CloudKit records from older builds still sync.
    public var riskPercent: Decimal = 0.02
    public var createdAt: Date = Date()
    /// Optional default risk per trade, in WHOLE percent (1.5 = 1.5 %); nil = none (iOS 2026-12-20,
    /// as on the web). Picking the deposit, or opening a calculator with no draft, applies it. Not
    /// the legacy `riskPercent` above: that one defaults to 2 % on every old row.
    public var defaultRiskPercent: Decimal?

    public init(
        id: UUID = UUID(),
        name: String = "",
        exchangeIDRaw: String = "",
        assetClassRaw: String = "futures",
        balance: Decimal = 0,
        currencyCode: String = "",
        createdAt: Date = Date()
    ) {
        self.id = id
        self.name = name
        self.exchangeIDRaw = exchangeIDRaw
        self.assetClassRaw = assetClassRaw
        self.balance = balance
        self.currencyCode = currencyCode
        self.createdAt = createdAt
    }
}

/// A watchlist tracks an instrument *family* (e.g. "Si") and the currently active
/// front contract, so it can be rolled forward automatically after expiration.
@Model
public final class WatchlistEntity {
    public var id: UUID = UUID()
    public var exchangeIDRaw: String = ""
    public var family: String = ""
    public var activeSymbol: String = ""
    public var displayName: String = ""
    /// Expiration of the active contract; drives "expiring soon" + auto-rollover.
    /// Optional (CloudKit-safe) and unknown until the front contract is resolved.
    public var activeExpiration: Date?
    /// Instrument artwork supplied by the exchange, if any (stored as a string for
    /// CloudKit-safety). `nil` when the exchange has no icon — the UI shows none.
    public var iconURLString: String?
    public var createdAt: Date = Date()
    /// Whether the user wants a local notification for this instrument's expiration.
    public var notificationEnabled: Bool = false
    /// Days before expiration to fire the reminder (0 = day of, max 7).
    public var notificationLeadDays: Int = 1
    /// User-defined position in the watchlist (drag-to-reorder). Lower sorts first;
    /// ties fall back to `createdAt` (newest first). Defaults to 0 so pre-existing
    /// rows keep their original newest-first order until the user reorders.
    public var sortOrder: Int = 0

    public init(
        id: UUID = UUID(),
        exchangeIDRaw: String = "",
        family: String = "",
        activeSymbol: String = "",
        displayName: String = "",
        activeExpiration: Date? = nil,
        iconURLString: String? = nil,
        createdAt: Date = Date(),
        notificationEnabled: Bool = false,
        notificationLeadDays: Int = 1,
        sortOrder: Int = 0
    ) {
        self.id = id
        self.exchangeIDRaw = exchangeIDRaw
        self.family = family
        self.activeSymbol = activeSymbol
        self.displayName = displayName
        self.activeExpiration = activeExpiration
        self.iconURLString = iconURLString
        self.createdAt = createdAt
        self.notificationEnabled = notificationEnabled
        self.notificationLeadDays = notificationLeadDays
        self.sortOrder = sortOrder
    }
}

/// A saved draft of a calculator's input fields for one instrument, so the screen
/// can pre-fill the user's previous parameters when they return. One row per
/// (exchange, symbol, calculator kind). The `payload` is an opaque `Codable` blob
/// owned by the `Features` layer — `Persistence` stays agnostic of its shape.
@Model
public final class CalcDraftEntity {
    public var exchangeIDRaw: String = ""
    public var symbol: String = ""
    /// Discriminates the calculator the draft belongs to (e.g. "lot", "averaging").
    public var kindRaw: String = ""
    /// Feature-owned, JSON-encoded snapshot of the input fields.
    public var payload: Data = Data()
    public var updatedAt: Date = Date()

    public init(
        exchangeIDRaw: String = "",
        symbol: String = "",
        kindRaw: String = "",
        payload: Data = Data(),
        updatedAt: Date = Date()
    ) {
        self.exchangeIDRaw = exchangeIDRaw
        self.symbol = symbol
        self.kindRaw = kindRaw
        self.payload = payload
        self.updatedAt = updatedAt
    }
}

/// Lifecycle of a journaled trade (web 2026-11-21, iOS 2026-12-20): saved from a calculator as
/// PLANNED, moved to OPEN ("В работе") and ended CLOSED ("Завершена"). A planned trade may jump
/// straight to closed; an open one only closes; a closed one is final. "open" and "closed" keep the
/// raw values of the builds before planning, so their rows decode unchanged.
public enum TradeStatus: String, Sendable, CaseIterable {
    case planned
    case open
    case closed

    /// The statuses a trade in this status may move to.
    public var next: [TradeStatus] {
        switch self {
        case .planned: return [.open, .closed]
        case .open: return [.closed]
        case .closed: return []
        }
    }

    /// Not closed yet: counts on the planning screen and blocks a duplicate save.
    public var isActive: Bool { self != .closed }
}

/// A take-profit level on a trade: a price and the lots closed there; nil lots share the rest
/// evenly between the levels without a number (`Core.TakeProfits.allocate`).
public typealias TakeProfitLevel = TakeProfitTarget

/// A part of a trade closed at once (web 2026-11-22, iOS 2026-12-20): a trade may be completed in
/// several steps. `price` and `profit` are nil when the exit price was left blank (no result booked).
public struct TradeExit: Sendable, Hashable {
    public let lots: Int
    public let price: Decimal?
    /// Signed money result for these lots, commission included.
    public let profit: Decimal?
    public let closedAt: Date

    public init(lots: Int, price: Decimal?, profit: Decimal?, closedAt: Date) {
        self.lots = lots
        self.price = price
        self.profit = profit
        self.closedAt = closedAt
    }
}

/// JSON payloads stored on `TradeEntity`. Decimals travel as canonical strings: SwiftData's Decimal
/// round trip is lossy (see the gotcha in ios/CLAUDE.md), strings are exact.
enum TradePayload {
    private struct Level: Codable { let price: String; let lots: Int? }
    private struct Exit: Codable { let lots: Int; let price: String?; let profit: String?; let closedAt: Date }

    private static func string(_ value: Decimal) -> String { NSDecimalNumber(decimal: value).stringValue }
    private static func decimal(_ text: String?) -> Decimal? { text.flatMap { Decimal(string: $0, locale: Locale(identifier: "en_US_POSIX")) } }

    static func encode(levels: [TakeProfitLevel]) -> String {
        guard !levels.isEmpty else { return "" }
        let rows = levels.map { Level(price: string($0.price), lots: $0.lots) }
        return (try? String(data: JSONEncoder().encode(rows), encoding: .utf8)) ?? ""
    }

    static func decodeLevels(_ json: String) -> [TakeProfitLevel] {
        guard !json.isEmpty, let data = json.data(using: .utf8),
              let rows = try? JSONDecoder().decode([Level].self, from: data) else { return [] }
        return rows.compactMap { row in decimal(row.price).map { TakeProfitLevel(price: $0, lots: row.lots) } }
    }

    static func encode(exits: [TradeExit]) -> String {
        guard !exits.isEmpty else { return "" }
        let rows = exits.map { Exit(lots: $0.lots, price: $0.price.map(string), profit: $0.profit.map(string), closedAt: $0.closedAt) }
        return (try? String(data: JSONEncoder().encode(rows), encoding: .utf8)) ?? ""
    }

    static func decodeExits(_ json: String) -> [TradeExit] {
        guard !json.isEmpty, let data = json.data(using: .utf8),
              let rows = try? JSONDecoder().decode([Exit].self, from: data) else { return [] }
        return rows.map { TradeExit(lots: $0.lots, price: decimal($0.price), profit: decimal($0.profit), closedAt: $0.closedAt) }
    }
}

/// One journal entry: the trade plan captured from the lot calculator (entry,
/// stop, risk, lots) plus the outcome once the trade is closed. The contract's
/// math parameters (`minStep`, `stepPrice`, commission) are snapshotted at save
/// time so closing works offline and is unaffected by later spec changes or
/// contract rollover. The deposit is referenced by id, not a relationship
/// (CloudKit-safe; the journal entry outlives a deleted deposit).
@Model
public final class TradeEntity {
    public var id: UUID = UUID()
    public var exchangeIDRaw: String = ""      // ExchangeID.rawValue
    public var family: String = ""
    public var symbol: String = ""
    public var depositID: UUID?
    public var currencyCode: String = ""
    public var directionRaw: String = "long"   // Core.TradeDirection
    public var entryPrice: Decimal = 0
    public var stopPrice: Decimal = 0
    public var lots: Int = 0
    /// Risk fraction used for sizing (0.02 = 2%).
    public var riskPercent: Decimal = 0
    /// Money at risk at the stop for the whole position, commission included.
    public var plannedRisk: Decimal = 0
    // Contract snapshot at save time.
    public var minStep: Decimal = 0
    public var stepPrice: Decimal = 0
    public var commissionRoundTripPerLot: Decimal = 0
    public var statusRaw: String = TradeStatus.open.rawValue
    public var openedAt: Date = Date()
    public var closedAt: Date?
    public var exitPrice: Decimal?
    /// Signed money result, commission included. Set when the trade is closed.
    public var profit: Decimal?
    public var notes: String = ""
    /// Canonical identity of the plan (symbol|direction|entry|stop), set on
    /// insert — see `planKey(...)`. Used for duplicate detection: the store's
    /// Decimal round trip is lossy (values come back double-precision), so
    /// comparing the price columns directly misses computed prices like a
    /// weighted average entry. Strings round-trip exactly.
    public var planKey: String = ""
    /// Take-profit levels, JSON (`TradePayload`); "" = none. Read through `takeProfits`.
    public var takeProfitsJSON: String = ""
    /// Partial exits, JSON (`TradePayload`); "" = none. Read through `exits`.
    public var exitsJSON: String = ""
    /// Initial margin (ГО) per lot at save time, so the planning sums need no network; 0 for trades
    /// saved before planning.
    public var initialMargin: Decimal = 0
    /// Shown on the planning screen dimmed, and left out of every sum.
    public var isHidden: Bool = false
    /// The stop was moved to the entry price. Counts only while OPEN (`atBreakeven`); `stopPrice`
    /// keeps the planned stop, so R is still measured by the planned risk.
    public var stopAtBreakeven: Bool = false

    /// The `planKey` value for a trade plan. Prices are canonicalized through
    /// `NSDecimalNumber.stringValue`, which is exact for `Decimal`.
    public static func planKey(
        symbol: String,
        directionRaw: String,
        entryPrice: Decimal,
        stopPrice: Decimal
    ) -> String {
        let entry = NSDecimalNumber(decimal: entryPrice).stringValue
        let stop = NSDecimalNumber(decimal: stopPrice).stringValue
        return "\(symbol)|\(directionRaw)|\(entry)|\(stop)"
    }

    public var status: TradeStatus {
        get { TradeStatus(rawValue: statusRaw) ?? .open }
        set { statusRaw = newValue.rawValue }
    }

    public var isOpen: Bool { status == .open }

    /// Not closed yet (planned or open).
    public var isActive: Bool { status.isActive }

    public var takeProfits: [TakeProfitLevel] {
        get { TradePayload.decodeLevels(takeProfitsJSON) }
        set { takeProfitsJSON = TradePayload.encode(levels: newValue) }
    }

    public var exits: [TradeExit] {
        get { TradePayload.decodeExits(exitsJSON) }
        set { exitsJSON = TradePayload.encode(exits: newValue) }
    }

    /// Lots closed by partial exits so far.
    public var closedLots: Int { exits.reduce(0) { $0 + $1.lots } }

    /// Lots still held: the position less its exits; 0 once closed.
    public var remainingLots: Int { status == .closed ? 0 : max(0, lots - closedLots) }

    /// The stop is at breakeven and the trade is in progress.
    public var atBreakeven: Bool { stopAtBreakeven && isOpen }

    public init(
        id: UUID = UUID(),
        exchangeIDRaw: String = "",
        family: String = "",
        symbol: String = "",
        depositID: UUID? = nil,
        currencyCode: String = "",
        directionRaw: String = "long",
        entryPrice: Decimal = 0,
        stopPrice: Decimal = 0,
        lots: Int = 0,
        riskPercent: Decimal = 0,
        plannedRisk: Decimal = 0,
        minStep: Decimal = 0,
        stepPrice: Decimal = 0,
        commissionRoundTripPerLot: Decimal = 0,
        statusRaw: String = TradeStatus.open.rawValue,
        openedAt: Date = Date(),
        closedAt: Date? = nil,
        exitPrice: Decimal? = nil,
        profit: Decimal? = nil,
        notes: String = ""
    ) {
        self.id = id
        self.exchangeIDRaw = exchangeIDRaw
        self.family = family
        self.symbol = symbol
        self.depositID = depositID
        self.currencyCode = currencyCode
        self.directionRaw = directionRaw
        self.entryPrice = entryPrice
        self.stopPrice = stopPrice
        self.lots = lots
        self.riskPercent = riskPercent
        self.plannedRisk = plannedRisk
        self.minStep = minStep
        self.stepPrice = stepPrice
        self.commissionRoundTripPerLot = commissionRoundTripPerLot
        self.statusRaw = statusRaw
        self.openedAt = openedAt
        self.closedAt = closedAt
        self.exitPrice = exitPrice
        self.profit = profit
        self.notes = notes
    }
}

/// A bond the user tracks. Reference parameters are snapshotted from the
/// exchange at add time (they are short exchange-published decimals, safe to
/// store as `Decimal`); the payment schedule is cached as JSON with amounts in
/// canonical strings — the SwiftData `Decimal` round trip is lossy (see the
/// GOTCHA in CLAUDE.md), strings round-trip exactly.
@Model
public final class BondEntity {
    public var id: UUID = UUID()
    public var exchangeIDRaw: String = ""      // ExchangeID.rawValue
    public var symbol: String = ""             // exchange id, e.g. MOEX SECID
    public var isin: String = ""
    public var displayName: String = ""
    public var currencyCode: String = ""
    public var faceValue: Decimal = 0
    /// Money per coupon payment; nil when the exchange doesn't publish it.
    public var couponValue: Decimal?
    /// Annual coupon rate in percent (e.g. 8.15).
    public var couponPercent: Decimal?
    /// Coupon period in days; 0 = unknown.
    public var couponPeriodDays: Int = 0
    public var nextCouponDate: Date?
    public var maturityDate: Date?
    public var offerDate: Date?
    public var buybackPrice: Decimal?
    /// Accrued coupon (НКД) per bond as published at add/refresh time.
    public var accruedInterest: Decimal?
    /// Exchange listing level (MOEX: 1 = top reliability tier); 0 = unknown.
    public var listingLevel: Int = 0
    /// Issuer category as a raw string (`ExchangeKit.BondCategory.rawValue`);
    /// "" = unknown. Raw so `Persistence` stays independent of `ExchangeKit`.
    public var categoryRaw: String = ""
    /// The issuer, for the portfolio analytics' concentration (MOEX `emitent_id` / `emitent_title`,
    /// fetched lazily by the analytics; iOS 2026-12-20). Empty = not known yet.
    public var issuerID: String = ""
    public var issuerName: String = ""
    /// How the coupon is set (`BondCouponType.rawValue`: fixed | floating | indexed); empty = unknown.
    public var couponTypeRaw: String = ""
    /// One entity, two independent roles (see `BondStore`):
    /// - `isFavorite` — the bond is on the watch list of the bonds tab;
    /// - `quantityHeld > 0` — the bond is a portfolio position.
    /// A row with neither role is an orphan and gets purged. Defaults to
    /// `true` so rows created before the split keep behaving as favorites.
    public var isFavorite: Bool = true
    /// LEGACY (pre-multi-portfolio): positions now live in
    /// `BondPositionEntity`; these fields survive only for the one-time
    /// migration (`PortfolioStore.migrateLegacyHoldingsIfNeeded`) and stay 0
    /// afterwards. Do not read them in new code.
    public var quantityHeld: Int = 0
    public var purchasePricePerBond: Decimal = 0
    /// JSON-encoded payment schedule (see `cashFlows()`/`setCashFlows(_:)`).
    public var cashFlowsJSON: Data = Data()
    /// When the cached schedule was last fetched; nil = never.
    public var flowsUpdatedAt: Date?
    /// True when the schedule has future coupons the exchange hasn't set yet
    /// (floaters) — yield math over it is an estimate.
    public var hasUndeterminedCoupons: Bool = false
    /// When the snapshot fields above (НКД, next coupon, offer) were fetched —
    /// НКД grows daily, so stale snapshots must be recomputed, not trusted.
    public var snapshotUpdatedAt: Date = Date()
    public var createdAt: Date = Date()
    /// User-defined position (drag-to-reorder), matching `WatchlistEntity`.
    public var sortOrder: Int = 0

    public init(
        id: UUID = UUID(),
        exchangeIDRaw: String = "",
        symbol: String = "",
        isin: String = "",
        displayName: String = "",
        currencyCode: String = "",
        faceValue: Decimal = 0,
        couponValue: Decimal? = nil,
        couponPercent: Decimal? = nil,
        couponPeriodDays: Int = 0,
        nextCouponDate: Date? = nil,
        maturityDate: Date? = nil,
        offerDate: Date? = nil,
        buybackPrice: Decimal? = nil,
        accruedInterest: Decimal? = nil,
        listingLevel: Int = 0,
        categoryRaw: String = "",
        isFavorite: Bool = true,
        quantityHeld: Int = 0,
        cashFlowsJSON: Data = Data(),
        flowsUpdatedAt: Date? = nil,
        hasUndeterminedCoupons: Bool = false,
        snapshotUpdatedAt: Date = Date(),
        createdAt: Date = Date(),
        sortOrder: Int = 0
    ) {
        self.id = id
        self.exchangeIDRaw = exchangeIDRaw
        self.symbol = symbol
        self.isin = isin
        self.displayName = displayName
        self.currencyCode = currencyCode
        self.faceValue = faceValue
        self.couponValue = couponValue
        self.couponPercent = couponPercent
        self.couponPeriodDays = couponPeriodDays
        self.nextCouponDate = nextCouponDate
        self.maturityDate = maturityDate
        self.offerDate = offerDate
        self.buybackPrice = buybackPrice
        self.accruedInterest = accruedInterest
        self.listingLevel = listingLevel
        self.categoryRaw = categoryRaw
        self.isFavorite = isFavorite
        self.quantityHeld = quantityHeld
        self.cashFlowsJSON = cashFlowsJSON
        self.flowsUpdatedAt = flowsUpdatedAt
        self.hasUndeterminedCoupons = hasUndeterminedCoupons
        self.snapshotUpdatedAt = snapshotUpdatedAt
        self.createdAt = createdAt
        self.sortOrder = sortOrder
    }
}

/// A named bond portfolio. Positions reference it by `id`
/// (`BondPositionEntity.portfolioID`) — a by-ID link, not a relationship,
/// keeping the models CloudKit-safe.
@Model
public final class BondPortfolioEntity {
    public var id: UUID = UUID()
    public var exchangeIDRaw: String = ""
    public var name: String = ""
    /// True for a portfolio created "по стратегии" (2026-07-25): its positions
    /// change ONLY through the strategy's apply — manual add/remove/edit is
    /// off. The default keeps pre-split rows manual; portfolios that already
    /// carried a strategy draft are flipped once by
    /// `PortfolioStore.migrateStrategyManagedIfNeeded`.
    public var isStrategyManaged: Bool = false
    public var createdAt: Date = Date()

    public init(
        id: UUID = UUID(),
        exchangeIDRaw: String = "",
        name: String = "",
        isStrategyManaged: Bool = false,
        createdAt: Date = Date()
    ) {
        self.id = id
        self.exchangeIDRaw = exchangeIDRaw
        self.name = name
        self.isStrategyManaged = isStrategyManaged
        self.createdAt = createdAt
    }
}

/// One position inside a portfolio: a bond (by symbol — the schedule/snapshot
/// cache lives on `BondEntity`) with a quantity and an optional purchase
/// price. De-duplicated per (portfolioID, symbol) by `PortfolioStore`.
@Model
public final class BondPositionEntity {
    public var id: UUID = UUID()
    public var portfolioID: UUID = UUID()
    public var exchangeIDRaw: String = ""
    public var symbol: String = ""
    /// Snapshot for display; the full reference data is on `BondEntity`.
    public var displayName: String = ""
    public var quantity: Int = 0
    /// What the user paid per bond; 0 = not entered.
    public var purchasePricePerBond: Decimal = 0
    public var createdAt: Date = Date()
    /// When the position was bought, as the user set it (the tax's ЛДВ holding period runs from it);
    /// nil = the day it was added (`createdAt`). iOS 2026-12-20, from the web.
    public var purchaseDate: Date?

    public init(
        id: UUID = UUID(),
        portfolioID: UUID = UUID(),
        exchangeIDRaw: String = "",
        symbol: String = "",
        displayName: String = "",
        quantity: Int = 0,
        purchasePricePerBond: Decimal = 0,
        createdAt: Date = Date()
    ) {
        self.id = id
        self.portfolioID = portfolioID
        self.exchangeIDRaw = exchangeIDRaw
        self.symbol = symbol
        self.displayName = displayName
        self.quantity = quantity
        self.purchasePricePerBond = purchasePricePerBond
        self.createdAt = createdAt
    }
}

/// A saved bond ladder: a budget spread over rungs spaced `stepMonths` apart
/// starting from `startDate`. Which bonds sit on which rung is a
/// feature-owned JSON payload (`rungsJSON`), like `CalcDraftEntity.payload` —
/// `Persistence` never decodes it.
@Model
public final class BondLadderEntity {
    public var id: UUID = UUID()
    public var exchangeIDRaw: String = ""
    /// The portfolio this ladder belongs to (one ladder per portfolio);
    /// nil = a legacy standalone ladder, not shown anywhere anymore.
    public var portfolioID: UUID?
    /// Display name, e.g. "Лестница: 5 лет, шаг 6 мес".
    public var name: String = ""
    public var budget: Decimal = 0
    /// Anchor of the rung grid; rung i matures near startDate + stepMonths·(i+1).
    public var startDate: Date = Date()
    public var stepMonths: Int = 6
    public var rungCount: Int = 10
    /// Feature-owned JSON: bonds per rung (see `Features.LadderRungs`).
    public var rungsJSON: Data = Data()
    public var createdAt: Date = Date()

    public init(
        id: UUID = UUID(),
        exchangeIDRaw: String = "",
        portfolioID: UUID? = nil,
        name: String = "",
        budget: Decimal = 0,
        startDate: Date = Date(),
        stepMonths: Int = 6,
        rungCount: Int = 10,
        rungsJSON: Data = Data(),
        createdAt: Date = Date()
    ) {
        self.id = id
        self.exchangeIDRaw = exchangeIDRaw
        self.portfolioID = portfolioID
        self.name = name
        self.budget = budget
        self.startDate = startDate
        self.stepMonths = stepMonths
        self.rungCount = rungCount
        self.rungsJSON = rungsJSON
        self.createdAt = createdAt
    }
}

/// A saved bond-portfolio strategy other than the ladder (bullet, barbell,
/// monthly coupon income — discriminated by `kindRaw`), one per kind per
/// portfolio. Bucket contents and kind-specific parameters live in a
/// feature-owned JSON payload (`Features.BondStrategyPayload`), like
/// `BondLadderEntity.rungsJSON` — `Persistence` never decodes it.
@Model
public final class BondStrategyEntity {
    public var id: UUID = UUID()
    public var exchangeIDRaw: String = ""
    /// The portfolio this strategy belongs to (one per kind per portfolio).
    public var portfolioID: UUID?
    /// `Features.BondStrategyKind.rawValue` discriminator.
    public var kindRaw: String = ""
    public var name: String = ""
    public var budget: Decimal = 0
    /// Feature-owned JSON: buckets + kind parameters.
    public var payloadJSON: Data = Data()
    public var createdAt: Date = Date()
    public var updatedAt: Date = Date()

    public init(
        id: UUID = UUID(),
        exchangeIDRaw: String = "",
        portfolioID: UUID? = nil,
        kindRaw: String = "",
        name: String = "",
        budget: Decimal = 0,
        payloadJSON: Data = Data(),
        createdAt: Date = Date(),
        updatedAt: Date = Date()
    ) {
        self.id = id
        self.exchangeIDRaw = exchangeIDRaw
        self.portfolioID = portfolioID
        self.kindRaw = kindRaw
        self.name = name
        self.budget = budget
        self.payloadJSON = payloadJSON
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }
}

/// A saved multi-leg option strategy on one underlying family. The legs (and
/// the editor's inputs) are a feature-owned JSON payload (`legsJSON`), like
/// `BondLadderEntity.rungsJSON` — `Persistence` never decodes it.
@Model
public final class OptionStrategyEntity {
    public var id: UUID = UUID()
    public var exchangeIDRaw: String = ""
    /// The underlying family the strategy is built on (MOEX ASSETCODE, e.g. "Si").
    public var underlyingFamily: String = ""
    public var name: String = ""
    /// Feature-owned JSON: legs, series, drafted inputs (see `Features.StrategyPayload`).
    public var legsJSON: Data = Data()
    public var createdAt: Date = Date()
    public var updatedAt: Date = Date()

    public init(
        id: UUID = UUID(),
        exchangeIDRaw: String = "",
        underlyingFamily: String = "",
        name: String = "",
        legsJSON: Data = Data(),
        createdAt: Date = Date(),
        updatedAt: Date = Date()
    ) {
        self.id = id
        self.exchangeIDRaw = exchangeIDRaw
        self.underlyingFamily = underlyingFamily
        self.name = name
        self.legsJSON = legsJSON
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }
}

/// Cached contract specification fetched from an exchange adapter.
@Model
public final class CachedSpecEntity {
    public var symbol: String = ""
    public var exchangeIDRaw: String = ""
    public var minStep: Decimal = 0
    public var stepPrice: Decimal = 0
    public var initialMargin: Decimal = 0
    public var exchangeFeePerSide: Decimal = 0
    public var isPerpetual: Bool = false
    public var expiration: Date?               // nil for perpetual
    public var updatedAt: Date = Date()

    public init(
        symbol: String = "",
        exchangeIDRaw: String = "",
        minStep: Decimal = 0,
        stepPrice: Decimal = 0,
        initialMargin: Decimal = 0,
        exchangeFeePerSide: Decimal = 0,
        isPerpetual: Bool = false,
        expiration: Date? = nil,
        updatedAt: Date = Date()
    ) {
        self.symbol = symbol
        self.exchangeIDRaw = exchangeIDRaw
        self.minStep = minStep
        self.stepPrice = stepPrice
        self.initialMargin = initialMargin
        self.exchangeFeePerSide = exchangeFeePerSide
        self.isPerpetual = isPerpetual
        self.expiration = expiration
        self.updatedAt = updatedAt
    }
}
