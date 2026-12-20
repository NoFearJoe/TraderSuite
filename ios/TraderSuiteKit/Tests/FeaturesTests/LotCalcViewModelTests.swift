import Testing
import Foundation
import Core
@testable import Features

@MainActor
@Suite("LotCalcViewModel")
struct LotCalcViewModelTests {
    private func spec(margin: Decimal = 5000) -> ContractSpec {
        ContractSpec(symbol: "X", minStep: 1, stepPrice: 1, initialMargin: margin, exchangeFeePerSide: 0)
    }

    @Test("Sizes a long trade, capped by margin")
    func sizesLong() {
        let model = LotCalcViewModel()
        model.direction = .long
        model.riskChoice = .preset(2)      // 2%
        model.entryText = "100"
        model.stopText = "90"

        let result = model.outcome(depositBalance: 100_000, spec: spec()).value
        #expect(result?.lots == 20)               // min(risk 200, margin 20)
        #expect(result?.lossAtStop == 200)        // 20 lots * 10 loss/lot
        #expect(result?.margin == 100_000)        // 20 lots * 5000 ГО
        #expect(result?.positionValue == 2_000)   // 20 lots * entry 100
        #expect(result?.limitedByMargin == true)
        #expect(result?.stop == 90)
        #expect(result?.adverseTicks == 10)
    }

    @Test("Stop on the wrong side is reported")
    func wrongSide() {
        let model = LotCalcViewModel()
        model.direction = .long
        model.riskChoice = .preset(1)
        model.entryText = "100"
        model.stopText = "110"             // above entry on a long => no loss

        if case .invalid = model.outcome(depositBalance: 100_000, spec: spec()) {
            // correct — stop on the wrong side for a long
        } else {
            Issue.record("expected an invalid outcome")
        }
    }

    @Test("No prices yet => empty, no error")
    func empty() {
        let model = LotCalcViewModel()
        #expect(model.outcome(depositBalance: 100_000, spec: spec()) == .empty)
    }

    @Test("No spec yet => empty while it loads")
    func noSpec() {
        let model = LotCalcViewModel()
        model.entryText = "100"
        model.stopText = "90"
        #expect(model.outcome(depositBalance: 100_000, spec: nil) == .empty)
    }

    @Test("Risk mode: the risk the typed lots take, against the chosen budget")
    func riskMode() {
        let model = LotCalcViewModel()
        model.mode = .risk
        model.riskChoice = .preset(1)
        model.entryText = "100"
        model.stopText = "90"
        model.lotsText = "15"
        let result = model.outcome(depositBalance: 10_000, spec: spec(margin: 100)).value
        #expect(result?.lots == 15)
        #expect(result?.lossAtStop == 150)
        #expect(result?.riskShare == Decimal(string: "0.015"))
        #expect(result?.setRisk?.relation == .over)
    }

    @Test("Stop mode: the farthest stop the budget allows for the typed lots")
    func stopMode() {
        let model = LotCalcViewModel()
        model.mode = .stop
        model.direction = .short
        model.riskChoice = .preset(1)
        model.entryText = "100"
        model.lotsText = "4"
        let result = model.outcome(depositBalance: 10_000, spec: spec(margin: 100)).value
        // 100 / 4 = 25 money per lot = 25 ticks above a short entry.
        #expect(result?.stop == 125)
        #expect(result?.lossAtStop == 100)
    }

    @Test("Lots mode without lots in the risk mode asks for them")
    func riskModeNeedsLots() {
        let model = LotCalcViewModel()
        model.mode = .risk
        model.riskChoice = .preset(1)
        model.entryText = "100"
        model.stopText = "90"
        model.lotsText = "1,5"
        if case .invalid = model.outcome(depositBalance: 10_000, spec: spec()) {} else { Issue.record("expected invalid") }
    }

    @Test("The plan journals the risk the risk mode found")
    func planInRiskMode() {
        let model = LotCalcViewModel()
        model.mode = .risk
        model.riskChoice = .preset(2)
        model.entryText = "100"
        model.stopText = "90"
        model.lotsText = "5"
        let detail = InstrumentDetail(exchange: .moex, family: "Si", symbol: "SiZ6", expiration: nil, iconURLString: nil)
        let plan = model.plan(detail: detail, spec: spec(margin: 100), depositBalance: 10_000, depositID: nil)
        #expect(plan?.lots == 5)
        #expect(plan?.riskPercent == Decimal(string: "0.005"))
        #expect(plan?.plannedRisk == 50)
    }

    @Test("A deposit's default risk picks a preset, else a custom value")
    func depositRisk() {
        let model = LotCalcViewModel()
        model.applyDepositRisk(2)
        #expect(model.riskChoice == .preset(2))
        model.applyDepositRisk(Decimal(string: "1.25"))
        #expect(model.riskChoice == .custom)
        #expect(parseDecimal(model.customRiskText) == Decimal(string: "1.25"))
        model.applyDepositRisk(nil)
        #expect(model.riskChoice == .custom)
    }

    @Test("Old drafts without a mode or take-profits still decode")
    func oldDraftDecodes() throws {
        let old = #"{"isLong":false,"entryText":"100","stopText":"90","customRiskText":""}"#
        let draft = try JSONDecoder().decode(LotCalcDraft.self, from: Data(old.utf8))
        #expect(draft.mode == .lots)
        #expect(draft.isLong == false)
        #expect(draft.takeProfits.isEmpty)
        let roundTrip = try JSONDecoder().decode(LotCalcDraft.self, from: JSONEncoder().encode(LotCalcDraft(
            isLong: false, mode: .stop, entryText: "1", lotsText: "4",
            takeProfits: [TakeProfitDraft(priceText: "0,5", lotsText: "")]
        )))
        #expect(roundTrip.mode == .stop)
        #expect(roundTrip.lotsText == "4")
        #expect(roundTrip.takeProfits.count == 1)
    }
}
