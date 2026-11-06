import Testing
import Foundation
import Core
import ExchangeKit
@testable import Features

private func d(_ s: String) -> Decimal { Decimal(string: s)! }

/// Test double: a MOEX-like adapter with a fixed options board.
struct FakeOptionAdapter: ExchangeAdapter, OptionChainProviding {
    var exchangeID: ExchangeID = .moex
    var board: [OptionSummary] = []
    var underlyingPrices: [String: Decimal] = [:]
    var shouldThrow = false
    /// Simulates a slow feed (race-condition tests).
    var underlyingsDelayNanoseconds: UInt64 = 0

    func fetchInstruments() async throws -> [InstrumentSummary] { [] }
    func fetchSpec(symbol: String) async throws -> ContractSpec {
        throw ExchangeError.instrumentNotFound(symbol)
    }
    func resolveFrontContract(family: String) async throws -> ContractSpec {
        throw ExchangeError.instrumentNotFound(family)
    }
    func fetchOptionUnderlyings() async throws -> [OptionUnderlying] {
        if underlyingsDelayNanoseconds > 0 {
            try await Task.sleep(nanoseconds: underlyingsDelayNanoseconds)
        }
        if shouldThrow { throw ExchangeError.decoding("boom") }
        // Mirrors the MOEX adapter's grouping (that logic is unit-tested in
        // ExchangeKitTests; the fixed clock keeps "nearest" deterministic).
        let now = Date(timeIntervalSince1970: 1_780_000_000)
        return Dictionary(grouping: board, by: \.underlyingFamily)
            .map { family, options in
                let expirations = Set(options.compactMap(\.expiration))
                return OptionUnderlying(
                    family: family,
                    displayName: family,
                    optionCount: options.count,
                    expirationCount: expirations.count,
                    nearestExpiration: expirations.filter { $0 >= now }.min()
                )
            }
            .sorted { ($0.optionCount ?? 0, $1.family) > (($1.optionCount ?? 0), $0.family) }
    }
    func fetchOptionChain(underlyingAsset: String) async throws -> [OptionSummary] {
        if shouldThrow { throw ExchangeError.decoding("boom") }
        return board.filter { $0.underlyingFamily == underlyingAsset }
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
        return OptionsViewModel(registry: registry)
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

        #expect(model.underlyings.map(\.family) == ["Si", "RTS"])   // more options first
        let si = model.underlyings[0]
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

        #expect(model.cachedChain(family: "Si") == nil)   // lazy until requested
        let si = await model.loadChain(family: "Si", exchange: .moex)
        #expect(si.map(\.symbol) == ["SI1"])
        #expect(model.cachedChain(family: "Si")?.map(\.symbol) == ["SI1"])
        let rts = await model.loadChain(family: "RTS", exchange: .moex)
        #expect(rts.map(\.symbol) == ["RI1"])
    }

    @Test("A failed load reports an error and a forced reload recovers")
    func errorAndRetry() async {
        let failing = FakeOptionAdapter(board: [], shouldThrow: true)
        let registry = ExchangeRegistry(adapters: [failing])
        let model = OptionsViewModel(registry: registry)

        await model.load(exchange: .moex)
        #expect(model.errorMessage != nil)
        #expect(model.underlyings.isEmpty)

        await registry.register(FakeOptionAdapter(board: [sampleOption()]))
        await model.load(exchange: .moex, force: true)
        #expect(model.errorMessage == nil)
        #expect(model.underlyings.count == 1)
    }

    @Test("A slow load for the previous exchange can't clobber the new one")
    func staleLoadDiscarded() async throws {
        let slowMoex = FakeOptionAdapter(
            board: [sampleOption()],
            underlyingsDelayNanoseconds: 100_000_000
        )
        let cme = FakeOptionAdapter(
            exchangeID: .cme,
            board: [sampleOption(symbol: "SPX1", underlyingSymbol: "_SPX", family: "_SPX")]
        )
        let registry = ExchangeRegistry(adapters: [slowMoex, cme])
        let model = OptionsViewModel(registry: registry)

        let moexLoad = Task { await model.load(exchange: .moex) }
        try await Task.sleep(nanoseconds: 20_000_000)   // let the MOEX fetch start
        await model.load(exchange: .cme)                // user switched away
        #expect(model.underlyings.map(\.family) == ["_SPX"])

        await moexLoad.value                            // the stale MOEX result lands…
        #expect(model.underlyings.map(\.family) == ["_SPX"])   // …and is discarded
        #expect(model.isLoading == false)
        #expect(model.errorMessage == nil)
    }

    @Test("Switching exchanges clears the old board while the new one loads")
    func switchClearsBoard() async throws {
        let moex = FakeOptionAdapter(board: [sampleOption()])
        let slowCME = FakeOptionAdapter(
            exchangeID: .cme,
            board: [sampleOption(symbol: "SPX1", underlyingSymbol: "_SPX", family: "_SPX")],
            underlyingsDelayNanoseconds: 100_000_000
        )
        let registry = ExchangeRegistry(adapters: [moex, slowCME])
        let model = OptionsViewModel(registry: registry)

        await model.load(exchange: .moex)
        #expect(model.underlyings.map(\.family) == ["Si"])

        let cmeLoad = Task { await model.load(exchange: .cme, force: true) }
        try await Task.sleep(nanoseconds: 20_000_000)   // mid-flight
        #expect(model.underlyings.isEmpty)              // MOEX board is gone…
        #expect(model.isLoading)                        // …and the loader shows

        await cmeLoad.value
        #expect(model.underlyings.map(\.family) == ["_SPX"])
        #expect(model.isLoading == false)
    }

    @Test("An exchange without options reports the unsupported message")
    func unsupportedExchange() async {
        let registry = ExchangeRegistry(adapters: [])
        let model = OptionsViewModel(registry: registry)
        await model.load(exchange: .moex)
        #expect(model.errorMessage != nil)
    }
}

@Suite("OptionsRegionPolicy")
struct OptionsRegionPolicyTests {
    @Test("RU keeps MOEX, everyone else starts on the US board")
    func defaults() {
        #expect(OptionsRegionPolicy.defaultExchange(region: "RU") == .moex)
        #expect(OptionsRegionPolicy.defaultExchange(region: "US") == .cme)
        #expect(OptionsRegionPolicy.defaultExchange(region: "DE") == .cme)
        #expect(OptionsRegionPolicy.defaultExchange(region: "") == .cme)
    }

    @Test("Only regions with no home options market get the notice")
    func notice() {
        #expect(!OptionsRegionPolicy.showsUnsupportedRegionNotice(region: "RU"))
        #expect(!OptionsRegionPolicy.showsUnsupportedRegionNotice(region: "US"))
        #expect(OptionsRegionPolicy.showsUnsupportedRegionNotice(region: "DE"))
        #expect(OptionsRegionPolicy.showsUnsupportedRegionNotice(region: ""))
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

    @Test("Only a typed price travels to the card, not a fetched quote")
    func typedPriceOnly() async {
        let model = makeModel([sampleOption(expiration: near)])
        await model.autoFillFuturesPrice(using: FakeOptionAdapter(underlyingPrices: ["SiU6": Decimal(78_104)]))
        #expect(model.typedFuturesPriceText.isEmpty)
        model.futuresPriceText = "78200"
        #expect(model.typedFuturesPriceText == "78200")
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
