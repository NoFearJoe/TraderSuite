import Foundation
import Observation
import Core
import ExchangeKit

/// Drives the options board (root of the Options tab): the exchange's
/// underlyings plus per-underlying chains, loaded on demand and cached for
/// the session.
///
/// The shape serves both providers: MOEX can only fetch its whole board at
/// once (the ADAPTER caches it, so underlyings and chain slices stay cheap),
/// while Cboe lists a curated set of underlyings and serves one heavy chain
/// per fetch — hence chains load lazily, keyed by family.
/// Which market the options tab opens on for a first-time visitor, by device
/// region: Russia keeps MOEX, everyone else starts on the US board — the only
/// other market with options in the app. Regions with no home options market
/// (neither RU nor US) additionally get a one-time "not supported yet" notice.
public enum OptionsRegionPolicy {
    public static func defaultExchange(region: String) -> ExchangeID {
        region == "RU" ? .moex : .cme
    }

    public static func showsUnsupportedRegionNotice(region: String) -> Bool {
        region != "RU" && region != "US"
    }
}

@MainActor
@Observable
public final class OptionsViewModel {
    private let registry: ExchangeRegistry

    public private(set) var underlyings: [OptionUnderlying] = []
    private var chains: [String: [OptionSummary]] = [:]
    public private(set) var isLoading = false
    public private(set) var errorMessage: String?
    private var loadedExchange: ExchangeID?
    /// Bumped on every `load` so a slow fetch for a previously selected
    /// exchange can't overwrite the board after the user switched away.
    private var loadGeneration = 0

    public init(registry: ExchangeRegistry) {
        self.registry = registry
    }

    /// Fetch the board's underlyings if not loaded yet (or `force` a refresh).
    /// Switching exchanges drops the cached chains.
    public func load(exchange: ExchangeID, force: Bool = false) async {
        if loadedExchange == exchange, !underlyings.isEmpty, !force { return }
        loadGeneration += 1
        let generation = loadGeneration
        // A different market: the old board is meaningless there — drop it
        // right away so the screen shows the loader, not another exchange's
        // underlyings. A same-exchange refresh keeps the list on screen.
        if loadedExchange != exchange {
            underlyings = []
            chains = [:]
            loadedExchange = nil
        }
        // The loader turns on before the first suspension point, so the
        // screen never shows an empty board without it.
        isLoading = true
        errorMessage = nil
        defer {
            if generation == loadGeneration { isLoading = false }
        }
        guard let provider = await registry.optionChainProvider(for: exchange) else {
            errorMessage = L("options_error_unsupported")
            return
        }
        do {
            let fetched = try await provider.fetchOptionUnderlyings()
            guard generation == loadGeneration else { return }
            underlyings = fetched
            chains = [:]
            loadedExchange = exchange
        } catch {
            guard generation == loadGeneration else { return }
            errorMessage = L("options_error_load")
        }
    }

    /// Underlyings matching a search query — by code, feed name, or the
    /// human-readable name the app shows (`InstrumentArtwork`).
    public func families(matching query: String) -> [OptionUnderlying] {
        let trimmed = query.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty else { return underlyings }
        return underlyings.filter { underlying in
            underlying.family.localizedCaseInsensitiveContains(trimmed)
                || underlying.displayName.localizedCaseInsensitiveContains(trimmed)
                || InstrumentArtwork.displayName(forFamily: underlying.family)
                    .localizedCaseInsensitiveContains(trimmed)
        }
    }

    /// The already-loaded chain of one underlying, if any.
    public func cachedChain(family: String) -> [OptionSummary]? {
        chains[family]
    }

    /// Cache-first chain load for one underlying.
    public func loadChain(family: String, exchange: ExchangeID) async -> [OptionSummary] {
        if let cached = chains[family] { return cached }
        guard let provider = await registry.optionChainProvider(for: exchange) else {
            errorMessage = L("options_error_unsupported")
            return []
        }
        do {
            let chain = try await provider.fetchOptionChain(underlyingAsset: family)
            // Cache only if the board still belongs to this exchange —
            // a slow chain must not leak into another exchange's session.
            if loadedExchange == exchange {
                chains[family] = chain
            }
            return chain
        } catch {
            errorMessage = L("options_error_load")
            return []
        }
    }
}
