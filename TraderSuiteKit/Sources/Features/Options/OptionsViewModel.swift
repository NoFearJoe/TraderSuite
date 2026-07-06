import Foundation
import Observation
import Core
import ExchangeKit

/// One underlying family on the options board (e.g. "Si"): how many options
/// are listed and when the nearest series expires. `Hashable` so it can be a
/// navigation value pushing the family's chain.
public struct OptionFamilySummary: Identifiable, Hashable, Sendable {
    /// The underlying family code (MOEX ASSETCODE).
    public let family: String
    public let optionCount: Int
    /// Distinct expiration dates (series) listed for the family.
    public let expirationCount: Int
    /// The soonest expiration that is not in the past, if any.
    public let nearestExpiration: Date?

    public var id: String { family }
}

/// Drives the options board (root of the Options tab): loads the exchange's
/// full option board once per session and groups it by underlying family.
///
/// GOTCHA: the MOEX endpoint cannot filter by underlying (see
/// `MoexAdapter.fetchOptionBoard`), so the board (~36k rows) is fetched whole,
/// kept in memory and sliced locally — both for the family list and for
/// per-family chains.
@MainActor
@Observable
public final class OptionsViewModel {
    private let registry: ExchangeRegistry
    /// Injectable clock so "nearest expiration" is testable.
    private let now: () -> Date

    public private(set) var board: [OptionSummary] = []
    /// Families sorted by listed option count (the most traded underlyings
    /// have the most strikes), then by code for a stable order.
    public private(set) var families: [OptionFamilySummary] = []
    public private(set) var isLoading = false
    public private(set) var errorMessage: String?
    private var loadedExchange: ExchangeID?

    public init(registry: ExchangeRegistry, now: @escaping () -> Date = { .now }) {
        self.registry = registry
        self.now = now
    }

    /// Fetch the board if it is not cached yet (or `force` a refresh).
    public func load(exchange: ExchangeID, force: Bool = false) async {
        if loadedExchange == exchange, !board.isEmpty, !force { return }
        guard let provider = await registry.optionChainProvider(for: exchange) else {
            errorMessage = L("options_error_unsupported")
            return
        }
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }
        do {
            let fetched = try await provider.fetchOptionBoard()
            board = fetched
            families = Self.group(fetched, now: now())
            loadedExchange = exchange
        } catch {
            errorMessage = L("options_error_load")
        }
    }

    /// Families matching a search query — by family code or by the
    /// human-readable name the app shows for it (`InstrumentArtwork`).
    public func families(matching query: String) -> [OptionFamilySummary] {
        let trimmed = query.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty else { return families }
        return families.filter { summary in
            summary.family.localizedCaseInsensitiveContains(trimmed)
                || InstrumentArtwork.displayName(forFamily: summary.family)
                    .localizedCaseInsensitiveContains(trimmed)
        }
    }

    /// Every option of one family, sliced from the cached board.
    public func chain(family: String) -> [OptionSummary] {
        board.filter { $0.underlyingFamily == family }
    }

    private static func group(_ board: [OptionSummary], now: Date) -> [OptionFamilySummary] {
        let byFamily = Dictionary(grouping: board, by: \.underlyingFamily)
        return byFamily
            .map { family, options in
                let expirations = Set(options.compactMap(\.expiration))
                return OptionFamilySummary(
                    family: family,
                    optionCount: options.count,
                    expirationCount: expirations.count,
                    nearestExpiration: expirations.filter { $0 >= now }.min()
                )
            }
            .sorted {
                ($0.optionCount, $1.family) > ($1.optionCount, $0.family)
            }
    }
}
