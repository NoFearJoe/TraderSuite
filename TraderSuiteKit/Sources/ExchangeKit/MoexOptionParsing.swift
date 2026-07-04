import Foundation
import Core

/// Pure functions mapping ISS FORTS option documents to domain types.
///
/// Verified ISS field mapping (futures/options `securities` block):
///   symbol            <- SECID
///   displayName       <- SHORTNAME
///   type              <- OPTIONTYPE   ("C" / "P")
///   strike            <- STRIKE
///   underlyingSymbol  <- UNDERLYINGASSET   (futures SECID, e.g. "SiU6")
///   underlyingFamily  <- ASSETCODE
///   expiration        <- LASTTRADEDATE
///   minStep/stepPrice <- MINSTEP / STEPPRICE
///   marginBuy         <- IMBUY   (buyer's ГО, margined options)
///   marginSell        <- IMNP    (uncovered seller's ГО)
///   fees              <- BUYSELLFEE / EXERCISEFEE
enum MoexOptionParsing {

    enum Col {
        static let secid = "SECID"
        static let shortName = "SHORTNAME"
        static let optionType = "OPTIONTYPE"
        static let strike = "STRIKE"
        static let underlyingAsset = "UNDERLYINGASSET"
        static let assetCode = "ASSETCODE"
        static let lastTradeDate = "LASTTRADEDATE"
        static let minStep = "MINSTEP"
        static let stepPrice = "STEPPRICE"
        static let marginBuy = "IMBUY"
        static let marginSell = "IMNP"
        static let buySellFee = "BUYSELLFEE"
        static let exerciseFee = "EXERCISEFEE"
    }

    static func parseOptionChain(_ document: ISSDocument) -> [OptionSummary] {
        guard let block = document["securities"] else { return [] }
        return block.rows().compactMap { row in
            guard let secid = row[Col.secid]?.stringValue, !secid.isEmpty,
                  let type = optionType(row[Col.optionType]?.stringValue),
                  let strike = row[Col.strike]?.decimalValue, strike > 0,
                  let underlying = row[Col.underlyingAsset]?.stringValue else {
                return nil
            }
            return OptionSummary(
                symbol: secid,
                displayName: row[Col.shortName]?.stringValue ?? secid,
                type: type,
                strike: strike,
                underlyingSymbol: underlying,
                underlyingFamily: row[Col.assetCode]?.stringValue ?? underlying,
                expiration: row[Col.lastTradeDate]?.stringValue.flatMap(MoexParsing.parseDate),
                minStep: row[Col.minStep]?.decimalValue ?? 1,
                stepPrice: row[Col.stepPrice]?.decimalValue ?? 1,
                marginBuy: row[Col.marginBuy]?.decimalValue,
                marginSell: row[Col.marginSell]?.decimalValue,
                exchangeFeePerSide: row[Col.buySellFee]?.decimalValue ?? 0,
                exerciseFee: row[Col.exerciseFee]?.decimalValue ?? 0
            )
        }
    }

    private static func optionType(_ raw: String?) -> OptionType? {
        switch raw {
        case "C": return .call
        case "P": return .put
        default:  return nil
        }
    }
}
