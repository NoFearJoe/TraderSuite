import Testing
import Foundation
import Core
@testable import ExchangeKit

@Suite("MOEX bond parsing")
struct MoexBondParsingTests {

    // Shaped like the real ISS stock/bonds `securities` block: one row per
    // trading board (hence the duplicate SECID), "0000-00-00" for "no date".
    private let bondsJSON = """
    {
      "securities": {
        "columns": ["SECID","ISIN","SHORTNAME","FACEVALUE","FACEUNIT","COUPONVALUE","COUPONPERCENT","COUPONPERIOD","NEXTCOUPON","MATDATE","OFFERDATE","BUYBACKPRICE","ACCRUEDINT","LISTLEVEL","SECTYPE"],
        "data": [
          ["SU26238RMFS4","RU000A1038V6","ОФЗ 26238",1000,"SUR",35.4,7.1,182,"2026-12-02","2041-05-15","0000-00-00",null,17.7,1,"3"],
          ["SU26238RMFS4","RU000A1038V6","ОФЗ 26238",1000,"SUR",35.4,7.1,182,"2026-12-02","2041-05-15","0000-00-00",null,17.7,1,"3"],
          ["RU000A105EX7","RU000A105EX7","Корп БО-01",1000,"SUR",45.2,9.0,91,"2026-08-10","2028-08-10","2026-08-10",1000,5.2,3,"8"],
          [null,"RU0","broken",1000,"SUR",null,null,null,null,null,null,null,null,null,null],
          ["NOFACE","RU1","no face value",null,"SUR",null,null,null,null,null,null,null,null,null,null]
        ]
      }
    }
    """

    // Shaped like `securities/{secid}/bondization`: lowercase columns, a
    // floater coupon whose value is not yet determined (nulls).
    private let bondizationJSON = """
    {
      "coupons": {
        "columns": ["isin","coupondate","value","value_rub"],
        "data": [
          ["RU000A1038V6","2026-12-02",35.4,35.4],
          ["RU000A1038V6","2027-06-02",null,null],
          ["RU000A1038V6","0000-00-00",35.4,35.4]
        ]
      },
      "amortizations": {
        "columns": ["isin","amortdate","value","value_rub"],
        "data": [
          ["RU000A1038V6","2041-05-15",1000,1000]
        ]
      }
    }
    """

    private func decode(_ json: String) throws -> ISSDocument {
        try JSONDecoder().decode(ISSDocument.self, from: Data(json.utf8))
    }

    @Test("Parses bonds, deduplicating board rows and skipping broken ones")
    func parsesBonds() throws {
        let bonds = MoexBondParsing.parseBonds(try decode(bondsJSON))
        #expect(bonds.count == 2)

        let ofz = try #require(bonds.first)
        #expect(ofz.symbol == "SU26238RMFS4")
        #expect(ofz.isin == "RU000A1038V6")
        #expect(ofz.displayName == "ОФЗ 26238")
        #expect(ofz.faceValue == 1000)
        #expect(ofz.currencyCode == "RUB")   // ISS's legacy "SUR" is normalized
        #expect(ofz.listingLevel == 1)
        #expect(ofz.category == .government)
        #expect(ofz.couponValue == Decimal(string: "35.4"))
        #expect(ofz.couponPercent == Decimal(string: "7.1"))
        #expect(ofz.couponPeriodDays == 182)
        #expect(ofz.nextCouponDate == MoexParsing.parseDate("2026-12-02"))
        #expect(ofz.maturityDate == MoexParsing.parseDate("2041-05-15"))
        #expect(ofz.offerDate == nil)              // "0000-00-00"
        #expect(ofz.accruedInterest == Decimal(string: "17.7"))
    }

    @Test("A bond with an offer keeps its offer date and buyback price")
    func offerFields() throws {
        let bonds = MoexBondParsing.parseBonds(try decode(bondsJSON))
        let corporate = try #require(bonds.last)
        #expect(corporate.offerDate == MoexParsing.parseDate("2026-08-10"))
        #expect(corporate.buybackPrice == 1000)
        #expect(corporate.listingLevel == 3)
        #expect(corporate.category == .corporate)
    }

    @Test("Market prices merge into the summaries (LAST wins over MARKETPRICE)")
    func parsesPrices() throws {
        let json = """
        {
          "securities": {
            "columns": ["SECID","ISIN","SHORTNAME","FACEVALUE","FACEUNIT"],
            "data": [
              ["SU26238RMFS4","RU000A1038V6","ОФЗ 26238",1000,"SUR"],
              ["RU000A105EX7","RU000A105EX7","Корп БО-01",1000,"SUR"]
            ]
          },
          "marketdata": {
            "columns": ["SECID","LAST","MARKETPRICE","LASTTOPREVPRICE"],
            "data": [
              ["SU26238RMFS4",54.7,54.5,0.12],
              ["SU26238RMFS4",null,54.6,null],
              ["RU000A105EX7",null,null,null]
            ]
          }
        }
        """
        let bonds = MoexBondParsing.parseBonds(try decode(json))
        let ofz = try #require(bonds.first { $0.symbol == "SU26238RMFS4" })
        #expect(ofz.lastPricePercent == Decimal(string: "54.7"))   // first priced row wins
        #expect(ofz.priceChangePercent == Decimal(string: "0.12"))
        let untraded = try #require(bonds.first { $0.symbol == "RU000A105EX7" })
        #expect(untraded.lastPricePercent == nil)
    }

    @Test("SECTYPE codes map onto the coarse categories")
    func categoryMapping() {
        #expect(MoexBondParsing.category(fromSecType: "3") == .government)
        #expect(MoexBondParsing.category(fromSecType: "4") == .regional)
        #expect(MoexBondParsing.category(fromSecType: "C") == .regional)
        #expect(MoexBondParsing.category(fromSecType: "6") == .corporate)
        #expect(MoexBondParsing.category(fromSecType: "7") == .corporate)
        #expect(MoexBondParsing.category(fromSecType: "8") == .corporate)
        #expect(MoexBondParsing.category(fromSecType: "1") == nil)
        #expect(MoexBondParsing.category(fromSecType: nil) == nil)
    }

    @Test("Undetermined floater coupons are estimated from the last known value")
    func parsesCashFlows() throws {
        let page = MoexBondParsing.parseCashFlows(try decode(bondizationJSON))
        // Row count reflects the raw page size (drives pagination)...
        #expect(page.rowCount == 3)
        // ...dated flows survive: known coupon + ESTIMATED coupon + principal.
        #expect(page.flows.count == 3)
        // The valueless floater coupon is counted AND projected, not lost.
        #expect(page.undeterminedCoupons == 1)
        #expect(page.lastKnownCouponValue == Decimal(string: "35.4"))

        let estimated = try #require(page.flows.first { $0.isEstimated })
        #expect(estimated.amount == Decimal(string: "35.4"))    // last known value
        #expect(estimated.date == MoexParsing.parseDate("2027-06-02"))
        #expect(estimated.kind == .coupon)

        let coupon = try #require(page.flows.first { $0.kind == .coupon })
        #expect(coupon.amount == Decimal(string: "35.4"))
        #expect(coupon.date == MoexParsing.parseDate("2026-12-02"))

        let principal = try #require(page.flows.first { $0.kind == .principal })
        #expect(principal.amount == 1000)
        #expect(principal.date == MoexParsing.parseDate("2041-05-15"))
    }

    @Test("The estimation seed carries across pages")
    func estimationSeed() throws {
        let onlyNulls = """
        { "coupons": { "columns": ["coupondate","value","value_rub"], "data": [["2027-01-01",null,null]] } }
        """
        // First page of a floater with nothing known yet: no basis to estimate.
        let unseeded = MoexBondParsing.parseCashFlows(try decode(onlyNulls))
        #expect(unseeded.flows.isEmpty)
        #expect(unseeded.undeterminedCoupons == 1)

        // A later page continues from the previous page's last known value.
        let seeded = MoexBondParsing.parseCashFlows(
            try decode(onlyNulls), previousKnownCouponValue: 14
        )
        #expect(seeded.flows.first?.isEstimated == true)
        #expect(seeded.flows.first?.amount == 14)
    }

    @Test("Parsed flows feed BondMath directly")
    func flowsFeedBondMath() throws {
        let page = MoexBondParsing.parseCashFlows(try decode(bondizationJSON))
        let settlement = MoexParsing.parseDate("2026-07-04")!
        let ytm = try BondMath.yieldToMaturity(
            dirtyPrice: 550, flows: page.flows, settlement: settlement
        )
        #expect(ytm > 0)
    }

    @Test("Empty document parses to nothing")
    func emptyDocument() throws {
        let empty = try decode("{}")
        #expect(MoexBondParsing.parseBonds(empty).isEmpty)
        #expect(MoexBondParsing.parseCashFlows(empty).flows.isEmpty)
        #expect(MoexBondParsing.parseCashFlows(empty).rowCount == 0)
        #expect(MoexBondParsing.parseCashFlows(empty).undeterminedCoupons == 0)
    }
}
