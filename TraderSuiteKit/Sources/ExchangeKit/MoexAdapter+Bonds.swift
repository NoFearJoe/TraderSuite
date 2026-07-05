import Foundation
import Core

/// MOEX bond market over ISS (`engines/stock/markets/bonds`).
extension MoexAdapter: BondProviding {

    /// Columns shared by the market list and the per-security endpoint.
    private static let bondColumns =
        "SECID,ISIN,SHORTNAME,FACEVALUE,FACEUNIT,COUPONVALUE,"
        + "COUPONPERCENT,COUPONPERIOD,NEXTCOUPON,MATDATE,OFFERDATE,"
        + "BUYBACKPRICE,ACCRUEDINT,LISTLEVEL,SECTYPE"

    public func fetchBonds() async throws -> [BondSummary] {
        let document = try await client.fetchDocument(
            path: "engines/stock/markets/bonds/securities.json",
            query: [
                URLQueryItem(name: "iss.meta", value: "off"),
                URLQueryItem(name: "iss.only", value: "securities"),
                URLQueryItem(name: "securities.columns", value: Self.bondColumns),
            ]
        )
        return MoexBondParsing.parseBonds(document)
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
