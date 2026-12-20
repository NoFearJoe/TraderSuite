import Foundation
import Core

/// MOEX bond market over ISS (`engines/stock/markets/bonds`).
extension MoexAdapter: BondProviding {

    /// Columns shared by the market list and the per-security endpoint.
    private static let bondColumns =
        "SECID,ISIN,SHORTNAME,FACEVALUE,FACEUNIT,COUPONVALUE,"
        + "COUPONPERCENT,COUPONPERIOD,NEXTCOUPON,MATDATE,OFFERDATE,"
        + "BUYBACKPRICE,ACCRUEDINT,LISTLEVEL,SECTYPE,BONDTYPE,COUPON_DETAILS"

    /// The quoted yield figures: ~2.5k narrow rows on top of the list.
    private static let yieldColumns = "SECID,EFFECTIVEYIELD,DURATION,GSPREADBP,YIELDDATETYPE"

    public func fetchBonds() async throws -> [BondSummary] {
        // No `iss.only`: the `marketdata` block rides along and provides
        // current prices for the list.
        let document = try await client.fetchDocument(
            path: "engines/stock/markets/bonds/securities.json",
            query: [
                URLQueryItem(name: "iss.meta", value: "off"),
                URLQueryItem(name: "securities.columns", value: Self.bondColumns),
                URLQueryItem(
                    name: "marketdata.columns",
                    value: "SECID,LAST,MARKETPRICE,LASTTOPREVPRICE"
                ),
                URLQueryItem(name: "marketdata_yields.columns", value: Self.yieldColumns),
            ]
        )
        return MoexBondParsing.parseBonds(document)
    }

    public func fetchBondPrices(symbols: [String]) async throws -> [String: BondPrice] {
        guard !symbols.isEmpty else { return [:] }
        // `securities=` filters the market table server-side (verified live:
        // ~0.8s vs ~12s for the full list).
        let document = try await client.fetchDocument(
            path: "engines/stock/markets/bonds/securities.json",
            query: [
                URLQueryItem(name: "iss.meta", value: "off"),
                URLQueryItem(name: "securities", value: symbols.joined(separator: ",")),
                URLQueryItem(name: "securities.columns", value: "SECID"),
                URLQueryItem(
                    name: "marketdata.columns",
                    value: "SECID,LAST,MARKETPRICE,LASTTOPREVPRICE"
                ),
            ]
        )
        return MoexBondParsing.parsePrices(document).mapValues {
            BondPrice(percent: $0.price, changePercent: $0.change)
        }
    }

    public func fetchBond(symbol: String) async throws -> BondSummary? {
        let document = try await client.fetchDocument(
            path: "engines/stock/markets/bonds/securities/\(symbol).json",
            query: [
                URLQueryItem(name: "iss.meta", value: "off"),
                URLQueryItem(name: "iss.only", value: "securities"),
                URLQueryItem(name: "securities.columns", value: Self.bondColumns),
            ]
        )
        return MoexBondParsing.parseBonds(document).first
    }

    public func fetchBondSchedule(symbol: String) async throws -> BondSchedule {
        // `bondization` is paginated (limit <= 100); page until a short page.
        let limit = 100
        var start = 0
        var flows: [BondCashFlow] = []
        var undetermined = 0
        var lastKnownCoupon: Decimal?
        while true {
            let document = try await client.fetchDocument(
                path: "securities/\(symbol)/bondization.json",
                query: [
                    URLQueryItem(name: "iss.meta", value: "off"),
                    URLQueryItem(name: "limit", value: String(limit)),
                    URLQueryItem(name: "start", value: String(start)),
                ]
            )
            let page = MoexBondParsing.parseCashFlows(
                document, previousKnownCouponValue: lastKnownCoupon
            )
            flows.append(contentsOf: page.flows)
            undetermined += page.undeterminedCoupons
            lastKnownCoupon = page.lastKnownCouponValue ?? lastKnownCoupon
            if page.rowCount < limit { break }
            start += limit
        }
        return BondSchedule(
            flows: flows.sorted { $0.date < $1.date },
            hasUndeterminedCoupons: undetermined > 0
        )
    }
}

extension MoexAdapter: BondIssuerProviding {
    /// One search per bond (`securities.json?q=<SECID>`, the only ISS document with the issuer's
    /// name; verified live 2026-12-06). A bond whose lookup fails is left out, never the whole answer.
    public func fetchBondIssuers(symbols: [String]) async throws -> [String: BondIssuer] {
        var issuers: [String: BondIssuer] = [:]
        for symbol in symbols {
            guard let document = try? await client.fetchDocument(
                path: "securities.json",
                query: [
                    URLQueryItem(name: "iss.meta", value: "off"),
                    URLQueryItem(name: "iss.only", value: "securities"),
                    URLQueryItem(name: "q", value: symbol),
                    URLQueryItem(name: "securities.columns", value: "secid,emitent_id,emitent_title"),
                ]
            ) else { continue }
            if let issuer = MoexBondParsing.parseIssuers(document)[symbol] { issuers[symbol] = issuer }
        }
        return issuers
    }

    /// The ОФЗ zero-coupon curve of the last trading day (`engines/stock/zcyc`, `yearyields`).
    public func fetchYieldCurve() async throws -> YieldCurve? {
        let document = try await client.fetchDocument(
            path: "engines/stock/zcyc.json",
            query: [
                URLQueryItem(name: "iss.meta", value: "off"),
                URLQueryItem(name: "iss.only", value: "yearyields"),
            ]
        )
        return MoexBondParsing.parseYieldCurve(document)
    }
}
