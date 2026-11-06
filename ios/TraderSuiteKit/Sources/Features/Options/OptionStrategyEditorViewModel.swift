import Foundation
import Observation
import Core
import ExchangeKit
import Persistence

/// Preset multi-leg shapes seeded around the central strike of the selected
/// series. Premiums are left blank — the app works from manually-entered
/// prices, so the user fills them from the terminal.
public enum StrategyTemplate: String, CaseIterable, Identifiable {
    case bullSpread
    case straddle
    case strangle
    case ironCondor
    case coveredCall

    public var id: String { rawValue }

    public var titleKey: String.LocalizationValue {
        switch self {
        case .bullSpread: "option_template_bull_spread"
        case .straddle:   "option_template_straddle"
        case .strangle:   "option_template_strangle"
        case .ironCondor: "option_template_iron_condor"
        case .coveredCall: "option_template_covered_call"
        }
    }
}

/// Drives the strategy editor: the legs (built from the family's cached
/// chain), the exact expiration payoff (`Core.OptionPayoff`), and a what-if
/// estimate before expiry (`Core.OptionScenario`). Persists every mutation
/// back into the entity's feature-owned payload.
@MainActor
@Observable
public final class OptionStrategyEditorViewModel {
    public let entity: OptionStrategyEntity
    private let store: OptionStrategyStore
    /// The family's options, sliced from the session board cache.
    private let chain: [OptionSummary]
    private let now: () -> Date

    private(set) var legs: [StrategyLeg]
    /// The one series every option leg sits on (payoff math needs a common
    /// expiry; calendar spreads are out of scope). Locked by the first option
    /// leg, released when the last one is removed.
    public private(set) var expiration: Date?
    public private(set) var pointValueText: String?

    public var name: String
    public var futuresPriceText: String
    public var whatIfFuturesText: String
    public var whatIfVolText: String
    public var whatIfDaysText: String
    /// The quote `autoFillFuturesPrice` wrote: not saved, or it would come back stale.
    private var autofilledFuturesPrice: String?

    public init(
        entity: OptionStrategyEntity,
        store: OptionStrategyStore,
        chain: [OptionSummary],
        now: @escaping () -> Date = { .now }
    ) {
        self.entity = entity
        self.store = store
        self.chain = chain
        self.now = now
        let payload = entity.decodedPayload()
        self.legs = payload.legs
        self.expiration = payload.expiration
        self.pointValueText = payload.pointValueText
        self.name = entity.name
        self.futuresPriceText = payload.futuresPriceText
        self.whatIfFuturesText = payload.whatIfFuturesText ?? ""
        self.whatIfVolText = payload.whatIfVolText ?? ""
        self.whatIfDaysText = payload.whatIfDaysText ?? ""
    }

    // MARK: Series & chain access

    /// Expirations available to the leg picker: the locked series, or every
    /// live series while nothing is locked yet.
    public var candidateSeries: [Date] {
        if let expiration { return [expiration] }
        let current = now()
        return Set(chain.compactMap(\.expiration)).filter { $0 >= current }.sorted()
    }

    /// Strike rows of one series, ascending (reuses the chain screen's shape).
    public func strikeRows(series: Date) -> [OptionChainViewModel.StrikeRow] {
        let options = chain.filter { $0.expiration == series }
        return Dictionary(grouping: options, by: \.strike)
            .map { strike, group in
                OptionChainViewModel.StrikeRow(
                    strike: strike,
                    call: group.first { $0.type == .call },
                    put: group.first { $0.type == .put }
                )
            }
            .sorted { $0.strike < $1.strike }
    }

    public var underlyingSymbol: String? {
        let series = expiration ?? candidateSeries.first
        return chain.first { $0.expiration == series }?.underlyingSymbol
    }

    /// Whole days until the locked series expires, in the exchange's zone.
    public var daysToExpiry: Int? {
        guard let expiration else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = ExchangeID(rawValue: entity.exchangeIDRaw)?.timeZone
            ?? TimeZone(identifier: "Europe/Moscow") ?? .current
        return calendar.dateComponents(
            [.day],
            from: calendar.startOfDay(for: now()),
            to: calendar.startOfDay(for: expiration)
        ).day
    }

    public var pointValue: Decimal? {
        pointValueText.flatMap { Decimal(string: $0) }
    }

    // MARK: Leg mutations

    /// Add a leg picked from the chain. Locks the series and snapshots the
    /// point value on the first option leg.
    public func addLeg(from summary: OptionSummary, isLong: Bool) {
        legs.append(StrategyLeg(
            kind: summary.type == .call ? .call : .put,
            isLong: isLong,
            strikeText: canonical(summary.strike),
            quantity: 1,
            symbol: summary.symbol
        ))
        if expiration == nil { expiration = summary.expiration }
        if pointValueText == nil, summary.minStep > 0, summary.stepPrice > 0 {
            pointValueText = canonical(summary.stepPrice / summary.minStep)
        }
        persist()
    }

    /// Add the underlying futures itself (e.g. for a covered call), entered
    /// at the current futures price when one is typed.
    public func addUnderlyingLeg(isLong: Bool) {
        legs.append(StrategyLeg(
            kind: .underlying,
            isLong: isLong,
            premiumText: futuresPriceText.trimmingCharacters(in: .whitespaces),
            quantity: 1
        ))
        persist()
    }

    /// Replace a leg after inline edits (premium, quantity).
    func updateLeg(_ leg: StrategyLeg) {
        guard let index = legs.firstIndex(where: { $0.id == leg.id }) else { return }
        legs[index] = leg
        persist()
    }

    public func removeLegs(at offsets: IndexSet) {
        legs.remove(atOffsets: offsets)
        unlockSeriesIfFree()
        persist()
    }

    private func unlockSeriesIfFree() {
        if !legs.contains(where: { $0.kind != .underlying }) {
            expiration = nil
        }
    }

    // MARK: Templates

    /// Replace the legs with a preset seeded around the central strike of the
    /// series. Requires a typed futures price (to find the center); premiums
    /// stay blank for the user to fill. Returns false when prerequisites are
    /// missing.
    @discardableResult
    public func applyTemplate(_ template: StrategyTemplate) -> Bool {
        guard let futures = parseDecimal(futuresPriceText), futures > 0,
              let series = expiration ?? candidateSeries.first else { return false }
        let rows = strikeRows(series: series)
        guard !rows.isEmpty,
              let atmIndex = rows.indices.min(by: {
                  abs(rows[$0].strike - futures) < abs(rows[$1].strike - futures)
              }) else { return false }

        func option(_ offset: Int, _ type: OptionType, long: Bool) -> StrategyLeg? {
            let row = rows[max(0, min(rows.count - 1, atmIndex + offset))]
            guard let summary = type == .call ? row.call : row.put else { return nil }
            return StrategyLeg(
                kind: type == .call ? .call : .put,
                isLong: long,
                strikeText: canonical(summary.strike),
                quantity: 1,
                symbol: summary.symbol
            )
        }

        let seeded: [StrategyLeg?]
        switch template {
        case .bullSpread:
            seeded = [option(0, .call, long: true), option(1, .call, long: false)]
        case .straddle:
            seeded = [option(0, .call, long: true), option(0, .put, long: true)]
        case .strangle:
            seeded = [option(1, .call, long: true), option(-1, .put, long: true)]
        case .ironCondor:
            seeded = [
                option(-2, .put, long: true), option(-1, .put, long: false),
                option(1, .call, long: false), option(2, .call, long: true),
            ]
        case .coveredCall:
            var base = StrategyLeg(kind: .underlying, isLong: true, quantity: 1)
            base.premiumText = futuresPriceText.trimmingCharacters(in: .whitespaces)
            seeded = [base, option(1, .call, long: false)]
        }

        let resolved = seeded.compactMap { $0 }
        guard resolved.count == seeded.count else { return false }
        legs = resolved
        expiration = series
        if pointValueText == nil,
           let sample = chain.first(where: { $0.expiration == series }),
           sample.minStep > 0, sample.stepPrice > 0 {
            pointValueText = canonical(sample.stepPrice / sample.minStep)
        }
        persist()
        return true
    }

    // MARK: Payoff analytics

    /// Legs that still miss a premium/entry price — the payoff hides until
    /// every leg is priced (a 0-premium chart would mislead).
    public var unpricedLegCount: Int {
        legs.filter { $0.coreLeg == nil }.count
    }

    public var coreLegs: [OptionLeg]? {
        guard !legs.isEmpty else { return nil }
        let resolved = legs.compactMap(\.coreLeg)
        guard resolved.count == legs.count else { return nil }
        return resolved
    }

    public struct Analysis: Equatable {
        public let breakevens: [Decimal]
        public let maxProfit: PayoffBound
        public let maxLoss: PayoffBound
        public let profile: [PayoffPoint]
    }

    /// Exact expiration payoff of the whole strategy, nil until every leg is priced.
    public var analysis: Analysis? {
        guard let coreLegs else { return nil }
        let (from, to) = chartRange(legs: coreLegs)
        guard let profile = try? chartProfile(legs: coreLegs, from: from, to: to) else { return nil }
        return Analysis(
            breakevens: OptionPayoff.breakevens(legs: coreLegs),
            maxProfit: OptionPayoff.maxProfit(legs: coreLegs),
            maxLoss: OptionPayoff.maxLoss(legs: coreLegs),
            profile: profile
        )
    }

    /// The even grid plus the strikes: the payoff turns exactly there, and the grid
    /// alone would cut the corner off.
    private func chartProfile(legs: [OptionLeg], from: Decimal, to: Decimal) throws -> [PayoffPoint] {
        let grid = try OptionPayoff.profile(legs: legs, from: from, to: to, steps: 120)
        let kinks = legs.compactMap { leg -> PayoffPoint? in
            guard case .option(_, let strike) = leg.kind, strike >= from, strike <= to else { return nil }
            return PayoffPoint(underlying: strike, profit: OptionPayoff.profit(legs: legs, at: strike))
        }
        var seen = Set<Decimal>()
        return (grid + kinks)
            .sorted { $0.underlying < $1.underlying }
            .filter { seen.insert($0.underlying).inserted }
    }

    /// Chart window: the strikes (or the entry) padded by ~30% of their span.
    private func chartRange(legs: [OptionLeg]) -> (Decimal, Decimal) {
        var anchors: [Decimal] = []
        for leg in legs {
            switch leg.kind {
            case .option(_, let strike): anchors.append(strike)
            case .underlying(let entry): anchors.append(entry)
            }
        }
        if let futures = parseDecimal(futuresPriceText), futures > 0 {
            anchors.append(futures)
        }
        let low = anchors.min() ?? 1
        let high = anchors.max() ?? 1
        let pad = max((high - low) / 2, high / 10)
        return (max(0, low - pad), high + pad)
    }

    // MARK: What if

    public struct WhatIfOutput: Equatable {
        public let profitPoints: Decimal
        public let profitMoney: Decimal?
        public let remainingDays: Int
    }

    /// P/L of the whole strategy if the futures moves to the target after N
    /// days at the given volatility (one vol for every leg — disclosed in UI).
    public var whatIf: OptionOutcome<WhatIfOutput> {
        guard let coreLegs else { return .empty }
        guard let target = parseDecimal(whatIfFuturesText), target > 0 else { return .empty }

        let hasOptionLegs = coreLegs.contains {
            if case .option = $0.kind { return true } else { return false }
        }
        // Underlying-only strategies are linear — no series, no time axis.
        if hasOptionLegs, daysToExpiry == nil { return .empty }

        let elapsedText = whatIfDaysText.trimmingCharacters(in: .whitespaces)
        let elapsed = elapsedText.isEmpty ? 0 : Int(elapsedText)
        guard let elapsed, elapsed >= 0 else {
            return .invalid(String(localized: "option_error_whatif_days"))
        }
        let remaining = max(0, (daysToExpiry ?? 0) - elapsed)
        var vol: Decimal = 1   // irrelevant when remaining == 0 or no option legs
        if remaining > 0, hasOptionLegs {
            guard let typed = parseDecimal(whatIfVolText), typed > 0 else {
                return .invalid(String(localized: "option_error_whatif_vol"))
            }
            vol = typed / 100
        }

        do {
            let points = try OptionScenario.profit(
                legs: coreLegs,
                futures: target,
                timeToExpiryYears: hasOptionLegs ? Decimal(remaining) / 365 : 0,
                volatility: vol
            )
            return .value(WhatIfOutput(
                profitPoints: points,
                profitMoney: pointValue.map { points * $0 },
                remainingDays: remaining
            ))
        } catch {
            return .invalid(String(localized: "error_calculation_failed"))
        }
    }

    // MARK: Persistence

    public func rename(to newName: String) {
        let trimmed = newName.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty else { return }
        name = trimmed
        persist()
    }

    /// Encode the payload back into the entity and save.
    public func persist() {
        entity.name = name
        entity.updatedAt = now()
        let payload = StrategyPayload(
            legs: legs,
            expiration: expiration,
            pointValueText: pointValueText,
            futuresPriceText: futuresPriceText == autofilledFuturesPrice ? "" : futuresPriceText,
            whatIfFuturesText: whatIfFuturesText,
            whatIfVolText: whatIfVolText,
            whatIfDaysText: whatIfDaysText
        )
        if let data = try? JSONEncoder().encode(payload) {
            entity.legsJSON = data
        }
        try? store.saveChanges()
    }

    /// Fetch the series' underlying quote into an empty futures price field.
    public func autoFillFuturesPrice(using provider: any OptionChainProviding) async {
        guard futuresPriceText.trimmingCharacters(in: .whitespaces).isEmpty,
              let symbol = underlyingSymbol else { return }
        guard let price = try? await provider.fetchUnderlyingPrice(symbol: symbol),
              price > 0 else { return }
        if futuresPriceText.trimmingCharacters(in: .whitespaces).isEmpty {
            let quote = NSDecimalNumber(decimal: price).stringValue
            futuresPriceText = quote
            autofilledFuturesPrice = quote
        }
    }

    private func canonical(_ value: Decimal) -> String {
        NSDecimalNumber(decimal: value).stringValue
    }
}
