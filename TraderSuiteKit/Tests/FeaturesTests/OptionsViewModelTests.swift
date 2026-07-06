import Testing
import Foundation
import Core
import ExchangeKit
@testable import Features

private func d(_ s: String) -> Decimal { Decimal(string: s)! }

/// Test double: a MOEX-like adapter with a fixed options board.
struct FakeOptionAdapter: ExchangeAdapter, OptionChainProviding {
    let exchangeID: ExchangeID = .moex
    var board: [OptionSummary] = []
    var underlyingPrices: [String: Decimal] = [:]
    var shouldThrow = false

    func fetchInstruments() async throws -> [InstrumentSummary] { [] }
    func fetchSpec(symbol: String) async throws -> ContractSpec {
        throw ExchangeError.instrumentNotFound(symbol)
    }
    func resolveFrontContract(family: String) async throws -> ContractSpec {
        throw ExchangeError.instrumentNotFound(family)
    }
    func fetchOptionBoard() async throws -> [OptionSummary] {
        if shouldThrow { throw ExchangeError.decoding("boom") }
        return board
    }
    func fetchUnderlyingPrice(symbol: String) async throws -> Decimal? {
        if shouldThrow { throw ExchangeError.decoding("boom") }
        return underlyingPrices[symbol]
    }
}

func sampleOption(
    symbol: String = "SI90000BI6",
    type: OptionType = .call,
    strike: Decimal = 90_000,
    underlyingSymbol: String = "SiU6",
    family: String = "Si",
    expiration: Date? = Date(timeIntervalSince1970: 1_790_000_000),
    minStep: Decimal = 1,
    stepPrice: Decimal = 1,
    marginBuy: Decimal? = d("5000"),
    marginSell: Decimal? = d("12000"),
    fee: Decimal = d("2.5")
) -> OptionSummary {
    OptionSummary(
        symbol: symbol,
        displayName: symbol,
        type: type,
        strike: strike,
        underlyingSymbol: underlyingSymbol,
        underlyingFamily: family,
        expiration: expiration,
        minStep: minStep,
        stepPrice: stepPrice,
        marginBuy: marginBuy,
        marginSell: marginSell,
        exchangeFeePerSide: fee,
        exerciseFee: d("2.5")
    )
}

@MainActor
@Suite("OptionsViewModel")
struct OptionsViewModelTests {
    /// Fixed "now" between exp1 and exp2, so nearest-expiration picking is stable.
    let now = Date(timeIntervalSince1970: 1_780_000_000)
    let exp1 = Date(timeIntervalSince1970: 1_770_000_000)   // in the past
    let exp2 = Date(timeIntervalSince1970: 1_790_000_000)
    let exp3 = Date(timeIntervalSince1970: 1_800_000_000)

    func makeModel(board: [OptionSummary]) -> OptionsViewModel {
        let registry = ExchangeRegistry(adapters: [FakeOptionAdapter(board: board)])
        return OptionsViewModel(registry: registry, now: { now })
    }

    @Test("Board groups by family: counts, series and nearest expiration")
    func grouping() async {
        let model = makeModel(board: [
            sampleOption(symbol: "SI1", strike: 90_000, expiration: exp2),
            sampleOption(symbol: "SI2", type: .put, strike: 90_000, expiration: exp2),
            sampleOption(symbol: "SI3", strike: 91_000, expiration: exp3),
            sampleOption(symbol: "SI0", strike: 89_000, expiration: exp1),   // expired series
            sampleOption(symbol: "RI1", family: "RTS", expiration: exp3),
        ])
        await model.load(exchange: .moex)

        #expect(model.families.map(\.family) == ["Si", "RTS"])   // more options first
        let si = model.families[0]
        #expect(si.optionCount == 4)
        #expect(si.expirationCount == 3)
        #expect(si.nearestExpiration == exp2)                    // exp1 is in the past
    }

    @Test("Search matches the family code case-insensitively")
    func search() async {
        let model = makeModel(board: [
            sampleOption(),
            sampleOption(symbol: "RI1", family: "RTS"),
        ])
        await model.load(exchange: .moex)

        #expect(model.families(matching: "si").map(\.family) == ["Si"])
        #expect(model.families(matching: "rts").map(\.family) == ["RTS"])
        #expect(model.families(matching: "  ").count == 2)
        #expect(model.families(matching: "xyz").isEmpty)
    }

    @Test("Chain slices the cached board by family")
    func chainSlices() async {
        let model = makeModel(board: [
            sampleOption(symbol: "SI1"),
            sampleOption(symbol: "RI1", family: "RTS"),
        ])
        await model.load(exchange: .moex)

        #expect(model.chain(family: "Si").map(\.symbol) == ["SI1"])
        #expect(model.chain(family: "RTS").map(\.symbol) == ["RI1"])
    }

    @Test("A failed load reports an error and a forced reload recovers")
    func errorAndRetry() async {
        let failing = FakeOptionAdapter(board: [], shouldThrow: true)
        let registry = ExchangeRegistry(adapters: [failing])
        let model = OptionsViewModel(registry: registry, now: { now })

        await model.load(exchange: .moex)
        #expect(model.errorMessage != nil)
        #expect(model.board.isEmpty)

        await registry.register(FakeOptionAdapter(board: [sampleOption()]))
        await model.load(exchange: .moex, force: true)
        #expect(model.errorMessage == nil)
        #expect(model.families.count == 1)
    }

    @Test("An exchange without options reports the unsupported message")
    func unsupportedExchange() async {
        let registry = ExchangeRegistry(adapters: [])
        let model = OptionsViewModel(registry: registry, now: { now })
        await model.load(exchange: .moex)
        #expect(model.errorMessage != nil)
    }
}

@MainActor
@Suite("OptionChainViewModel")
struct OptionChainViewModelTests {
    let now = Date(timeIntervalSince1970: 1_780_000_000)
    let past = Date(timeIntervalSince1970: 1_770_000_000)
    let near = Date(timeIntervalSince1970: 1_790_000_000)
    let far = Date(timeIntervalSince1970: 1_800_000_000)

    func makeModel(_ chain: [OptionSummary]) -> OptionChainViewModel {
        OptionChainViewModel(family: "Si", exchange: .moex, chain: chain, now: now)
    }

    @Test("Expirations are unique, sorted; the nearest live series is preselected")
    func expirations() {
        let model = makeModel([
            sampleOption(symbol: "A", expiration: far),
            sampleOption(symbol: "B", expiration: past),
            sampleOption(symbol: "C", expiration: near),
            sampleOption(symbol: "D", type: .put, expiration: near),
        ])
        #expect(model.expirations == [past, near, far])
        #expect(model.selectedExpiration == near)
    }

    @Test("Rows pair call and put per strike, ascending")
    func rows() {
        let model = makeModel([
            sampleOption(symbol: "C91", strike: 91_000, expiration: near),
            sampleOption(symbol: "C90", strike: 90_000, expiration: near),
            sampleOption(symbol: "P90", type: .put, strike: 90_000, expiration: near),
            sampleOption(symbol: "OTHER", strike: 95_000, expiration: far),  // other series
        ])
        let rows = model.rows
        #expect(rows.map(\.strike) == [90_000, 91_000])
        #expect(rows[0].call?.symbol == "C90")
        #expect(rows[0].put?.symbol == "P90")
        #expect(rows[1].call?.symbol == "C91")
        #expect(rows[1].put == nil)
        #expect(model.underlyingSymbol == "SiU6")
    }

    @Test("The chain autofills the series' underlying price into an empty field only")
    func autoFillFuturesPrice() async {
        let provider = FakeOptionAdapter(underlyingPrices: ["SiU6": Decimal(78_104)])

        let empty = makeModel([sampleOption(expiration: near)])
        await empty.autoFillFuturesPrice(using: provider)
        #expect(empty.futuresPriceText == "78104")

        let typed = makeModel([sampleOption(expiration: near)])
        typed.futuresPriceText = "90000"
        await typed.autoFillFuturesPrice(using: provider)
        #expect(typed.futuresPriceText == "90000")   // manual input wins

        let noQuote = makeModel([sampleOption(expiration: near)])
        await noQuote.autoFillFuturesPrice(using: FakeOptionAdapter())
        #expect(noQuote.futuresPriceText.isEmpty)
    }

    @Test("The ATM strike is the one nearest to the typed futures price")
    func atm() {
        let model = makeModel([
            sampleOption(symbol: "C90", strike: 90_000, expiration: near),
            sampleOption(symbol: "C91", strike: 91_000, expiration: near),
            sampleOption(symbol: "C92", strike: 92_000, expiration: near),
        ])
        #expect(model.atmStrike == nil)                      // no price typed
        model.futuresPriceText = "90 400"
        #expect(model.atmStrike == 90_000)
        model.futuresPriceText = "91 700"
        #expect(model.atmStrike == 92_000)
    }
}
