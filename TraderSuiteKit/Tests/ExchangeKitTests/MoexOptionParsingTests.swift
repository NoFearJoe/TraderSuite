import Testing
import Foundation
import Core
@testable import ExchangeKit

@Suite("MOEX option parsing")
struct MoexOptionParsingTests {

    // Shaped like the real ISS futures/options `securities` block
    // (margined American options on the AFLT futures).
    private let chainJSON = """
    {
      "securities": {
        "columns": ["SECID","SHORTNAME","OPTIONTYPE","STRIKE","UNDERLYINGASSET","ASSETCODE","LASTTRADEDATE","MINSTEP","STEPPRICE","IMBUY","IMNP","BUYSELLFEE","EXERCISEFEE"],
        "data": [
          ["AF1500BI6","AFLT-9.26M160926CA1500","C",1500.0,"AFU6","AFLT","2026-09-16",1.0,1.0,1002.02,1049.41,0.28,0.10],
          ["AF1500BU6","AFLT-9.26M160926PA1500","P",1500.0,"AFU6","AFLT","2026-09-16",1.0,1.0,0.98,105.87,0.02,0.10],
          ["BADTYPE","weird","X",1500.0,"AFU6","AFLT","2026-09-16",1.0,1.0,null,null,0,0],
          ["NOSTRIKE","no strike","C",null,"AFU6","AFLT","2026-09-16",1.0,1.0,null,null,0,0]
        ]
      }
    }
    """

    private func decode(_ json: String) throws -> ISSDocument {
        try JSONDecoder().decode(ISSDocument.self, from: Data(json.utf8))
    }

    @Test("Parses the chain, skipping rows without a type or strike")
    func parsesChain() throws {
        let chain = MoexOptionParsing.parseOptionChain(try decode(chainJSON))
        #expect(chain.count == 2)

        let call = try #require(chain.first)
        #expect(call.symbol == "AF1500BI6")
        #expect(call.type == .call)
        #expect(call.strike == 1500)
        #expect(call.underlyingSymbol == "AFU6")
        #expect(call.underlyingFamily == "AFLT")
        #expect(call.expiration == MoexParsing.parseDate("2026-09-16"))
        #expect(call.minStep == 1)
        #expect(call.stepPrice == 1)
        #expect(call.marginBuy == Decimal(string: "1002.02"))
        #expect(call.marginSell == Decimal(string: "1049.41"))
        #expect(call.exchangeFeePerSide == Decimal(string: "0.28"))
        #expect(call.exerciseFee == Decimal(string: "0.10"))

        let put = try #require(chain.last)
        #expect(put.type == .put)
        #expect(put.marginBuy == Decimal(string: "0.98"))
    }

    @Test("Parsed options feed the Core calculators directly")
    func chainFeedsCore() throws {
        let chain = MoexOptionParsing.parseOptionChain(try decode(chainJSON))
        let call = try #require(chain.first { $0.type == .call })

        // Size a purchase of this option using its exchange margin and fee.
        let premium = Decimal(2006)
        let commission = (call.exchangeFeePerSide + call.exerciseFee) * 2
        let sizing = try OptionPositionSizing.long(
            deposit: 100_000,
            riskPercent: Decimal(string: "0.05")!,
            premiumPerContract: premium,
            commissionRoundTripPerContract: commission,
            marginPerContract: call.marginBuy ?? 0
        )
        #expect(sizing.lotsByRisk == 2)
        #expect(sizing.recommendedLots == 2)
    }

    @Test("Empty document parses to an empty chain")
    func emptyDocument() throws {
        #expect(MoexOptionParsing.parseOptionChain(try decode("{}")).isEmpty)
    }
}
