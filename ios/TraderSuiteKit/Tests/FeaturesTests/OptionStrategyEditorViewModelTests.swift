import Testing
import Foundation
import SwiftData
import Core
import ExchangeKit
import Persistence
@testable import Features

private func d(_ s: String) -> Decimal { Decimal(string: s)! }

@MainActor
@Suite("OptionStrategyEditorViewModel")
struct OptionStrategyEditorViewModelTests {
    let container: ModelContainer
    let store: OptionStrategyStore
    /// Fixed clock; the near series expires exactly 30 days later.
    let now = Date(timeIntervalSince1970: 1_787_408_000)
    var near: Date { now.addingTimeInterval(30 * 86_400) }
    var far: Date { now.addingTimeInterval(120 * 86_400) }
    var past: Date { now.addingTimeInterval(-86_400) }

    init() throws {
        container = try PersistenceContainer.make(inMemory: true)
        store = OptionStrategyStore(context: container.mainContext)
    }

    /// Calls and puts on strikes 88k–92k in the near series, one far strike,
    /// and one already-expired strike that must not be offered.
    var chain: [OptionSummary] {
        var options: [OptionSummary] = []
        for strike in [88_000, 89_000, 90_000, 91_000, 92_000] {
            for type in [OptionType.call, .put] {
                options.append(sampleOption(
                    symbol: "SI\(strike)\(type == .call ? "C" : "P")",
                    type: type,
                    strike: Decimal(strike),
                    expiration: near
                ))
            }
        }
        options.append(sampleOption(symbol: "FARC", strike: 90_000, expiration: far))
        options.append(sampleOption(symbol: "OLDC", strike: 90_000, expiration: past))
        return options
    }

    func makeModel(chain: [OptionSummary]? = nil) throws -> OptionStrategyEditorViewModel {
        let entity = try store.create(
            exchangeIDRaw: "moex", underlyingFamily: "Si", name: "Тест"
        )
        return OptionStrategyEditorViewModel(
            entity: entity, store: store, chain: chain ?? self.chain, now: { now }
        )
    }

    private func callSummary(_ strike: Int, type: OptionType = .call) -> OptionSummary {
        chain.first { $0.strike == Decimal(strike) && $0.type == type && $0.expiration == near }!
    }

    @Test("Adding a leg locks the series and snapshots the point value")
    func seriesLock() throws {
        let model = try makeModel()
        #expect(model.candidateSeries == [near, far])   // the expired series is hidden

        model.addLeg(from: callSummary(90_000), isLong: true)
        #expect(model.expiration == near)
        #expect(model.candidateSeries == [near])        // locked
        #expect(model.pointValue == 1)
        #expect(model.daysToExpiry == 30)

        model.removeLegs(at: IndexSet(integer: 0))
        #expect(model.expiration == nil)                // released
        #expect(model.candidateSeries == [near, far])
    }

    @Test("A bull spread computes the exact expiration payoff")
    func bullSpreadPayoff() throws {
        let model = try makeModel()
        model.addLeg(from: callSummary(90_000), isLong: true)
        model.addLeg(from: callSummary(91_000), isLong: false)
        #expect(model.unpricedLegCount == 2)
        #expect(model.analysis == nil)                  // premiums not typed yet

        var long = model.legs[0];  long.premiumText = "800"
        var short = model.legs[1]; short.premiumText = "400"
        model.updateLeg(long)
        model.updateLeg(short)
        #expect(model.unpricedLegCount == 0)

        let analysis = try #require(model.analysis)
        #expect(analysis.breakevens == [90_400])        // strike + net debit
        #expect(analysis.maxProfit == .amount(600))     // spread width − debit
        #expect(analysis.maxLoss == .amount(-400))      // the net debit
        #expect(!analysis.profile.isEmpty)
    }

    @Test("A naked short call reports an unlimited loss")
    func unlimitedLoss() throws {
        let model = try makeModel()
        model.addLeg(from: callSummary(90_000), isLong: false)
        var leg = model.legs[0]; leg.premiumText = "500"
        model.updateLeg(leg)

        let analysis = try #require(model.analysis)
        #expect(analysis.maxLoss == .unlimited)
        #expect(analysis.maxProfit == .amount(500))
    }

    @Test("The chart reaches the true extreme at a strike")
    func chartReachesTheStrike() throws {
        let model = try makeModel()
        model.futuresPriceText = "90123"
        model.addLeg(from: callSummary(90_000), isLong: true)
        model.addLeg(from: callSummary(90_000, type: .put), isLong: true)
        var call = model.legs[0]; call.premiumText = "900"
        var put = model.legs[1];  put.premiumText = "800"
        model.updateLeg(call)
        model.updateLeg(put)

        let analysis = try #require(model.analysis)
        #expect(analysis.maxLoss == .amount(-1_700))
        #expect(analysis.profile.map(\.profit).min() == -1_700)
        let prices = analysis.profile.map(\.underlying)
        #expect(prices == prices.sorted())
        #expect(Set(prices).count == prices.count)
    }

    @Test("The straddle template seeds two ATM legs; no futures price — no template")
    func straddleTemplate() throws {
        let model = try makeModel()
        #expect(model.applyTemplate(.straddle) == false)   // price not typed

        model.futuresPriceText = "90 200"
        #expect(model.applyTemplate(.straddle))
        #expect(model.legs.count == 2)
        #expect(model.legs.allSatisfy { $0.strikeText == "90000" && $0.isLong })
        #expect(Set(model.legs.map(\.kind)) == [.call, .put])
        #expect(model.expiration == near)                  // nearest live series
    }

    @Test("The iron condor clamps to the strike grid edges")
    func ironCondorClamped() throws {
        let model = try makeModel()
        model.futuresPriceText = "88 100"                  // ATM at the low edge
        #expect(model.applyTemplate(.ironCondor))
        #expect(model.legs.count == 4)
        // Offsets −2/−1 both clamp to the lowest strike.
        #expect(model.legs[0].strikeText == "88000")
        #expect(model.legs[1].strikeText == "88000")
    }

    @Test("What-if with all days elapsed equals the expiration payoff")
    func whatIfAtExpiry() throws {
        let model = try makeModel()
        model.addLeg(from: callSummary(90_000), isLong: true)
        model.addLeg(from: callSummary(91_000), isLong: false)
        var long = model.legs[0];  long.premiumText = "800"
        var short = model.legs[1]; short.premiumText = "400"
        model.updateLeg(long)
        model.updateLeg(short)

        model.whatIfFuturesText = "92000"
        model.whatIfDaysText = "30"
        guard case .value(let output) = model.whatIf else {
            Issue.record("expected a what-if output")
            return
        }
        #expect(output.remainingDays == 0)
        #expect(output.profitPoints == 600)                // capped spread profit
        #expect(output.profitMoney == 600)

        // Before expiry the volatility becomes mandatory.
        model.whatIfDaysText = "10"
        guard case .invalid = model.whatIf else {
            Issue.record("expected an invalid outcome without a volatility")
            return
        }
        model.whatIfVolText = "25"
        guard case .value = model.whatIf else {
            Issue.record("expected a what-if output with a volatility")
            return
        }
    }

    @Test("A fetched quote isn't saved with the strategy; a typed price is")
    func autofilledPriceNotSaved() async throws {
        let model = try makeModel()
        await model.autoFillFuturesPrice(using: FakeOptionAdapter(underlyingPrices: ["SiU6": d("78104")]))
        #expect(model.futuresPriceText == "78104")
        model.persist()
        #expect(model.entity.decodedPayload().futuresPriceText.isEmpty)

        model.futuresPriceText = "78200"
        model.persist()
        #expect(model.entity.decodedPayload().futuresPriceText == "78200")
    }

    @Test("Edits persist into the entity payload and restore in a fresh editor")
    func persistenceRoundTrip() throws {
        let model = try makeModel()
        model.futuresPriceText = "90100"
        model.addLeg(from: callSummary(90_000), isLong: true)
        var leg = model.legs[0]; leg.premiumText = "800"; leg.quantity = 3
        model.updateLeg(leg)
        model.rename(to: "Спред")

        let restored = OptionStrategyEditorViewModel(
            entity: model.entity, store: store, chain: chain, now: { now }
        )
        #expect(restored.name == "Спред")
        #expect(restored.entity.name == "Спред")
        #expect(restored.legs == model.legs)
        #expect(restored.expiration == near)
        #expect(restored.futuresPriceText == "90100")
        #expect(restored.legs[0].quantity == 3)
    }
}

@MainActor
@Suite("OptionStrategyListViewModel")
struct OptionStrategyListViewModelTests {
    let container: ModelContainer
    let store: OptionStrategyStore

    init() throws {
        container = try PersistenceContainer.make(inMemory: true)
        store = OptionStrategyStore(context: container.mainContext)
    }

    @Test("Deleting keeps the list on its exchange")
    func deleteStaysOnExchange() throws {
        _ = try store.create(exchangeIDRaw: "moex", underlyingFamily: "Si", name: "Московская")
        let model = OptionStrategyListViewModel(store: store)
        model.reload(exchange: .cme)
        let first = try #require(model.create(name: "A", family: "_SPX"))
        _ = model.create(name: "B", family: "_SPX")
        #expect(first.exchangeIDRaw == "cme")
        model.delete(first)
        #expect(model.strategies.map(\.name) == ["B"])
    }

    @Test("Create falls back to the family name, lists and deletes")
    func createAndDelete() throws {
        let model = OptionStrategyListViewModel(store: store)
        #expect(model.strategies.isEmpty)

        // "ZZZZ" has no artwork title, so the display-name fallback is the code.
        let unnamed = model.create(name: "  ", family: "ZZZZ")
        #expect(unnamed?.name == "ZZZZ")

        let named = model.create(name: "Кондор", family: "Si")
        #expect(named?.name == "Кондор")
        #expect(model.strategies.count == 2)
        #expect(model.legCount(named!) == 0)

        model.delete(named!)
        #expect(model.strategies.map(\.name) == ["ZZZZ"])
    }
}
