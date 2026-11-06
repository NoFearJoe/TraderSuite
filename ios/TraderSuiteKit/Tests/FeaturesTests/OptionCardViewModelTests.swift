import Testing
import Foundation
import Core
import ExchangeKit
@testable import Features

private func d(_ s: String) -> Decimal { Decimal(string: s)! }

@MainActor
@Suite("OptionCardViewModel")
struct OptionCardViewModelTests {
    /// Fixed clock; the option expires exactly 30 days later.
    let now = Date(timeIntervalSince1970: 1_780_000_000)
    var expiration: Date { now.addingTimeInterval(30 * 86_400) }

    func makeModel(
        type: OptionType = .call,
        strike: Decimal = 90_000,
        minStep: Decimal = 1,
        stepPrice: Decimal = 1,
        marginBuy: Decimal? = d("5000"),
        marginSell: Decimal? = d("12000"),
        expiration: Date? = nil
    ) -> OptionCardViewModel {
        OptionCardViewModel(
            option: sampleOption(
                type: type,
                strike: strike,
                expiration: expiration ?? self.expiration,
                minStep: minStep,
                stepPrice: stepPrice,
                marginBuy: marginBuy,
                marginSell: marginSell
            ),
            exchange: .moex,
            now: { now }
        )
    }

    @Test("Days to expiry and point value derive from the spec")
    func basics() {
        let model = makeModel(minStep: d("0.5"), stepPrice: 1)
        #expect(model.daysToExpiry == 30)
        #expect(model.isExpired == false)
        #expect(model.pointValue == 2)   // 1 point = stepPrice / minStep money
    }

    @Test("IV solved from a Black-76 premium reproduces the input volatility")
    func impliedVolRoundTrip() throws {
        let premium = try Black76.price(
            type: .call, futures: 90_000, strike: 90_000,
            timeToExpiryYears: Decimal(30) / 365, volatility: d("0.25")
        )
        let model = makeModel()
        model.futuresPriceText = "90000"
        model.premiumText = NSDecimalNumber(decimal: premium).stringValue

        guard case .value(let output) = model.analysis else {
            Issue.record("expected a model output")
            return
        }
        #expect(abs(output.impliedVol - d("0.25")) < d("0.001"))
        // ATM call: delta just above 0.5.
        #expect(output.greeks.delta > d("0.5") && output.greeks.delta < d("0.6"))
        #expect(output.breakeven == 90_000 + premium)
        #expect(output.premiumMoney == premium)   // pointValue is 1 here
    }

    @Test("A premium outside no-arbitrage bounds is reported, not crashed on")
    func premiumBounds() {
        let model = makeModel()
        model.futuresPriceText = "90000"
        model.premiumText = "91000"   // above the discounted futures price
        guard case .invalid = model.analysis else {
            Issue.record("expected an invalid outcome")
            return
        }
    }

    @Test("An expired option blocks the model outputs")
    func expired() {
        let model = makeModel(expiration: now.addingTimeInterval(-86_400))
        #expect(model.isExpired)
        model.futuresPriceText = "90000"
        model.premiumText = "500"
        guard case .invalid = model.analysis else {
            Issue.record("expected an invalid outcome")
            return
        }
    }

    @Test("What-if with all days elapsed equals the expiration payoff")
    func whatIfAtExpiry() {
        let model = makeModel()
        model.futuresPriceText = "90000"
        model.premiumText = "800"
        model.whatIfFuturesText = "92000"
        model.whatIfDaysText = "30"

        guard case .value(let output) = model.whatIf else {
            Issue.record("expected a what-if output")
            return
        }
        #expect(output.remainingDays == 0)
        #expect(output.profitPoints == 1200)   // (92000 − 90000) − 800
        #expect(output.profitMoney == 1200)

        model.direction = .short
        guard case .value(let short) = model.whatIf else {
            Issue.record("expected a what-if output")
            return
        }
        #expect(short.profitPoints == -1200)
    }

    @Test("What-if before expiry reprices the leg with Black-76")
    func whatIfBeforeExpiry() throws {
        // Buy at the 30-day model price; 10 days pass, futures and vol unchanged:
        // the P/L is exactly the 20-day value minus the paid premium (theta decay).
        let paid = try Black76.price(
            type: .call, futures: 90_000, strike: 90_000,
            timeToExpiryYears: Decimal(30) / 365, volatility: d("0.25")
        )
        let valueLater = try Black76.price(
            type: .call, futures: 90_000, strike: 90_000,
            timeToExpiryYears: Decimal(20) / 365, volatility: d("0.25")
        )
        let model = makeModel()
        model.futuresPriceText = "90000"
        model.premiumText = NSDecimalNumber(decimal: paid).stringValue
        model.whatIfFuturesText = "90000"
        model.whatIfDaysText = "10"
        model.whatIfVolText = "25"

        guard case .value(let output) = model.whatIf else {
            Issue.record("expected a what-if output")
            return
        }
        #expect(output.remainingDays == 20)
        #expect(abs(output.profitPoints - (valueLater - paid)) < 1)
        #expect(output.profitPoints < 0)   // pure time decay
    }

    @Test("Long sizing risks the whole premium plus round-trip commission")
    func sizingLong() {
        let model = makeModel()
        model.futuresPriceText = "90000"
        model.premiumText = "800"
        model.riskChoice = .preset(1)

        guard case .value(let output) = model.sizing(depositBalance: 100_000) else {
            Issue.record("expected a sizing output")
            return
        }
        // risk 1000 / (800 premium + 5 fees) = 1 contract; margin cap 20.
        #expect(output.result.recommendedLots == 1)
        #expect(output.result.limitedByMargin == false)
        #expect(output.totalMargin == 5000)
    }

    @Test("Short sizing risks to the premium stop and requires seller margin")
    func sizingShort() {
        let model = makeModel()
        model.futuresPriceText = "90000"
        model.premiumText = "800"
        model.direction = .short
        model.riskChoice = .preset(1)

        // No stop yet — the calculator asks for one.
        guard case .invalid = model.sizing(depositBalance: 100_000) else {
            Issue.record("expected an invalid outcome without a stop")
            return
        }

        model.stopPremiumText = "1200"
        guard case .value(let output) = model.sizing(depositBalance: 100_000) else {
            Issue.record("expected a sizing output")
            return
        }
        // risk 1000 / (400 adverse + 5 fees) = 2; margin cap 100000/12000 = 8.
        #expect(output.result.recommendedLots == 2)
        #expect(output.totalMargin == 24_000)

        // A stop below the received premium is on the wrong side.
        model.stopPremiumText = "700"
        guard case .invalid = model.sizing(depositBalance: 100_000) else {
            Issue.record("expected an invalid outcome for a wrong-side stop")
            return
        }
    }

    @Test("Short sizing is unavailable when the exchange gave no seller margin")
    func sizingShortNoMargin() {
        let model = makeModel(marginSell: nil)
        model.futuresPriceText = "90000"
        model.premiumText = "800"
        model.direction = .short
        model.stopPremiumText = "1200"
        guard case .invalid = model.sizing(depositBalance: 100_000) else {
            Issue.record("expected an invalid outcome")
            return
        }
    }

    @Test("The futures price autofills only while the field is empty")
    func autoFillFuturesPrice() async {
        let provider = FakeOptionAdapter(underlyingPrices: ["SiU6": d("78104")])

        let empty = makeModel()
        await empty.autoFillFuturesPrice(using: provider)
        #expect(empty.futuresPriceText == "78104")

        let typed = makeModel()
        typed.futuresPriceText = "90000"
        await typed.autoFillFuturesPrice(using: provider)
        #expect(typed.futuresPriceText == "90000")   // manual input wins

        let noQuote = makeModel()
        await noQuote.autoFillFuturesPrice(using: FakeOptionAdapter())
        #expect(noQuote.futuresPriceText.isEmpty)

        let failing = makeModel()
        await failing.autoFillFuturesPrice(using: FakeOptionAdapter(shouldThrow: true))
        #expect(failing.futuresPriceText.isEmpty)    // errors stay silent
    }

    @Test("A Cboe expiration reads on its own day in winter, not Moscow's next one")
    func cboeWinterExpiration() throws {
        let newYork = try #require(TimeZone(identifier: "America/New_York"))
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = newYork
        let expiration = try #require(calendar.date(from: DateComponents(year: 2026, month: 11, day: 6, hour: 16)))
        let current = try #require(calendar.date(from: DateComponents(year: 2026, month: 11, day: 4, hour: 12)))
        let model = OptionCardViewModel(
            option: sampleOption(expiration: expiration),
            exchange: .cme,
            now: { current }
        )
        #expect(model.daysToExpiry == 2)   // 3 if read in Moscow
    }

    @Test("A fetched quote isn't drafted; a typed price is")
    func autofilledPriceNotDrafted() async {
        let provider = FakeOptionAdapter(underlyingPrices: ["SiU6": d("78104")])
        let model = makeModel()
        await model.autoFillFuturesPrice(using: provider)
        #expect(model.futuresPriceText == "78104")
        #expect(model.draft.futuresPriceText.isEmpty)
        #expect(model.draft.isEmpty)

        model.futuresPriceText = "78200"
        #expect(model.draft.futuresPriceText == "78200")
    }

    @Test("Drafts round-trip; a chain-typed futures price wins over the draft")
    func draftRoundTrip() {
        let model = makeModel()
        model.direction = .short
        model.futuresPriceText = "90000"
        model.premiumText = "800"
        model.stopPremiumText = "1200"
        model.whatIfFuturesText = "92000"
        #expect(model.draft.isEmpty == false)

        let restored = makeModel()
        restored.apply(model.draft)
        #expect(restored.direction == .short)
        #expect(restored.futuresPriceText == "90000")
        #expect(restored.premiumText == "800")
        #expect(restored.stopPremiumText == "1200")
        #expect(restored.whatIfFuturesText == "92000")

        let prefilled = makeModel()
        prefilled.futuresPriceText = "91500"   // typed on the chain screen
        prefilled.apply(model.draft, keepingFuturesPrice: true)
        #expect(prefilled.futuresPriceText == "91500")
        #expect(prefilled.premiumText == "800")

        #expect(makeModel().draft.isEmpty)
    }
}
