import Foundation
import Core

/// One shared client — the adapter is a value type, so the actor lives at
/// file scope (extensions cannot add stored properties).
private let cboeOptionsClient = CboeClient()

/// US index/equity options over Cboe's public delayed-quotes CDN, attached to
/// the CME exchange context (the app's "US market": USD deposits, non-RU
/// region default). The board is a curated list of liquid underlyings; each
/// chain is one per-underlying fetch. Quotes are ~15-minute-delayed and only
/// REFERENCE material — premiums stay typed manually, the app's native mode.
extension CMEAdapter: OptionChainProviding {

    public func fetchOptionUnderlyings() async throws -> [OptionUnderlying] {
        // Static and instant: Cboe has no "list everything" endpoint, and a
        // single chain runs to ~13 MB — counts load with the chain instead.
        CboeParsing.curatedUnderlyings
    }

    public func fetchOptionChain(underlyingAsset: String) async throws -> [OptionSummary] {
        let document = try await cboeOptionsClient.fetchChain(symbol: underlyingAsset)
        return CboeParsing.summaries(underlying: underlyingAsset, document: document)
    }

    public func fetchUnderlyingPrice(symbol: String) async throws -> Decimal? {
        guard let price = try await cboeOptionsClient.fetchQuote(symbol: symbol),
              price > 0 else { return nil }
        return CboeParsing.decimal(price)
    }
}
