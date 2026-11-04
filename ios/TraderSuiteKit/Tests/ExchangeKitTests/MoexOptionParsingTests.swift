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

    // MARK: Underlying futures price

    // Shaped like the real single-security FORTS document (verified live
    // 2026-07-06): marketdata carries LAST, securities the settlement prices.
    @Test("The underlying price prefers the live LAST over the settlement")
    func underlyingPriceLast() throws {
        let json = """
        {
          "securities": {
            "columns": ["SECID","LASTSETTLEPRICE","PREVSETTLEPRICE"],
            "data": [["SiU6", 79134, 79130]]
          },
          "marketdata": {
            "columns": ["SECID","LAST"],
            "data": [["SiU6", 78104]]
          }
        }
        """
        #expect(MoexOptionParsing.parseUnderlyingPrice(try decode(json)) == 78104)
    }

    @Test("A null LAST falls back to the settlement price")
    func underlyingPriceSettlementFallback() throws {
        let json = """
        {
          "securities": {
            "columns": ["SECID","LASTSETTLEPRICE","PREVSETTLEPRICE"],
            "data": [["SiU6", null, 79130]]
          },
          "marketdata": {
            "columns": ["SECID","LAST"],
            "data": [["SiU6", null]]
          }
        }
        """
        #expect(MoexOptionParsing.parseUnderlyingPrice(try decode(json)) == 79130)
    }

    @Test("No price anywhere parses to nil")
    func underlyingPriceMissing() throws {
        #expect(MoexOptionParsing.parseUnderlyingPrice(try decode("{}")) == nil)
    }

    // Premium-style options sit on SPOT underlyings; those documents use
    // CURRENTVALUE (indices) or PREVPRICE (shares/currency) instead.
    @Test("An index document reads CURRENTVALUE")
    func underlyingPriceIndex() throws {
        let json = """
        {
          "securities": {
            "columns": ["SECID","BOARDID"],
            "data": [["IMOEX", "SNDX"]]
          },
          "marketdata": {
            "columns": ["SECID","BOARDID","CURRENTVALUE"],
            "data": [["IMOEX", "SNDX", 2189.6]]
          }
        }
        """
        #expect(MoexOptionParsing.parseUnderlyingPrice(try decode(json))
            == Decimal(string: "2189.6"))
    }

    @Test("A spot document skips null rows and falls back to PREVPRICE")
    func underlyingPriceSpotFallback() throws {
        let json = """
        {
          "securities": {
            "columns": ["SECID","BOARDID","PREVPRICE"],
            "data": [["USD000UTSTOM", "LICU", null], ["USD000UTSTOM", "CETS", 78.32]]
          },
          "marketdata": {
            "columns": ["SECID","BOARDID","LAST"],
            "data": [["USD000UTSTOM", "LICU", null]]
          }
        }
        """
        #expect(MoexOptionParsing.parseUnderlyingPrice(try decode(json))
            == Decimal(string: "78.32"))
    }
}
