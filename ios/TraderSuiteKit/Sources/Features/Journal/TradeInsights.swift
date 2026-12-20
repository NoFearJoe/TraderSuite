import Foundation
import Core
import ExchangeKit
import Persistence

/*
 * The planning screen's insights (web 2026-11-22, iOS 2026-12-20): what is worth a second look in the
 * trades the sums count. Plain rules over the trades' own figures and the deposit; no network, no AI.
 * Each insight names the trades it is about. A port of the web's `TradeInsights.ts`.
 */

/// Contracts whose prices tend to move together, so the same direction on several is one bet.
public enum AssetGroup: String, CaseIterable, Sendable {
    case rubFx, usdFx, preciousMetals, baseMetals, oil, gas, ruEquity, usEquity, euEquity, usRates, deRates, crypto, grains

    private static let codes: [String: AssetGroup] = {
        var map: [String: AssetGroup] = [:]
        func group(_ asset: AssetGroup, _ list: [String]) { list.forEach { map[$0] = asset } }
        group(.rubFx, ["SI", "EU", "CNY", "CR", "JP", "USDRUBF", "EURRUBF", "CNYRUBF", "USD", "USDRUB", "EURRUB", "CNYRUB"])
        group(.usdFx, ["6E", "6B", "6J", "ED", "GBPU"])
        group(.preciousMetals, ["GC", "GOLD", "GLDRUBF", "GL", "SILV", "SV", "PLT", "PL", "PLD", "PA"])
        group(.baseMetals, ["HG", "CU", "FEF"])
        group(.oil, ["BR", "CL", "BRM"])
        group(.gas, ["NG"])
        group(.ruEquity, [
            "RTS", "RTSM", "RI", "MIX", "MXI", "MX", "IMOEXF", "SBRF", "SBPR", "GAZR", "LKOH", "ROSN", "VTBR", "GMKN", "MGNT", "MTSI",
            "AFLT", "YNDX", "YDEX", "TATN", "NLMK", "SNGR", "SNGP", "ALRS", "CHMF", "MOEX", "PLZL", "NOTK", "RUAL", "MAGN", "IRAO",
            "HYDR", "FEES", "TRNF", "POLY", "OZON", "VKCO", "PIKK", "SMLT", "AFKS", "PHOR", "SPBE", "T",
        ])
        group(.usEquity, ["ES", "MES", "NQ", "MNQ", "RTY", "YM"])
        group(.euEquity, ["FESX", "FDAX", "FDXS"])
        group(.usRates, ["ZB", "ZN"])
        group(.deRates, ["FGBL", "FGBM", "FGBS"])
        group(.crypto, ["BTC", "MBT", "ETH", "MET"])
        group(.grains, ["ZW", "ZC", "W"])
        return map
    }()

    /// The group of a contract family on an exchange; nil when it moves on its own or is unknown.
    public static func of(exchangeIDRaw: String, family: String) -> AssetGroup? {
        let code = family.uppercased()
        // "SI" is USD/RUB on MOEX but silver on CME.
        if code == "SI" && exchangeIDRaw != ExchangeID.moex.rawValue { return .preciousMetals }
        return codes[code]
    }
}

public enum InsightSeverity: Int, Comparable, Sendable {
    case critical = 0, warning, info
    public static func < (a: Self, b: Self) -> Bool { a.rawValue < b.rawValue }
}

public enum InsightKind {
    /// Every stop hit at once takes `share` % of the deposit.
    case totalRisk(risk: Decimal, share: Decimal)
    /// The margin (ГО) of the trades takes `share` % of the deposit.
    case margin(share: Decimal)
    /// One trade risks more than the threshold share of the deposit.
    case tradeRisk(trade: TradeEntity, share: Decimal)
    /// A trade risks `times` the typical (median) risk of the others.
    case riskOutlier(trade: TradeEntity, times: Decimal, typical: Decimal)
    /// A trade's take-profits make less than its stop loses.
    case lowRewardToRisk(trade: TradeEntity, ratio: Decimal)
    /// Trades without take-profits: their profit and reward/risk are unknown.
    case noTakeProfit(trades: [TradeEntity])
    /// Several trades on contracts that move together, the same way: `share` % of the risk is one bet.
    case concentration(group: AssetGroup, direction: TradeDirection, trades: [TradeEntity], share: Decimal)
    /// Opposite directions on contracts that move together: they partly cancel out.
    case offsetting(group: AssetGroup, trades: [TradeEntity])
    /// A contract with counted trades expires soon (`daysLeft`) or has expired (nil).
    case expiring(symbol: String, daysLeft: Int?, trades: [TradeEntity])

    /// The one trade a per-trade insight is about.
    var trade: TradeEntity? {
        switch self {
        case .tradeRisk(let trade, _), .riskOutlier(let trade, _, _), .lowRewardToRisk(let trade, _): return trade
        default: return nil
        }
    }
}

public struct Insight {
    public let severity: InsightSeverity
    public let kind: InsightKind
}

/// The limits the insights fire at; the user may change them (kept in UserDefaults). Shares are percent.
public struct InsightThresholds: Equatable, Sendable {
    public enum Key: String, CaseIterable, Sendable {
        case tradeRisk, totalRiskWarning, totalRiskCritical, marginWarning, marginCritical
        case outlierTimes, lowRewardToRisk, concentrationShare, expiringDays
    }

    public enum Problem: Equatable, Sendable {
        case invalid
        case notAbove(Key)
    }

    public var values: [Key: Decimal]

    public static let defaults = InsightThresholds(values: [
        .tradeRisk: 2, .totalRiskWarning: 6, .totalRiskCritical: 10, .marginWarning: 50, .marginCritical: 80,
        .outlierTimes: 2, .lowRewardToRisk: 1, .concentrationShare: 50, .expiringDays: 5,
    ])

    public subscript(_ key: Key) -> Decimal { values[key] ?? Self.defaults.values[key]! }
    var expiringDays: Int { NSDecimalNumber(decimal: self[.expiringDays]).intValue }

    /// The stored text: only the values that differ from the defaults; nil when none do.
    public func encoded() -> String? {
        var changed: [String: String] = [:]
        for key in Key.allCases where self[key] != Self.defaults[key] {
            changed[key.rawValue] = NSDecimalNumber(decimal: self[key]).stringValue
        }
        guard !changed.isEmpty, let data = try? JSONSerialization.data(withJSONObject: changed, options: .sortedKeys) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    /// Back from `encoded`; anything missing or unreadable is the default.
    public static func decode(_ raw: String?) -> InsightThresholds {
        guard let raw, let data = raw.data(using: .utf8),
              let stored = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return defaults }
        var texts: [Key: String] = [:]
        for key in Key.allCases { if let text = stored[key.rawValue] as? String { texts[key] = text } }
        if case .success(let value) = parse(texts) { return value }
        return defaults
    }

    /// Typed texts to thresholds: blank or missing is the default. Every value must be positive (whole
    /// days for `expiringDays`, above 1 for `outlierTimes`); a critical level must be above its warning.
    public static func parse(_ texts: [Key: String]) -> Result<InsightThresholds, ParseFailure> {
        var problems: [Key: Problem] = [:]
        var values: [Key: Decimal] = [:]
        for key in Key.allCases {
            let text = texts[key]?.trimmingCharacters(in: .whitespaces) ?? ""
            if text.isEmpty { values[key] = defaults[key]; continue }
            let value = parseDecimal(text)
            let valid = value.map { $0 > 0 && (key != .expiringDays || $0.rounded(scale: 0) == $0) && (key != .outlierTimes || $0 > 1) } ?? false
            if valid, let value { values[key] = value } else {
                problems[key] = .invalid
                values[key] = defaults[key]
            }
        }
        if problems[.totalRiskCritical] == nil, problems[.totalRiskWarning] == nil,
           values[.totalRiskCritical]! <= values[.totalRiskWarning]! {
            problems[.totalRiskCritical] = .notAbove(.totalRiskWarning)
        }
        if problems[.marginCritical] == nil, problems[.marginWarning] == nil, values[.marginCritical]! <= values[.marginWarning]! {
            problems[.marginCritical] = .notAbove(.marginWarning)
        }
        return problems.isEmpty ? .success(InsightThresholds(values: values)) : .failure(ParseFailure(problems: problems))
    }

    public struct ParseFailure: Error, Equatable {
        public let problems: [Key: Problem]
    }
}

public enum TradeInsights {
    private static func percent(_ amount: Decimal, of base: Decimal) -> Decimal { amount * 100 / base }

    private static func median(_ values: [Decimal]) -> Decimal {
        let sorted = values.sorted()
        let middle = sorted.count / 2
        return sorted.count % 2 == 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
    }

    /// The insights on the trades the board's sums count under `scope`, most severe first.
    public static func of(
        exchange: ExchangeID, board: PlanningBoard, scope: PlanningScope, deposit: Decimal?, now: Date,
        thresholds limits: InsightThresholds = .defaults
    ) -> [Insight] {
        let trades = PnLSimulation.trades(board, scope: scope)
        guard !trades.isEmpty else { return [] }
        let figures = Dictionary(uniqueKeysWithValues: trades.map { ($0.id, TradeFigures.of($0)) })
        func risk(_ trade: TradeEntity) -> Decimal { figures[trade.id]!.risk }
        let totalRisk = trades.reduce(Decimal(0)) { $0 + risk($1) }
        var insights: [Insight] = []

        if let deposit, deposit > 0 {
            let share = percent(totalRisk, of: deposit)
            if share > limits[.totalRiskWarning] {
                insights.append(Insight(severity: share > limits[.totalRiskCritical] ? .critical : .warning,
                                        kind: .totalRisk(risk: totalRisk, share: share)))
            }
            let margin = trades.reduce(Decimal(0)) { $0 + figures[$1.id]!.margin }
            let marginShare = percent(margin, of: deposit)
            if marginShare > limits[.marginWarning] {
                insights.append(Insight(severity: marginShare > limits[.marginCritical] ? .critical : .warning,
                                        kind: .margin(share: marginShare)))
            }
            for trade in trades {
                let tradeShare = percent(risk(trade), of: deposit)
                if tradeShare > limits[.tradeRisk] {
                    insights.append(Insight(severity: .warning, kind: .tradeRisk(trade: trade, share: tradeShare)))
                }
            }
        }

        // Against the median, so one big trade doesn't hide another. A trade at breakeven risks next to
        // nothing: it is neither measured nor a measure.
        let atRisk = trades.filter { !figures[$0.id]!.atBreakeven }
        if atRisk.count >= 2 {
            for trade in atRisk {
                let others = atRisk.filter { $0.id != trade.id }.map(risk).filter { $0 > 0 }
                guard !others.isEmpty else { continue }
                let typical = median(others)
                let times = risk(trade) / typical
                if times >= limits[.outlierTimes] {
                    insights.append(Insight(severity: .warning, kind: .riskOutlier(trade: trade, times: times, typical: typical)))
                }
            }
        }

        for trade in trades {
            if let ratio = figures[trade.id]!.rewardToRisk, ratio < limits[.lowRewardToRisk] {
                insights.append(Insight(severity: .warning, kind: .lowRewardToRisk(trade: trade, ratio: ratio)))
            }
        }

        var groups: [AssetGroup] = []
        var byGroup: [AssetGroup: [TradeEntity]] = [:]
        for trade in trades {
            guard let asset = AssetGroup.of(exchangeIDRaw: trade.exchangeIDRaw, family: trade.family) else { continue }
            if byGroup[asset] == nil { groups.append(asset) }
            byGroup[asset, default: []].append(trade)
        }
        for asset in groups {
            let members = byGroup[asset]!
            // Different contracts only: several trades on one contract are averaging, not a correlated bet.
            guard Set(members.map(\.symbol)).count >= 2 else { continue }
            for direction in [TradeDirection.long, .short] {
                let same = members.filter { $0.tradeDirection == direction }
                guard same.count >= 2, Set(same.map(\.symbol)).count >= 2, totalRisk > 0 else { continue }
                let share = percent(same.reduce(Decimal(0)) { $0 + risk($1) }, of: totalRisk)
                insights.append(Insight(severity: share >= limits[.concentrationShare] ? .warning : .info,
                                        kind: .concentration(group: asset, direction: direction, trades: same, share: share)))
            }
            if members.contains(where: { $0.tradeDirection == .long }) && members.contains(where: { $0.tradeDirection == .short }) {
                insights.append(Insight(severity: .info, kind: .offsetting(group: asset, trades: members)))
            }
        }

        for column in board.columns {
            let counted = column.trades.filter { figures[$0.id] != nil }
            guard !counted.isEmpty else { continue }
            switch ExpirationPolicy.status(expiration: column.expiration, now: now, soonThreshold: limits.expiringDays,
                                           timeZone: exchange.timeZone) {
            case .expired:
                insights.append(Insight(severity: .critical, kind: .expiring(symbol: column.symbol, daysLeft: nil, trades: counted)))
            case .expiringSoon(let days):
                insights.append(Insight(severity: .warning, kind: .expiring(symbol: column.symbol, daysLeft: days, trades: counted)))
            default: break
            }
        }

        let without = trades.filter { figures[$0.id]!.takeProfit == nil }
        if !without.isEmpty { insights.append(Insight(severity: .info, kind: .noTakeProfit(trades: without))) }

        return insights.enumerated()
            .sorted { $0.element.severity != $1.element.severity ? $0.element.severity < $1.element.severity : $0.offset < $1.offset }
            .map(\.element)
    }
}

/// What the panel lists: a trade with everything about it, or an insight about the plan as a whole.
public enum InsightEntry {
    /// `insights` hold per-trade kinds, plus `.noTakeProfit([trade])` when it joined the trade.
    case trade(severity: InsightSeverity, trade: TradeEntity, insights: [Insight])
    case general(Insight)

    public var severity: InsightSeverity {
        switch self {
        case .trade(let severity, _, _): return severity
        case .general(let insight): return insight.severity
        }
    }

    /// The insights grouped by trade: one entry per trade with all its findings, at its most severe
    /// one's level. A missing take-profit joins the trade's entry when the trade has other findings; the
    /// trades with nothing else stay together in one general entry. Most severe first, then in order.
    public static func of(_ insights: [Insight]) -> [InsightEntry] {
        var order: [UUID] = []
        var byTrade: [UUID: (trade: TradeEntity, insights: [Insight], first: Int)] = [:]
        var general: [(insight: Insight, first: Int)] = []
        for (index, insight) in insights.enumerated() {
            guard let trade = insight.kind.trade else { continue }
            if byTrade[trade.id] == nil {
                byTrade[trade.id] = (trade, [], index)
                order.append(trade.id)
            }
            byTrade[trade.id]!.insights.append(insight)
        }
        for (index, insight) in insights.enumerated() {
            if case .noTakeProfit(let trades) = insight.kind {
                var rest: [TradeEntity] = []
                for trade in trades {
                    if byTrade[trade.id] != nil {
                        byTrade[trade.id]!.insights.append(Insight(severity: insight.severity, kind: .noTakeProfit(trades: [trade])))
                    } else {
                        rest.append(trade)
                    }
                }
                if !rest.isEmpty { general.append((Insight(severity: insight.severity, kind: .noTakeProfit(trades: rest)), index)) }
            } else if insight.kind.trade == nil {
                general.append((insight, index))
            }
        }
        var entries: [(entry: InsightEntry, first: Int)] = order.map { id in
            let it = byTrade[id]!
            return (.trade(severity: it.insights.map(\.severity).min() ?? .info, trade: it.trade, insights: it.insights), it.first)
        }
        entries += general.map { (.general($0.insight), $0.first) }
        return entries.sorted { $0.entry.severity != $1.entry.severity ? $0.entry.severity < $1.entry.severity : $0.first < $1.first }
            .map(\.entry)
    }
}

// MARK: - The AI prompt

/// "Prompt for AI" on the planning screen: the planned trades as a text the user copies into a chatbot
/// of their choice. The app sends nothing anywhere. A port of the web's `TradePrompt.ts`.
@MainActor
enum TradePrompt {
    static func build(
        exchange: ExchangeID, currency: String, deposit: Decimal?, scope: PlanningScope, trades: [TradeEntity],
        familyName: (String) -> String = { InstrumentArtwork.displayName(forFamily: $0) }
    ) -> String {
        let hasDeposit = (deposit ?? 0) > 0
        func money(_ amount: Decimal) -> String { formatMoney(amount, currencyCode: currency) }
        func share(_ amount: Decimal) -> String {
            guard hasDeposit, let deposit else { return "" }
            return " (" + String(format: L("web_planning_share_of_deposit"), "\(formatDecimal((amount * 100 / deposit).rounded(scale: 2))) %") + ")"
        }
        func ratio(_ value: Decimal) -> String { "1 : \(formatDecimal(value.rounded(scale: 2)))" }
        func line(_ label: String, _ value: String) -> String { "   - \(label): \(value)" }

        var out: [String] = []
        out.append(String(format: L("web_ai_prompt_intro"), exchange.displayName))
        out.append("")
        out.append(hasDeposit ? String(format: L("web_ai_prompt_deposit"), money(deposit!)) : L("web_ai_prompt_deposit_unknown"))
        out.append(L(scope == .all ? "web_ai_prompt_scope_all" : "web_ai_prompt_scope_open"))
        out.append(L("web_ai_prompt_method"))
        out.append("")
        out.append(L("web_ai_prompt_trades"))
        for (index, trade) in trades.enumerated() {
            let figures = TradeFigures.of(trade)
            func price(_ value: Decimal) -> String { formatPrice(value, tick: trade.tick) }
            let direction = L(trade.tradeDirection == .long ? "trade_direction_buy" : "trade_direction_sell")
            let status = L(trade.status == .open ? "web_trade_status_open" : "web_trade_status_planned")
            out.append("\(index + 1). \(familyName(trade.family)) (\(trade.symbol)) · \(direction) · \(status)")
            out.append(line(L("field_lots"), figures.lots == trade.lots ? "\(trade.lots)"
                                : String(format: L("web_ai_prompt_closed_part"), figures.lots, trade.lots)))
            out.append(line(L("field_entry_price"), price(trade.entryPrice)))
            out.append(line(L("field_stop_loss_price"), figures.atBreakeven
                ? String(format: L("web_ai_prompt_stop_breakeven"), price(trade.entryPrice), price(trade.stopPrice))
                : price(trade.stopPrice)))
            out.append(line(L("field_risk"), money(figures.risk) + share(figures.risk)))
            out.append(line(L("field_margin_short"), money(figures.margin) + share(figures.margin)))
            if let plan = figures.takeProfit {
                let levels = plan.legs.map { String(format: L("web_ai_prompt_take_profit_level"), price($0.price), lotsText($0.lots)) }
                out.append(line(L("web_take_profits"), levels.joined(separator: ", ")))
                out.append(line(L("web_field_profit_at_take_profits"), formatSignedMoney(plan.totalProfit, currencyCode: currency)))
                if let rr = figures.rewardToRisk { out.append(line(L("web_field_reward_to_risk"), ratio(rr))) }
            } else {
                out.append(line(L("web_take_profits"), L("web_ai_prompt_no_take_profit")))
            }
        }
        out.append("")
        let totals = TradeTotals.of(trades)
        out.append(L("web_ai_prompt_totals"))
        out.append(line(L("web_field_risk_at_stops"), money(totals.risk) + share(totals.risk)))
        out.append(line(L("field_margin_short"), money(totals.margin) + share(totals.margin)))
        if totals.count > totals.withoutTakeProfit {
            out.append(line(L("web_field_profit_at_take_profits"), formatSignedMoney(totals.takeProfit, currencyCode: currency)))
            if let rr = totals.rewardToRisk { out.append(line(L("web_field_reward_to_risk"), ratio(rr))) }
        }
        if hasDeposit, let deposit {
            let stopped = PnLSimulation.run(start: deposit, trades: trades, stopped: Set(trades.map(\.id)))
            let won = PnLSimulation.run(start: deposit, trades: trades, stopped: [])
            out.append(line(L("web_ai_prompt_outcomes_label"), String(format: L("web_ai_prompt_outcomes"), money(stopped.end), money(won.end))))
        }
        out.append("")
        out.append(L("web_ai_prompt_tasks"))
        return out.joined(separator: "\n")
    }
}
