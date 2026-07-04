import Foundation
import Core

/// MOEX bond market over ISS (`engines/stock/markets/bonds`).
extension MoexAdapter: BondProviding {

    public func fetchBonds() async throws -> [BondSummary] {
        let document = try await client.fetchDocument(
            path: "engines/stock/markets/bonds/securities.json",
            query: [
                URLQueryItem(name: "iss.meta", value: "off"),
                URLQueryItem(name: "iss.only", value: "securities"),
                URLQueryItem(
                    name: "securities.columns",
                    value: "SECID,ISIN,SHORTNAME,FACEVALUE,FACEUNIT,COUPONVALUE,"
                        + "COUPONPERCENT,COUPONPERIOD,NEXTCOUPON,MATDATE,OFFERDATE,"
                        + "BUYBACKPRICE,ACCRUEDINT,LISTLEVEL"
                ),
            ]
        )
        return MoexBondParsing.parseBonds(document)
    }

    public func fetchBondCashFlows(symbol: String) async throws -> [BondCashFlow] {
        // `bondization` is paginated (limit <= 100); page until a short page.
        let limit = 100
        var start = 0
        var flows: [BondCashFlow] = []
        while true {
            let document = try await client.fetchDocument(
                path: "securities/\(symbol)/bondization.json",
                query: [
                    URLQueryItem(name: "iss.meta", value: "off"),
                    URLQueryItem(name: "limit", value: String(limit)),
                    URLQueryItem(name: "start", value: String(start)),
                ]
            )
            let page = MoexBondParsing.parseCashFlows(document)
            flows.append(contentsOf: page.flows)
            if page.rowCount < limit { break }
            start += limit
        }
        return flows.sorted { $0.date < $1.date }
    }
}
