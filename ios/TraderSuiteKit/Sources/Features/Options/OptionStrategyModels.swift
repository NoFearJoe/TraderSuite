import Foundation
import Core
import ExchangeKit
import Persistence

/// Shared three-state outcome of an on-screen calculation.
public enum OptionOutcome<Value: Equatable>: Equatable {
    case empty                 // not enough input yet
    case invalid(String)       // a message to show
    case value(Value)
}

/// One leg of a saved strategy. All numbers are canonical STRINGS — the
/// payload survives the lossy SwiftData `Decimal` round trip and doubles as
/// the editor's input drafts.
struct StrategyLeg: Codable, Equatable, Identifiable {
    enum Kind: String, Codable {
        case call, put
        /// The underlying futures itself at an entry price (covered strategies).
        case underlying
    }

    var id: UUID = UUID()
    var kind: Kind
    /// `true` = bought, `false` = sold/written.
    var isLong: Bool = true
    /// Strike in points; empty for underlying legs.
    var strikeText: String = ""
    /// Premium in points (typed by the user); for underlying legs — the entry price.
    var premiumText: String = ""
    var quantity: Int = 1
    /// The exchange option id when the leg was picked from the chain (reference).
    var symbol: String?

    /// The `Core` leg, or nil while the strike/premium/entry is not filled in.
    var coreLeg: OptionLeg? {
        guard quantity > 0 else { return nil }
        switch kind {
        case .call, .put:
            guard let strike = parseDecimal(strikeText), strike > 0,
                  let premium = parseDecimal(premiumText), premium > 0 else { return nil }
            let type: OptionType = kind == .call ? .call : .put
            return OptionLeg(
                kind: .option(type, strike: strike),
                side: isLong ? .long : .short,
                premium: premium,
                quantity: quantity
            )
        case .underlying:
            guard let entry = parseDecimal(premiumText), entry > 0 else { return nil }
            return OptionLeg(
                kind: .underlying(entryPrice: entry),
                side: isLong ? .long : .short,
                premium: 0,
                quantity: quantity
            )
        }
    }
}

/// The feature-owned JSON stored in `OptionStrategyEntity.legsJSON`.
struct StrategyPayload: Codable, Equatable {
    var legs: [StrategyLeg] = []
    /// The series (expiration) every option leg sits on. One series per
    /// strategy: the expiration payoff needs a common expiry (calendar
    /// spreads are out of scope).
    var expiration: Date?
    /// Money per point (stepPrice/minStep), canonical string; snapshotted from
    /// the first chain-picked leg so money readouts work offline.
    var pointValueText: String?
    /// Drafted inputs, restored between visits.
    var futuresPriceText: String = ""
    var whatIfFuturesText: String? = ""
    var whatIfVolText: String? = ""
    var whatIfDaysText: String? = ""
}

extension OptionStrategyEntity {
    /// Decode the feature-owned payload; an empty/corrupt blob is a blank payload.
    func decodedPayload() -> StrategyPayload {
        (try? JSONDecoder().decode(StrategyPayload.self, from: legsJSON)) ?? StrategyPayload()
    }
}

/// Drives the strategies segment of the options tab: the saved list.
@MainActor
@Observable
public final class OptionStrategyListViewModel {
    private let store: OptionStrategyStore
    public private(set) var strategies: [OptionStrategyEntity] = []
    public var errorMessage: String?
    /// The exchange on screen: a reload after a delete must stay on it.
    private var exchange: ExchangeID = .moex

    public init(store: OptionStrategyStore) {
        self.store = store
        reload()
    }

    public func reload(exchange: ExchangeID? = nil) {
        if let exchange { self.exchange = exchange }
        do {
            strategies = try store.all(forExchange: self.exchange.rawValue)
            errorMessage = nil
        } catch {
            errorMessage = L("error_load_strategies")
        }
    }

    /// Create a strategy on a family. A blank name defaults to the family's
    /// display name.
    @discardableResult
    public func create(
        name: String,
        family: String,
        exchange: ExchangeID? = nil
    ) -> OptionStrategyEntity? {
        let exchange = exchange ?? self.exchange
        let trimmed = name.trimmingCharacters(in: .whitespaces)
        let fallback = InstrumentArtwork.displayName(forFamily: family)
        do {
            let created = try store.create(
                exchangeIDRaw: exchange.rawValue,
                underlyingFamily: family,
                name: trimmed.isEmpty ? fallback : trimmed
            )
            reload(exchange: exchange)
            return created
        } catch {
            errorMessage = L("error_save_strategy")
            return nil
        }
    }

    public func delete(_ strategy: OptionStrategyEntity) {
        do {
            try store.delete(strategy)
            reload()
        } catch {
            errorMessage = L("error_save_strategy")
        }
    }

    /// How many legs a saved strategy holds (for the list row subtitle).
    public func legCount(_ strategy: OptionStrategyEntity) -> Int {
        strategy.decodedPayload().legs.count
    }
}
