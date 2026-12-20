import Foundation
import Core
import Persistence

/// One take-profit level as typed on a calculator: a price, and lots (blank = an even share of the
/// rest). Web 2026-11-21, iOS 2026-12-20.
public struct TakeProfitInput: Identifiable, Equatable, Sendable {
    public let id: UUID
    public var priceText: String
    public var lotsText: String

    public init(id: UUID = UUID(), priceText: String = "", lotsText: String = "") {
        self.id = id
        self.priceText = priceText
        self.lotsText = lotsText
    }

    /// The level to plan with; nil while the price is unreadable or the lots aren't a whole number.
    public var target: TakeProfitTarget? {
        guard let price = parseDecimal(priceText), price > 0 else { return nil }
        let lots = lotsText.trimmingCharacters(in: .whitespaces)
        if lots.isEmpty { return TakeProfitTarget(price: price, lots: nil) }
        guard let count = Int(lots), count > 0 else { return nil }
        return TakeProfitTarget(price: price, lots: count)
    }

    static func fromDrafts(_ drafts: [TakeProfitDraft]) -> [TakeProfitInput] {
        drafts.filter { !$0.isBlank }.map { TakeProfitInput(priceText: $0.priceText, lotsText: $0.lotsText) }
    }

    static func toDrafts(_ inputs: [TakeProfitInput]) -> [TakeProfitDraft] {
        inputs.map { TakeProfitDraft(priceText: $0.priceText, lotsText: $0.lotsText) }
    }

    /// The inputs of a saved trade's levels.
    static func of(_ levels: [TakeProfitLevel]) -> [TakeProfitInput] {
        levels.map { TakeProfitInput(priceText: NSDecimalNumber(decimal: $0.price).stringValue,
                                     lotsText: $0.lots.map(String.init) ?? "") }
    }
}

/// A take-profit level in a saved calculator draft.
public struct TakeProfitDraft: Codable, Equatable, Sendable {
    public var priceText: String = ""
    public var lotsText: String = ""

    var isBlank: Bool {
        priceText.trimmingCharacters(in: .whitespaces).isEmpty && lotsText.trimmingCharacters(in: .whitespaces).isEmpty
    }
}

/// The take-profit part of a calculator's result.
public enum TakeProfitDisplay: Equatable, Sendable {
    /// No level entered.
    case none
    /// A level is not filled in yet (or not a readable number).
    case incomplete
    /// A localized message.
    case invalid(String)
    /// `rewardToRisk`: profit at every level over the loss at the stop; nil without a loss.
    case plan(TakeProfitPlan, rewardToRisk: Decimal?)

    public var plan: TakeProfitPlan? {
        if case .plan(let plan, _) = self { return plan }
        return nil
    }
}

enum TakeProfitInputs {
    /// The levels typed in, parsed; nil when one isn't readable.
    static func targets(_ inputs: [TakeProfitInput]) -> [TakeProfitTarget]? {
        let targets = inputs.map(\.target)
        return targets.contains(where: { $0 == nil }) ? nil : targets.compactMap { $0 }
    }

    /// Plan `inputs` on a position of `lots` at `entry` that loses `risk` at the stop.
    static func display(
        _ inputs: [TakeProfitInput], direction: TradeDirection, entry: Decimal, lots: Int,
        risk: Decimal, spec: ContractSpec
    ) -> TakeProfitDisplay {
        guard !inputs.isEmpty, lots > 0 else { return .none }
        guard let targets = targets(inputs) else { return .incomplete }
        let outcome = TakeProfits.plan(
            direction: direction, entry: entry, lots: lots, targets: targets,
            minStep: spec.minStep, stepPrice: spec.stepPrice,
            commissionRoundTripPerLot: CommissionModel(spec: spec, brokerFeePerSide: 0).roundTripPerLot
        )
        switch outcome {
        case .invalid(.wrongSide(let index)):
            let key = direction == .long ? "web_error_tp_below_entry_long" : "web_error_tp_above_entry_short"
            return .invalid(String(format: L(key), index + 1))
        case .invalid(.tooManyLots):
            return .invalid(String(format: L("web_error_tp_too_many_lots"), lots))
        case .plan(let plan):
            return .plan(plan, rewardToRisk: TakeProfits.rewardToRisk(profit: plan.totalProfit, risk: risk))
        }
    }

    /// Update level `id`, or add one when nil; a level cleared of both fields is removed.
    static func commit(_ inputs: [TakeProfitInput], id: UUID?, priceText: String, lotsText: String) -> [TakeProfitInput] {
        let price = priceText.trimmingCharacters(in: .whitespaces)
        let lots = lotsText.trimmingCharacters(in: .whitespaces)
        let blank = price.isEmpty && lots.isEmpty
        guard let id, let index = inputs.firstIndex(where: { $0.id == id }) else {
            return blank ? inputs : inputs + [TakeProfitInput(priceText: price, lotsText: lots)]
        }
        var next = inputs
        if blank { next.remove(at: index) } else { next[index].priceText = price; next[index].lotsText = lots }
        return next
    }

    /// What the take-profit dialog shows while a level is typed.
    struct Preview: Equatable {
        /// The position's lots; nil until the calculator sizes it.
        let positionLots: Int?
        /// The position's lots less the ones other levels name: what "All · N" fills in.
        let freeLots: Int?
        let display: TakeProfitDisplay
        /// The edited level's place in `display`'s legs.
        let index: Int
    }

    /// `levels` with level `id` (a new one when nil) typed as `priceText` × `lotsText`, planned by
    /// `run`: the calculator's lots and take-profit display for a set of levels, or nil while it doesn't size.
    static func preview(
        _ levels: [TakeProfitInput], id: UUID?, priceText: String, lotsText: String,
        run: ([TakeProfitInput]) -> (lots: Int, takeProfit: TakeProfitDisplay)?
    ) -> Preview {
        let found = id.flatMap { id in levels.firstIndex { $0.id == id } }
        let edited = TakeProfitInput(id: id ?? UUID(), priceText: priceText.trimmingCharacters(in: .whitespaces),
                                     lotsText: lotsText.trimmingCharacters(in: .whitespaces))
        var next = levels
        if let found { next[found] = edited } else { next.append(edited) }
        let index = found ?? levels.count
        guard let result = run(next) else { return Preview(positionLots: nil, freeLots: nil, display: .none, index: index) }
        let named = levels.filter { $0.id != id }.reduce(0) { $0 + ($1.target?.lots ?? 0) }
        return Preview(positionLots: result.lots, freeLots: max(0, result.lots - named),
                       display: edited.priceText.isEmpty ? .none : result.takeProfit, index: index)
    }
}
