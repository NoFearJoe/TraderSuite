import Foundation
import Core

/// The whole FORTS options board, cached — MOEX cannot filter it server-side,
/// so underlyings and every chain slice come from ONE heavy fetch. File-scope
/// actor because the adapter is a value type.
private let moexBoardCache = OptionBoardCache()

actor OptionBoardCache {
    private var cached: (board: [OptionSummary], at: Date)?

    /// The cached board while fresh, else the result of `fetch` (cached).
    func board(
        maxAge: TimeInterval = 300,
        fetch: @Sendable () async throws -> [OptionSummary]
    ) async throws -> [OptionSummary] {
        if let cached, Date().timeIntervalSince(cached.at) < maxAge {
            return cached.board
        }
        let fresh = try await fetch()
        cached = (fresh, Date())
        return fresh
    }
}

/// MOEX FORTS options over ISS (`engines/futures/markets/options`).
extension MoexAdapter: OptionChainProviding {

    public func fetchOptionUnderlyings() async throws -> [OptionUnderlying] {
        MoexOptionParsing.underlyings(from: try await board(), now: Date())
    }

    public func fetchOptionChain(underlyingAsset: String) async throws -> [OptionSummary] {
        try await board().filter { $0.underlyingFamily == underlyingAsset }
    }

    private func board() async throws -> [OptionSummary] {
        // GOTCHA: ISS ignores an `assetcode` query parameter on this endpoint
        // (verified live — the full board comes back regardless), so the whole
        // options table is fetched in one request and cached; underlyings and
        // per-family chains are local slices. Requesting only the needed
        // columns keeps the payload manageable.
        try await moexBoardCache.board { [client] in
            let document = try await client.fetchDocument(
                path: "engines/futures/markets/options/securities.json",
                query: [
                    URLQueryItem(name: "iss.meta", value: "off"),
                    URLQueryItem(name: "iss.only", value: "securities"),
                    URLQueryItem(
                        name: "securities.columns",
                        value: "SECID,SHORTNAME,OPTIONTYPE,STRIKE,UNDERLYINGASSET,"
                            + "ASSETCODE,LASTTRADEDATE,MINSTEP,STEPPRICE,IMBUY,IMNP,"
                            + "BUYSELLFEE,EXERCISEFEE"
                    ),
                ]
            )
            return MoexOptionParsing.parseOptionChain(document)
        }
    }

    public func fetchUnderlyingPrice(symbol: String) async throws -> Decimal? {
        // GOTCHA (verified live 2026-07-06): UNDERLYINGASSET is a FORTS
        // futures SECID only for futures-style options. Premium-style options
        // sit on a SPOT underlying — a TQBR share ("SBER"), a CETS pair
        // ("USD000UTSTOM", "GLDRUB_TOM") or the IMOEX index — so the price is
        // resolved by probing the markets in likelihood order. Spot markets
        // list several boards per security (odd lots first!), hence the
        // board-scoped paths. ISS silently drops unknown requested columns,
        // which lets one column set serve every market.
        let paths = [
            "engines/futures/markets/forts/securities/\(symbol).json",
            "engines/stock/markets/shares/boards/TQBR/securities/\(symbol).json",
            "engines/currency/markets/selt/boards/CETS/securities/\(symbol).json",
            "engines/stock/markets/index/securities/\(symbol).json",
        ]
        let query = [
            URLQueryItem(name: "iss.meta", value: "off"),
            URLQueryItem(name: "iss.only", value: "securities,marketdata"),
            URLQueryItem(
                name: "securities.columns",
                value: "SECID,LASTSETTLEPRICE,PREVSETTLEPRICE,PREVPRICE"
            ),
            URLQueryItem(name: "marketdata.columns", value: "SECID,LAST,CURRENTVALUE"),
        ]
        for path in paths {
            guard let document = try? await client.fetchDocument(path: path, query: query)
            else { continue }
            if let price = MoexOptionParsing.parseUnderlyingPrice(document) {
                return price
            }
        }
        return nil
    }
}
