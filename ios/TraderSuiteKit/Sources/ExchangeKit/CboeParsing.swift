import Foundation
import Core

/// Pure functions mapping Cboe delayed-quotes documents to domain types.
///
/// Verified feed shape (2026-07-08): `options/{symbol}.json` carries the
/// whole chain as OCC symbols with delayed bid/ask/last; `quotes/{symbol}
/// .json` carries the underlying's `current_price`.
///
/// OCC symbol anatomy, parsed FROM THE END (the root's length varies:
/// "SPX" vs weekly "SPXW"): …root + yymmdd + C|P + strike×1000 in 8 digits,
/// e.g. "SPXW260717C04575000" = SPXW, 2026-07-17, call, strike 4575.
enum CboeParsing {

    /// Cboe has no "list all underlyings" endpoint — the board is a curated
    /// list of the most liquid option underlyings. Indices carry the feed's
    /// "_" prefix; the display name is what the row shows.
    static let curatedUnderlyings: [OptionUnderlying] = [
        OptionUnderlying(family: "_SPX", displayName: "S&P 500 Index (SPX)"),
        OptionUnderlying(family: "_XSP", displayName: "Mini-SPX Index (XSP)"),
        OptionUnderlying(family: "SPY", displayName: "SPDR S&P 500 ETF"),
        OptionUnderlying(family: "QQQ", displayName: "Invesco Nasdaq-100 ETF"),
        OptionUnderlying(family: "IWM", displayName: "iShares Russell 2000 ETF"),
        OptionUnderlying(family: "GLD", displayName: "SPDR Gold Shares"),
        OptionUnderlying(family: "AAPL", displayName: "Apple"),
        OptionUnderlying(family: "MSFT", displayName: "Microsoft"),
        OptionUnderlying(family: "NVDA", displayName: "NVIDIA"),
        OptionUnderlying(family: "TSLA", displayName: "Tesla"),
        OptionUnderlying(family: "AMZN", displayName: "Amazon"),
        OptionUnderlying(family: "META", displayName: "Meta Platforms"),
        OptionUnderlying(family: "GOOGL", displayName: "Alphabet"),
    ]

    /// US equity/index options expire on their date's New York close.
    static let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "America/New_York") ?? .current
        return calendar
    }()

    /// One parsed OCC symbol.
    struct OCCSymbol: Equatable {
        let root: String
        let expiration: Date
        let type: OptionType
        let strike: Decimal
    }

    /// Parse an OCC option symbol from the end (variable-length root).
    static func parseOCC(_ symbol: String) -> OCCSymbol? {
        // …root | yymmdd (6) | C/P (1) | strike×1000 (8)
        guard symbol.count > 15 else { return nil }
        let strikePart = String(symbol.suffix(8))
        let typePart = String(symbol.dropLast(8).suffix(1))
        let datePart = String(symbol.dropLast(9).suffix(6))
        let root = String(symbol.dropLast(15))
        guard !root.isEmpty,
              let strikeThousandths = Int(strikePart),
              let type: OptionType = typePart == "C" ? .call : (typePart == "P" ? .put : nil),
              datePart.allSatisfy(\.isNumber),
              let year = Int(datePart.prefix(2)),
              let month = Int(datePart.dropFirst(2).prefix(2)),
              let day = Int(datePart.suffix(2)) else { return nil }
        guard let expiration = calendar.date(from: DateComponents(
            year: 2000 + year, month: month, day: day, hour: 16
        )) else { return nil }
        return OCCSymbol(
            root: root,
            expiration: expiration,
            type: type,
            strike: Decimal(strikeThousandths) / 1000
        )
    }

    /// The chain of one underlying. Premiums are quoted in USD per share with
    /// a 100× contract multiplier — minStep 0.01 / stepPrice 1 makes the
    /// app's point value (stepPrice/minStep) exactly 100. No margins: these
    /// are premium-style options (buyers pay the premium upfront; short
    /// sizing is honestly unavailable without a margin figure).
    static func summaries(underlying: String, document: CboeChainDocument) -> [OptionSummary] {
        document.data.options.compactMap { row in
            guard let occ = parseOCC(row.option) else { return nil }
            return OptionSummary(
                symbol: row.option,
                displayName: displayName(occ),
                type: occ.type,
                strike: occ.strike,
                underlyingSymbol: underlying,
                underlyingFamily: underlying,
                expiration: occ.expiration,
                minStep: Decimal(string: "0.01")!,
                stepPrice: 1,
                marginBuy: nil,
                marginSell: nil,
                exchangeFeePerSide: 0,
                exerciseFee: 0,
                referencePremium: referencePremium(row)
            )
        }
    }

    /// "SPXW 4575 C · 2026-07-17" — locale-neutral, built from the OCC parts.
    static func displayName(_ occ: OCCSymbol) -> String {
        let components = calendar.dateComponents([.year, .month, .day], from: occ.expiration)
        let date = String(
            format: "%04d-%02d-%02d",
            components.year ?? 0, components.month ?? 0, components.day ?? 0
        )
        let strike = NSDecimalNumber(decimal: occ.strike).stringValue
        return "\(occ.root) \(strike) \(occ.type == .call ? "C" : "P") · \(date)"
    }

    /// Delayed mid of bid/ask, else the last trade; nil when the row has
    /// neither (zeros mean "no quote" in this feed).
    static func referencePremium(_ row: CboeOptionRow) -> Decimal? {
        if let bid = row.bid, let ask = row.ask, bid > 0, ask > 0 {
            return decimal((bid + ask) / 2)
        }
        if let last = row.last_trade_price, last > 0 {
            return decimal(last)
        }
        return nil
    }

    /// Through the shortest `Double` description, so 2.5 stays "2.5".
    static func decimal(_ value: Double) -> Decimal? {
        Decimal(string: String(value))
    }
}
