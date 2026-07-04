import Foundation
import Core

/// MOEX FORTS options over ISS (`engines/futures/markets/options`).
extension MoexAdapter: OptionChainProviding {

    public func fetchOptionChain(underlyingAsset: String) async throws -> [OptionSummary] {
        // GOTCHA: ISS ignores an `assetcode` query parameter on this endpoint
        // (verified live — the full board comes back regardless), so the whole
        // options table is fetched once and filtered by ASSETCODE locally.
        // Requesting only the needed columns keeps the payload manageable.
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
            .filter { $0.underlyingFamily == underlyingAsset }
    }
}
