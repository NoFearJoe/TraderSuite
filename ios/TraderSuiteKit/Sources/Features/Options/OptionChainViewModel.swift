import Foundation
import Observation
import Core
import ExchangeKit

/// Drives one family's option chain: pick a series (expiration), see its
/// strikes as call/put pairs, and optionally type the futures price to
/// highlight the central (at-the-money) strike.
@MainActor
@Observable
public final class OptionChainViewModel {
    public let family: String
    public let exchange: ExchangeID
    private let chain: [OptionSummary]

    /// Distinct expirations, soonest first.
    public let expirations: [Date]
    public var selectedExpiration: Date?
    /// Typed by the user — options data carries no futures quote, and the app
    /// deliberately works from manually-entered prices.
    public var futuresPriceText = ""
    /// The quote `autoFillFuturesPrice` wrote, to tell it from a typed price.
    private var autofilledPrice: String?

    /// The price only if the user typed it: a quote must not travel to the card
    /// (which fetches its own) and end up in a draft, going stale there.
    public var typedFuturesPriceText: String {
        futuresPriceText == autofilledPrice ? "" : futuresPriceText
    }

    /// One strike of the selected series: its call and/or put.
    public struct StrikeRow: Identifiable, Hashable {
        public let strike: Decimal
        public let call: OptionSummary?
        public let put: OptionSummary?
        public var id: Decimal { strike }
    }

    public init(
        family: String,
        exchange: ExchangeID,
        chain: [OptionSummary],
        now: Date = .now
    ) {
        self.family = family
        self.exchange = exchange
        self.chain = chain
        let dates = Set(chain.compactMap(\.expiration)).sorted()
        self.expirations = dates
        // Default to the nearest series that has not expired yet.
        self.selectedExpiration = dates.first { $0 >= now } ?? dates.last
    }

    /// Strikes of the selected series, ascending, paired call | put.
    public var rows: [StrikeRow] {
        guard let selectedExpiration else { return [] }
        let series = chain.filter { $0.expiration == selectedExpiration }
        let byStrike = Dictionary(grouping: series, by: \.strike)
        return byStrike
            .map { strike, options in
                StrikeRow(
                    strike: strike,
                    call: options.first { $0.type == .call },
                    put: options.first { $0.type == .put }
                )
            }
            .sorted { $0.strike < $1.strike }
    }

    /// The specific futures contract the selected series is written on
    /// (all options of one series share it).
    public var underlyingSymbol: String? {
        guard let selectedExpiration else { return nil }
        return chain.first { $0.expiration == selectedExpiration }?.underlyingSymbol
    }

    /// The strike nearest to the typed futures price — the chain's center.
    public var atmStrike: Decimal? {
        guard let futures = parseDecimal(futuresPriceText), futures > 0 else { return nil }
        return rows.map(\.strike).min { abs($0 - futures) < abs($1 - futures) }
    }

    /// Fetch the selected series' underlying quote and fill the price field —
    /// but only while it is empty: manual input always wins.
    public func autoFillFuturesPrice(using provider: any OptionChainProviding) async {
        guard futuresPriceText.trimmingCharacters(in: .whitespaces).isEmpty,
              let symbol = underlyingSymbol else { return }
        guard let price = try? await provider.fetchUnderlyingPrice(symbol: symbol),
              price > 0 else { return }
        // Re-check after the await — the user may have started typing.
        if futuresPriceText.trimmingCharacters(in: .whitespaces).isEmpty {
            let quote = NSDecimalNumber(decimal: price).stringValue
            futuresPriceText = quote
            autofilledPrice = quote
        }
    }
}
