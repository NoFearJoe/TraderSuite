import Foundation
import Observation
import Core
import Persistence

/// What the lot calculator solves for (web 2026-11-28, iOS 2026-12-20): the lots from the risk and
/// the stop (the default), the risk from the lots and the stop, or the stop from the lots and the risk.
public enum LotCalcMode: String, Codable, CaseIterable, Sendable {
    case lots
    case risk
    case stop
}

/// Drives the lot-sizing screen for one instrument. SwiftUI-free and pure so it
/// can be unit-tested: the deposit balance and contract spec are passed in by the
/// view (loaded from persistence / the exchange), the rest is user input.
@MainActor
@Observable
public final class LotCalcViewModel {
    /// Standard risk presets, in whole percent.
    public static let presetRiskPercents: [Decimal] = [1, 2, 3, 5]

    public var direction: TradeDirection = .long
    public var mode: LotCalcMode = .lots
    public var entryText: String = ""
    public var stopText: String = ""
    /// The typed lots: an input of the risk and stop modes.
    public var lotsText: String = ""
    public var riskChoice: RiskChoice = .preset(1)
    public var customRiskText: String = ""
    public var takeProfits: [TakeProfitInput] = []

    public init() {}

    /// Effective risk as a whole percent (e.g. 2 for 2%), or nil if unset/invalid.
    public var riskWholePercent: Decimal? {
        switch riskChoice {
        case .preset(let percent): return percent
        case .custom: return parseDecimal(customRiskText)
        }
    }

    // MARK: Draft persistence

    /// A snapshot of the current inputs, for saving between visits.
    var draft: LotCalcDraft {
        LotCalcDraft(
            isLong: direction == .long,
            mode: mode,
            entryText: entryText,
            stopText: stopText,
            lotsText: lotsText,
            risk: riskChoice,
            customRiskText: customRiskText,
            takeProfits: TakeProfitInput.toDrafts(takeProfits)
        )
    }

    /// Restore previously-saved inputs.
    func apply(_ draft: LotCalcDraft) {
        direction = draft.isLong ? .long : .short
        mode = draft.mode
        entryText = draft.entryText
        stopText = draft.stopText
        lotsText = draft.lotsText
        riskChoice = draft.risk
        customRiskText = draft.customRiskText
        takeProfits = TakeProfitInput.fromDrafts(draft.takeProfits)
    }

    /// Reset every input to its default; the mode stays, it is a choice of screen, not an input (the
    /// risk is re-seeded from the deposit by the view afterwards).
    func clear() {
        direction = .long
        entryText = ""
        stopText = ""
        lotsText = ""
        riskChoice = .preset(1)
        customRiskText = ""
        takeProfits = []
    }

    // MARK: Take-profits

    /// Update level `id`, or add one when nil; a level cleared of both fields is removed.
    public func commitTakeProfit(id: UUID?, priceText: String, lotsText: String) {
        takeProfits = TakeProfitInputs.commit(takeProfits, id: id, priceText: priceText, lotsText: lotsText)
    }

    public func removeTakeProfit(id: UUID) {
        takeProfits.removeAll { $0.id == id }
    }

    /// The take-profit editor's live preview of level `id` (a new one when nil).
    func takeProfitPreview(id: UUID?, priceText: String, lotsText: String, depositBalance: Decimal?, spec: ContractSpec?) -> TakeProfitInputs.Preview {
        TakeProfitInputs.preview(takeProfits, id: id, priceText: priceText, lotsText: lotsText) { levels in
            guard case .value(let result) = outcome(depositBalance: depositBalance, spec: spec, takeProfits: levels) else { return nil }
            return (result.lots, result.takeProfit)
        }
    }

    // MARK: Modes

    /// Solve for `next` instead, keeping the trade the user typed: the lots leaving the lots mode
    /// become the typed lots, but the stop the stop mode found fills the stop field only while it is
    /// EMPTY — a typed stop is never replaced (the found one uses the whole risk and would quietly move
    /// the user's stop). The risk is not carried: the risk chip holds the chosen budget.
    public func switchMode(_ next: LotCalcMode, current: LotCalcResult?) {
        guard next != mode else { return }
        if let current, mode == .lots, current.lots > 0 { lotsText = String(current.lots) }
        if let current, mode == .stop, parseDecimal(stopText) == nil {
            let plain = NSDecimalNumber(decimal: current.stop).stringValue
            stopText = entryText.contains(",") ? plain.replacingOccurrences(of: ".", with: ",") : plain
        }
        mode = next
    }

    public enum Outcome: Equatable {
        case empty                 // not enough input yet
        case invalid(String)       // a message to show
        case value(LotCalcResult)

        public var value: LotCalcResult? {
            if case .value(let result) = self { return result }
            return nil
        }
    }

    /// Compute the outcome from the current inputs plus the selected deposit balance and the loaded
    /// contract spec (`takeProfits` in place of the typed ones, for previews).
    public func outcome(depositBalance: Decimal?, spec: ContractSpec?, takeProfits levels: [TakeProfitInput]? = nil) -> Outcome {
        guard let spec else { return .empty }                 // spec still loading
        guard let depositBalance else { return .invalid(String(localized: "error_select_deposit")) }
        let whole = riskWholePercent
        // The risk mode finds the risk: the chosen one doesn't matter there.
        if mode != .risk, (whole ?? 0) <= 0 { return .invalid(String(localized: "error_enter_risk")) }
        guard let entry = parseDecimal(entryText) else { return .empty }
        let stop = mode == .stop ? nil : parseDecimal(stopText)
        if mode != .stop && stop == nil { return .empty }
        var lots: Int?
        if mode != .lots {
            let text = lotsText.trimmingCharacters(in: .whitespaces)
            if text.isEmpty { return .empty }
            guard let count = Int(text), count > 0 else { return .invalid(L("web_error_enter_lots")) }
            lots = count
        }
        let commission = CommissionModel(spec: spec, brokerFeePerSide: 0)
        let levels = levels ?? takeProfits

        func value(lots: Int, stop: Decimal, lossAtStop: Decimal, limitedByMargin: Bool, exceedsMargin: Bool,
                   setRisk: LotCalcResult.SetRisk? = nil) -> Outcome {
            .value(LotCalcResult(
                lots: lots,
                stop: stop,
                adverseTicks: direction.adverseTicks(entry: entry, stop: stop, minStep: spec.minStep),
                lossAtStop: lossAtStop,
                riskShare: lossAtStop / depositBalance,
                margin: Decimal(lots) * spec.initialMargin,
                // Notional: entry in points × the point's money value per lot.
                positionValue: Decimal(lots) * entry * spec.stepPrice / spec.minStep,
                limitedByMargin: limitedByMargin,
                exceedsMargin: exceedsMargin,
                setRisk: setRisk,
                takeProfit: TakeProfitInputs.display(levels, direction: direction, entry: entry, lots: lots,
                                                     risk: lossAtStop, spec: spec)
            ))
        }

        do {
            switch mode {
            case .risk:
                let result = try InverseSizing.riskForLots(
                    deposit: depositBalance, direction: direction, entry: entry, stop: stop!, lots: lots!,
                    spec: spec, commission: commission)
                return value(lots: lots!, stop: stop!, lossAtStop: result.totalRisk, limitedByMargin: false,
                             exceedsMargin: result.exceedsMargin,
                             setRisk: try setRisk(whole, risk: result.totalRisk, deposit: depositBalance, entry: entry,
                                                  stop: stop!, lots: lots!, spec: spec))
            case .stop:
                let result = try InverseSizing.stopForRisk(
                    deposit: depositBalance, riskPercent: whole! / 100, direction: direction, entry: entry,
                    lots: lots!, spec: spec, commission: commission)
                return value(lots: lots!, stop: result.stop, lossAtStop: result.totalRisk, limitedByMargin: false,
                             exceedsMargin: result.exceedsMargin)
            case .lots:
                let result = try PositionSizing.calculate(
                    deposit: depositBalance, riskPercent: whole! / 100, direction: direction, entry: entry,
                    stop: stop!, spec: spec, commission: commission)
                return value(lots: result.recommendedLots, stop: stop!, lossAtStop: result.totalRisk,
                             limitedByMargin: result.limitedByMargin, exceedsMargin: false)
            }
        } catch CalculationError.stopOnWrongSide {
            return .invalid(direction == .long
                ? String(localized: "error_stop_below_entry_long")
                : String(localized: "error_stop_above_entry_short"))
        } catch CalculationError.nonPositiveDeposit {
            return .invalid(String(localized: "error_deposit_balance_positive"))
        } catch CalculationError.invalidSpec {
            return .invalid(String(localized: "error_invalid_contract_params"))
        } catch CalculationError.noSolution {
            return .invalid(L("web_error_risk_below_tick"))
        } catch CalculationError.invalidInput where mode == .stop {
            return .invalid(L("web_error_stop_not_positive"))
        } catch {
            return .invalid(String(localized: "error_calculation_failed"))
        }
    }

    /// The risk mode's note on the found `risk` against the chip's risk: rounded down (the lots are
    /// exactly what the chip's risk sizes) or over it; nil otherwise.
    private func setRisk(_ whole: Decimal?, risk: Decimal, deposit: Decimal, entry: Decimal, stop: Decimal,
                         lots: Int, spec: ContractSpec) throws -> LotCalcResult.SetRisk? {
        guard let whole, whole > 0 else { return nil }
        let budget = deposit * whole / 100
        if risk > budget { return LotCalcResult.SetRisk(percent: whole, relation: .over) }
        if risk == budget { return nil }
        let sized = try PositionSizing.calculate(
            deposit: deposit, riskPercent: whole / 100, direction: direction, entry: entry, stop: stop,
            spec: spec, commission: CommissionModel(spec: spec, brokerFeePerSide: 0))
        return sized.lotsByRisk == lots ? LotCalcResult.SetRisk(percent: whole, relation: .roundedDown) : nil
    }
}

/// Display-ready result of the lot-sizing calculation, in any `LotCalcMode`.
public struct LotCalcResult: Equatable {
    /// How the risk mode's found risk compares with the chip's (whole percent).
    public struct SetRisk: Equatable {
        public enum Relation: Equatable { case roundedDown, over }
        public let percent: Decimal
        public let relation: Relation
    }

    public let lots: Int
    /// The stop: typed, or found in the stop mode.
    public let stop: Decimal
    /// Ticks from the entry to `stop`.
    public let adverseTicks: Decimal
    public let lossAtStop: Decimal   // money lost at the stop for `lots`, incl. commission
    /// `lossAtStop` as a fraction of the deposit (0.0192 = 1.92 %).
    public let riskShare: Decimal
    public let margin: Decimal       // total initial margin (ГО) for `lots`
    /// Position notional for `lots`: entry × stepPrice / minStep per lot.
    public let positionValue: Decimal
    /// Lots mode: the margin, not the risk, capped `lots`.
    public let limitedByMargin: Bool
    /// Risk and stop modes: the deposit can't cover the margin of the typed lots.
    public let exceedsMargin: Bool
    public let setRisk: SetRisk?
    public let takeProfit: TakeProfitDisplay
}

extension LotCalcViewModel {
    /// What "save to journal" would save: the sized trade with its take-profits. Nil at 0 lots or
    /// while a take-profit level is unfinished or wrong. The risk mode journals the risk it found, the
    /// stop mode the stop it found.
    func plan(detail: InstrumentDetail, spec: ContractSpec?, depositBalance: Decimal?, depositID: UUID?) -> TradePlan? {
        guard let spec, let entry = parseDecimal(entryText),
              let result = outcome(depositBalance: depositBalance, spec: spec).value, result.lots > 0 else { return nil }
        let riskPercent = mode == .risk ? result.riskShare : (riskWholePercent ?? 0) / 100
        guard riskPercent > 0 else { return nil }
        switch result.takeProfit {
        case .none, .plan: break
        case .incomplete, .invalid: return nil
        }
        return TradePlan(
            exchange: detail.exchange, family: detail.family, symbol: detail.symbol, direction: direction,
            entry: entry, stop: result.stop, lots: result.lots, riskPercent: riskPercent,
            plannedRisk: result.lossAtStop, spec: spec,
            takeProfits: TakeProfitInputs.targets(takeProfits) ?? [], depositID: depositID
        )
    }

    /// A deposit's default risk into the risk choice: a preset when it is one, else custom. Without a
    /// default the risk stays as it is.
    func applyDepositRisk(_ wholePercent: Decimal?) {
        guard let risk = wholePercent, risk > 0 else { return }
        if Self.presetRiskPercents.contains(risk) {
            riskChoice = .preset(risk)
            customRiskText = ""
        } else {
            riskChoice = .custom
            customRiskText = formatDecimal(risk)
        }
    }

    /// Load a journal trade's plan into the inputs (the trade dialog, "open in calculator").
    func load(_ trade: TradeEntity) {
        direction = trade.tradeDirection
        mode = .lots
        entryText = NSDecimalNumber(decimal: trade.entryPrice).stringValue
        stopText = NSDecimalNumber(decimal: trade.stopPrice).stringValue
        lotsText = ""
        let whole = (trade.riskPercent * 100).rounded(scale: 6)
        if Self.presetRiskPercents.contains(whole) {
            riskChoice = .preset(whole)
            customRiskText = ""
        } else {
            riskChoice = .custom
            customRiskText = NSDecimalNumber(decimal: whole).stringValue
        }
        takeProfits = TakeProfitInput.of(trade.takeProfits)
    }
}

extension Decimal {
    /// Rounded to `scale` decimals (half up): undoes the store's double-precision noise on typed values.
    func rounded(scale: Int) -> Decimal {
        var input = self
        var result = Decimal()
        NSDecimalRound(&result, &input, scale, .plain)
        return result
    }
}

/// The trade dialog of the planning screen and the journal: a new trade on a contract, in a chosen
/// status, or an existing one edited in place. It sizes like the lot calculator (lots mode) but keeps
/// no draft: its inputs live as long as the dialog (web 2026-11-21, iOS 2026-12-20).
@MainActor
@Observable
public final class TradeEditorViewModel {
    let detail: InstrumentDetail
    public let calc = LotCalcViewModel()
    public let editing: TradeEntity?
    public var status: TradeStatus = .planned
    public var saveError: String?

    init(detail: InstrumentDetail, editing: TradeEntity? = nil, depositRisk: Decimal? = nil) {
        self.detail = detail
        self.editing = editing
        if let editing {
            calc.load(editing)
            status = editing.status
        } else {
            calc.applyDepositRisk(depositRisk)
        }
    }

    func plan(spec: ContractSpec?, depositBalance: Decimal?, depositID: UUID?) -> TradePlan? {
        calc.plan(detail: detail, spec: spec, depositBalance: depositBalance, depositID: depositID ?? editing?.depositID)
    }

    /// The edited trade's figures for the lots it still holds, as the plan would save it: with a part
    /// already closed, the sized position is the whole one, while the risk, the margin and the
    /// take-profits count only what is left. Nil for a new trade, one with nothing closed, or nothing
    /// to save.
    func heldFigures(spec: ContractSpec?, depositBalance: Decimal?) -> TradeFigures? {
        guard let editing, editing.closedLots > 0,
              let plan = plan(spec: spec, depositBalance: depositBalance, depositID: nil),
              plan.lots >= editing.closedLots else { return nil }
        var facts = plan.facts
        facts.status = editing.status
        facts.exits = editing.exits
        facts.stopAtBreakeven = editing.stopAtBreakeven
        return TradeFigures.of(facts)
    }

    /// Save the plan; false when there is nothing to save or the store failed. A trade closed in part
    /// keeps its exits: the position can't shrink below the lots closed.
    func save(store: TradeJournalStore, spec: ContractSpec?, depositBalance: Decimal?, depositID: UUID?) -> Bool {
        guard let plan = plan(spec: spec, depositBalance: depositBalance, depositID: depositID) else { return false }
        let closed = editing?.closedLots ?? 0
        if plan.lots < closed {
            saveError = String(format: L("web_trade_lots_below_closed"), closed)
            return false
        }
        do {
            if let editing {
                try TradeJournal.update(store, trade: editing, plan: plan)
            } else {
                try TradeJournal.save(store, plan: plan, status: status)
            }
            saveError = nil
            return true
        } catch {
            saveError = String(localized: "error_save_trade")
            return false
        }
    }
}
