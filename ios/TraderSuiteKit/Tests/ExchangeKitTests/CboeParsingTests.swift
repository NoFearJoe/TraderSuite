import Testing
import Foundation
@testable import ExchangeKit

@Suite("Cboe option parsing")
struct CboeParsingTests {

    @Test("OCC symbols parse from the end — the root's length varies")
    func occParsing() throws {
        let spx = try #require(CboeParsing.parseOCC("SPX260717C04575000"))
        #expect(spx.root == "SPX")
        #expect(spx.type == .call)
        #expect(spx.strike == 4575)
        var components = CboeParsing.calendar.dateComponents(
            [.year, .month, .day], from: spx.expiration
        )
        #expect((components.year, components.month, components.day) == (2026, 7, 17))

        // Weekly root + fractional strike (SPXW, put, 200.500).
        let weekly = try #require(CboeParsing.parseOCC("SPXW261218P00200500"))
        #expect(weekly.root == "SPXW")
        #expect(weekly.type == .put)
        #expect(weekly.strike == Decimal(string: "200.5"))
        components = CboeParsing.calendar.dateComponents(
            [.year, .month, .day], from: weekly.expiration
        )
        #expect((components.year, components.month, components.day) == (2026, 12, 18))

        #expect(CboeParsing.parseOCC("GARBAGE") == nil)
        #expect(CboeParsing.parseOCC("SPX260717X04575000") == nil)   // bad type
    }

    @Test("A chain document maps to premium-style summaries with a 100× point value")
    func chainMapping() {
        let document = CboeChainDocument(data: .init(
            options: [
                CboeOptionRow(option: "SPX260717C04575000", bid: 2917.6, ask: 2925.3, last_trade_price: 0),
                CboeOptionRow(option: "SPX260717P04575000", bid: 0, ask: 0, last_trade_price: 1.35),
                CboeOptionRow(option: "BROKEN", bid: 1, ask: 2, last_trade_price: nil),
            ],
            current_price: 7503.85
        ))
        let summaries = CboeParsing.summaries(underlying: "_SPX", document: document)
        #expect(summaries.count == 2)   // the unparseable row drops

        let call = summaries[0]
        #expect(call.underlyingFamily == "_SPX")
        #expect(call.underlyingSymbol == "_SPX")
        #expect(call.displayName == "SPX 4575 C · 2026-07-17")
        // minStep 0.01 / stepPrice 1 -> point value (stepPrice/minStep) = 100.
        #expect(call.stepPrice / call.minStep == 100)
        #expect(call.marginBuy == nil)   // premium-style: no margins
        #expect(call.marginSell == nil)
        // Reference premium = bid/ask mid.
        #expect(call.referencePremium == Decimal(string: "2921.45"))

        // No bid/ask -> falls back to the last trade.
        #expect(summaries[1].referencePremium == Decimal(string: "1.35"))
    }

    @Test("The curated board is non-empty and index symbols keep the feed prefix")
    func curatedBoard() {
        let board = CboeParsing.curatedUnderlyings
        #expect(!board.isEmpty)
        #expect(board.first?.family == "_SPX")
        #expect(board.allSatisfy { $0.optionCount == nil })   // counts load with the chain
    }
}

@Suite("MOEX option board grouping")
struct MoexOptionGroupingTests {
    private let now = Date(timeIntervalSince1970: 1_780_000_000)
    private let past = Date(timeIntervalSince1970: 1_770_000_000)
    private let near = Date(timeIntervalSince1970: 1_790_000_000)
    private let far = Date(timeIntervalSince1970: 1_800_000_000)

    private func option(_ symbol: String, family: String, expiration: Date) -> OptionSummary {
        OptionSummary(
            symbol: symbol, displayName: symbol, type: .call, strike: 100,
            underlyingSymbol: family, underlyingFamily: family,
            expiration: expiration, minStep: 1, stepPrice: 1,
            marginBuy: nil, marginSell: nil, exchangeFeePerSide: 0, exerciseFee: 0
        )
    }

    @Test("Families group with counts, sorted by option count, nearest live series")
    func grouping() {
        let underlyings = MoexOptionParsing.underlyings(from: [
            option("SI1", family: "Si", expiration: near),
            option("SI2", family: "Si", expiration: far),
            option("SI0", family: "Si", expiration: past),
            option("RI1", family: "RTS", expiration: far),
        ], now: now)

        #expect(underlyings.map(\.family) == ["Si", "RTS"])
        #expect(underlyings[0].optionCount == 3)
        #expect(underlyings[0].expirationCount == 3)
        #expect(underlyings[0].nearestExpiration == near)   // the past series is skipped
        #expect(underlyings[1].optionCount == 1)
    }
}
