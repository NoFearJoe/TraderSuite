import Testing
import Foundation
@testable import ExchangeKit

@Suite("German bond parsing (FIRDS + Bundesbank)")
struct GermanBondParsingTests {

    private func doc(
        isin: String? = "DE0001102341",
        name: String? = "DBR 2 1/2 08/15/46",
        maturity: String? = "2046-08-15T00:00:00Z",
        rate: Double? = 2.5,
        published: String? = "2026-07-01T00:00:00.000Z"
    ) -> FIRDSBondDoc {
        FIRDSBondDoc(
            isin: isin,
            gnr_full_name: name,
            bnd_maturity_date: maturity,
            bnd_fixed_rate: rate,
            publication_date: published
        )
    }

    private var now: Date { GermanBondParsing.parseDate("2026-07-07T00:00:00Z")! }

    @Test("Venue duplicates dedupe by ISIN; strips, linkers and bills drop")
    func summariesFilter() {
        let docs = [
            doc(published: "2026-06-01T00:00:00.000Z"),
            doc(name: "BUND DEUTSCHLAN/ DBR 2.5", published: "2026-07-01T00:00:00.000Z"),
            doc(isin: "MATURED", maturity: "2026-01-01T00:00:00Z"),
            doc(isin: "STRIP1", name: "DBRR 0 08/15/46 BOND"),
            doc(isin: "STRIP2", name: "Bundesrep.Deutschland Anl.v.24 (15.08.54)o.Zinssch."),
            doc(isin: "STRIP3", name: "Bundesrep.Deutschland Kupons per 15.5.2047"),
            doc(isin: "LINKER", name: "DBRi 0.1 04/15/33"),
            doc(isin: "BILL", name: "BUBILL 15.10.26"),
            doc(isin: "BILL2", name: "Bundesrep.Deutschland Unv.Schatz.A.25/08 f.15.07.26"),
            doc(isin: "DE000BU22064", name: "BKO 2.7 09/26", maturity: "2026-09-10T00:00:00Z", rate: 2.7),
        ]
        let summaries = GermanBondParsing.summaries(from: docs, now: now)
        #expect(summaries.map(\.symbol) == ["DE000BU22064", "DE0001102341"])  // maturity ascending
    }

    // Names and rates as the live feed carries them (2026-11-04).
    @Test("Only plain federal bonds pass, judged by name and coupon")
    func federalFilter() {
        for (name, rate) in [
            ("DBR 2.500 15/08/46", 2.5), ("DBR 0 15/08/30 G", 0), ("OBL 0 16/04/27 #185", 0),
            ("BKO 3 12/13/28", 3), ("DBR 3.4 05/15/47 BOND", 3.4),
            ("Bund 41", 2.6), ("Bundesrep.Deutschland Bundesobl.Ser.187 v.2022(27)", 1.3),
        ] {
            #expect(GermanBondParsing.isPlainFederalBond(name: name, rate: rate), "\(name)")
        }
        for (name, rate) in [
            ("DEGV  IO Str 01/04/27", 0), ("DEGV  PO Str 08/15/27", 0), ("Bund STRIP 27", 0),
            ("BUND Strip 27", 0), ("Bund Kapitalstrip 40", 0), ("Bundesrepublik Deutschland  Bond", 0),
            ("NRW 2 1/8 05/26/28", 2.125), ("NRW  5/25/27 (URegS,FRN)", 0),
            ("Kreditanstalt Fur Wiederaufbau62028-12-07USD", 6),
            ("Thuga Holding GmbH & Co.KGaA  Nachr.Anl.v.13(18/unb.)", 4.5),
            ("hkw Personalkonzepte GmbH Anleihe v.2011(2012/2016)", 8.25),
            ("DBRi 0.1 04/15/33", 0.1), ("BUBILL 0 11/24/21", 0),
        ] {
            #expect(!GermanBondParsing.isPlainFederalBond(name: name, rate: rate), "\(name)")
        }
    }

    @Test("A Bund maps to an annual-coupon EUR government bond on face 100")
    func summaryMapping() {
        let summary = GermanBondParsing.summaries(from: [doc()], now: now)[0]
        #expect(summary.displayName == "Bund 2.5% · 08/2046")
        #expect(summary.isin == "DE0001102341")
        #expect(summary.faceValue == 100)
        #expect(summary.currencyCode == "EUR")
        #expect(summary.couponPercent == Decimal(string: "2.5"))
        #expect(summary.couponValue == Decimal(string: "2.5"))
        #expect(summary.couponPeriodDays == 365)
        #expect(summary.category == .government)
        #expect(summary.nextCouponDate == GermanBondParsing.parseDate("2026-08-15T00:00:00Z"))
    }

    @Test("Kind detection: Bobl and Schatz get their own display names")
    func displayNames() {
        let bobl = GermanBondParsing.summaries(from: [doc(
            isin: "DE0001030740",
            name: "Bundesrep.Deutschland Bundesobl.Ser.187 v.2022(27)",
            maturity: "2027-10-15T00:00:00Z", rate: 1.3
        )], now: now)[0]
        #expect(bobl.displayName == "Bobl 1.3% · 10/2027")

        let schatz = GermanBondParsing.summaries(from: [doc(
            isin: "DE000BU22064",
            name: "BKO 2.7 09/26",
            maturity: "2026-09-10T00:00:00Z", rate: 2.7
        )], now: now)[0]
        #expect(schatz.displayName == "Schatz 2.7% · 09/2026")
    }

    @Test("The schedule pays one annual coupon on the maturity anniversary")
    func scheduleGeneration() {
        let schedule = GermanBondParsing.schedule(
            maturity: GermanBondParsing.parseDate("2046-08-15T00:00:00Z")!,
            ratePercent: Decimal(string: "2.5")!,
            now: now
        )
        let coupons = schedule.flows.filter { $0.kind == .coupon }
        // Reaches ~400 days back: the 2025-08-15 coupon anchors НКД.
        #expect(coupons.first?.date == GermanBondParsing.parseDate("2025-08-15T00:00:00Z"))
        #expect(coupons.last?.date == GermanBondParsing.parseDate("2046-08-15T00:00:00Z"))
        #expect(coupons.count == 22)
        #expect(coupons.allSatisfy { $0.amount == Decimal(string: "2.5")! })
        let principal = schedule.flows.filter { $0.kind == .principal }
        #expect(principal.count == 1 && principal[0].amount == 100)
    }

    @Test("A zero-coupon Bund is just the principal, with zero НКД")
    func zeroCoupon() {
        let summary = GermanBondParsing.summaries(from: [doc(
            isin: "DE0001102572", name: "DBR 0 15/08/52",
            maturity: "2052-08-15T00:00:00Z", rate: 0
        )], now: now)[0]
        #expect(summary.couponValue == nil)
        #expect(summary.couponPercent == 0)
        #expect(summary.nextCouponDate == nil)
        #expect(summary.accruedInterest == 0)

        let schedule = GermanBondParsing.schedule(
            maturity: GermanBondParsing.parseDate("2052-08-15T00:00:00Z")!,
            ratePercent: 0,
            now: now
        )
        #expect(schedule.flows.count == 1)
        #expect(schedule.flows[0].kind == .principal)
    }

    @Test("НКД is the elapsed fraction of the annual coupon in whole days")
    func accruedInterest() {
        let summary = GermanBondParsing.summaries(from: [doc()], now: now)[0]
        // Period 2025-08-15 -> 2026-08-15 is 365 days; 326 elapsed by Jul 7.
        let expected = Decimal(string: "2.5")! * 326 / 365
        #expect(summary.accruedInterest == expected)
    }

    @Test("FIRDS docs decode the coupon rate from a number OR a string")
    func lenientRateDecoding() throws {
        let json = """
        [
          {"isin":"DE0001102341","gnr_full_name":"DBR 2 1/2 08/15/46",
           "bnd_maturity_date":"2046-08-15T00:00:00Z","bnd_fixed_rate":2.5,
           "publication_date":"2026-07-01T00:00:00.000Z"},
          {"isin":"DE000BU22064","gnr_full_name":"BKO 2.7 09/26",
           "bnd_maturity_date":"2026-09-10T00:00:00Z","bnd_fixed_rate":"2.7",
           "publication_date":"2026-07-01T00:00:00.000Z"},
          {"isin":"BROKEN","bnd_fixed_rate":["weird"]}
        ]
        """
        let docs = try JSONDecoder().decode([FIRDSBondDoc].self, from: Data(json.utf8))
        #expect(docs[0].bnd_fixed_rate == 2.5)
        #expect(docs[1].bnd_fixed_rate == 2.7)
        #expect(docs[2].bnd_fixed_rate == nil)   // malformed field, doc survives

        let summaries = GermanBondParsing.summaries(from: docs, now: now)
        #expect(summaries.map(\.symbol) == ["DE000BU22064", "DE0001102341"])
        #expect(summaries[0].couponPercent == Decimal(string: "2.7"))
    }

    @Test("Prices: latest KCP wins, holidays skip, the change is relative")
    func priceParsing() {
        let csv = """
        \u{FEFF}DATAFLOW;BBK_STD_FREQ;BBK_SEIS_ITEM;BBK_STD_CURRENCY;BBK_SEIS_SECURITY_CLASS;BBK_SEIS_ISIN;BBK_SEIS_RATING;TIME_PERIOD;OBS_VALUE
        BBK:BBSSY(1.0);D;KCP;EUR;A607;DE0001102341;A;2026-07-03;86.830
        BBK:BBSSY(1.0);D;KCP;EUR;A607;DE0001102341;A;2026-07-04;.
        BBK:BBSSY(1.0);D;KCP;EUR;A607;DE0001102341;A;2026-07-06;86.780
        BBK:BBSSY(1.0);D;KCP;EUR;A607;DE0001102341;A;2026-07-07;86.170
        BBK:BBSSY(1.0);D;KDP;EUR;A607;DE0001102341;A;2026-07-07;88.4166
        BBK:BBSSY(1.0);D;KCP;EUR;A610;DE000BU22064;A;2026-07-07;100.071
        """
        let prices = GermanBondParsing.parsePrices(csv: csv)
        #expect(prices.count == 2)
        #expect(prices["DE0001102341"]?.percent == Decimal(string: "86.170"))
        // (86.170 − 86.780) / 86.780 × 100 ≈ −0.703%.
        let change = prices["DE0001102341"]?.changePercent
        #expect(change != nil && abs(change! - Decimal(string: "-0.7030")!) < Decimal(string: "0.001")!)
        #expect(prices["DE000BU22064"]?.changePercent == nil)   // single observation
    }

    // URLSession sends the device's Accept-Language, and in English the feed is comma-separated
    // with quoted titles that contain commas (verified live 2026-11-07).
    @Test("Prices: English comma-separated CSV with quoted titles")
    func englishCommaSeparatedPrices() {
        let csv = """
        \u{FEFF}DATAFLOW,BBK_STD_FREQ,BBK_SEIS_ITEM,BBK_STD_CURRENCY,BBK_SEIS_SECURITY_CLASS,BBK_SEIS_ISIN,BBK_SEIS_RATING,TIME_PERIOD,OBS_VALUE,BBK_TITLE_ENG
        BBK:BBSSY(1.0),D,KCP,EUR,A640,DE0001102341,A,2026-10-23,83.400,"DE0001102341 / Price / 2,500 / Anl.v.2014 (2046)"
        BBK:BBSSY(1.0),D,KCP,EUR,A640,DE0001102341,A,2026-10-26,83.540,"DE0001102341 / Price / 2,500 / Anl.v.2014 (2046)"
        """
        let bund = GermanBondParsing.parsePrices(csv: csv)["DE0001102341"]
        #expect(bund?.percent == Decimal(string: "83.540"))
        #expect(bund?.changePercent != nil)
    }

    @Test("CSV line split honours quotes and escaped quotes")
    func csvLineSplit() {
        #expect(GermanBondParsing.splitCSVLine(#"a,"b,c",d"#, delimiter: ",") == ["a", "b,c", "d"])
        #expect(GermanBondParsing.splitCSVLine(#""x""y",,z"#, delimiter: ",") == [#"x"y"#, "", "z"])
        #expect(GermanBondParsing.splitCSVLine("a;b;", delimiter: ";") == ["a", "b", ""])
    }
}
