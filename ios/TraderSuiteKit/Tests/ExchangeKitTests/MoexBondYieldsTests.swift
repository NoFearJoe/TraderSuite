import Testing
import Foundation
@testable import ExchangeKit

// Ports of the web's `MoexParsing.test.ts` cases for the bond analytics data (2026-12-20).
@Suite("MOEX bond yields, issuers and curve")
struct MoexBondYieldsTests {
    private func decode(_ json: String) throws -> ISSDocument {
        try JSONDecoder().decode(ISSDocument.self, from: Data(json.utf8))
    }

    @Test("Quoted yields, duration and spread merge into the summaries")
    func yields() throws {
        // Shapes verified live 2026-12-06: one yields row per board, YIELDDATETYPE MATDATE | OFFER | MBS.
        let document = try decode("""
        {
          "securities": {
            "columns": ["SECID","SHORTNAME","FACEVALUE","FACEUNIT","BONDTYPE","COUPON_DETAILS"],
            "data": [
              ["SU26238RMFS4","ОФЗ 26238",1000,"SUR","Облигация с фиксированным (известным) купоном","Фиксированный с известными купонами"],
              ["RU000A10A1","Флоатер 1",1000,"SUR","Облигация с плавающим купоном","Ключевая ставка"],
              ["RU000A10A2","Аморт 1",1000,"SUR","Амортизируемая облигация",null],
              ["RU000A10A3","Без доходности",1000,"SUR",null,null],
              ["RU000A10A4","СбКИБ1Р286",1000,"SUR",null,null]
            ]
          },
          "marketdata_yields": {
            "columns": ["SECID","EFFECTIVEYIELD","DURATION","GSPREADBP","YIELDDATETYPE"],
            "data": [
              ["SU26238RMFS4",16.9,2650,12,"MATDATE"],
              ["SU26238RMFS4",17.5,2600,40,"MATDATE"],
              ["RU000A10A1",18.25,30,-150,"OFFER"],
              ["RU000A10A3",0,0,null,"MATDATE"],
              ["RU000A10A4",18246350,3,1824633643,"MATDATE"]
            ]
          }
        }
        """)
        let parsed = Dictionary(uniqueKeysWithValues: MoexBondParsing.parseBonds(document).map { ($0.symbol, $0) })
        let ofz = try #require(parsed["SU26238RMFS4"])
        #expect(ofz.yieldPercent == Decimal(string: "16.9"))   // the first board's row wins
        #expect(ofz.durationDays == 2650)
        #expect(ofz.spreadBp == 12)
        #expect(!ofz.yieldToOffer)
        #expect(ofz.couponType == .fixed)
        #expect(ofz.isAmortizing == false)
        let floater = try #require(parsed["RU000A10A1"])
        #expect(floater.yieldToOffer)
        #expect(floater.spreadBp == -150)
        #expect(floater.couponType == .floating)
        let amortizing = try #require(parsed["RU000A10A2"])
        #expect(amortizing.isAmortizing == true)
        #expect(amortizing.yieldPercent == nil)                 // no yields row at all
        let unquoted = try #require(parsed["RU000A10A3"])
        #expect(unquoted.yieldPercent == nil)                   // ISS's 0 means "not quoted"
        #expect(unquoted.durationDays == nil)
        #expect(unquoted.isAmortizing == nil)
        let absurd = try #require(parsed["RU000A10A4"])
        #expect(absurd.yieldPercent == nil)                     // millions of percent are noise
        #expect(absurd.spreadBp == nil)
        #expect(absurd.durationDays == 3)
    }

    @Test("The coupon type reads the details, then the bond type")
    func couponType() {
        #expect(MoexBondParsing.couponType(details: "Ставка RUONIA", bondType: nil) == .floating)
        #expect(MoexBondParsing.couponType(details: "Срочная ставка RUONIA 3m", bondType: nil) == .floating)
        #expect(MoexBondParsing.couponType(details: "Индекс RUONIA", bondType: nil) == .floating)
        #expect(MoexBondParsing.couponType(details: "ИПЦ", bondType: nil) == .indexed)
        #expect(MoexBondParsing.couponType(details: "Фиксированный с неизвестными купонами", bondType: nil) == .fixed)
        #expect(MoexBondParsing.couponType(details: nil, bondType: "Линкер/облигация с индексируемым номиналом") == .indexed)
        #expect(MoexBondParsing.couponType(details: nil, bondType: "Облигация с плавающим купоном") == .floating)
        #expect(MoexBondParsing.couponType(details: nil, bondType: "Структурная облигация") == nil)
        #expect(MoexBondParsing.couponType(details: nil, bondType: nil) == nil)
    }

    @Test("Issuers come from the securities search")
    func issuers() throws {
        let document = try decode("""
        {
          "securities": {
            "columns": ["secid","emitent_id","emitent_title"],
            "data": [
              ["RU000A1066J2",1122,"Публичное акционерное общество \\"ТГК-14\\""],
              ["RU000A1066J3",null,"Без id"],
              ["RU000A1066J4",5,"  "]
            ]
          }
        }
        """)
        let issuers = MoexBondParsing.parseIssuers(document)
        #expect(issuers["RU000A1066J2"] == BondIssuer(id: "1122", name: "Публичное акционерное общество \"ТГК-14\""))
        #expect(issuers.count == 1)
    }

    @Test("The yield curve is the year-yields block, ascending")
    func curve() throws {
        let document = try decode("""
        {
          "yearyields": {
            "columns": ["tradedate","tradetime","period","value"],
            "data": [
              ["2026-12-04","18:54:59",1.0,14.4624],
              ["2026-12-04","18:54:59",0.25,13.8054],
              ["2026-12-04","18:54:59",10.0,17.1563]
            ]
          }
        }
        """)
        let curve = try #require(MoexBondParsing.parseYieldCurve(document))
        #expect(curve.points.map(\.years) == [0.25, 1, 10])
        #expect(abs(curve.points[0].yieldPercent - 13.8054) < 1e-9)
        #expect(curve.date == "2026-12-04")
        #expect(MoexBondParsing.parseYieldCurve(try decode("{}")) == nil)
    }
}
