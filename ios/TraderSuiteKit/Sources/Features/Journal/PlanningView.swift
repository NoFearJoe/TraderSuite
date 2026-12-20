import SwiftUI
import Charts
import Core
import ExchangeKit
import Persistence

/// The planning segment of the futures tab (web 2026-11-21, iOS 2026-12-20; PAID on iOS): a column per
/// favorite contract with its planned and in-progress trades, the totals over the trades in scope,
/// the insights, the P&L simulation and the AI prompt. Sections inside the tab's single stable List.
struct PlanningSections: View {
    @Environment(AppEnvironment.self) private var env
    let model: TradeJournalViewModel
    let watchlist: [WatchlistEntity]
    let onAction: (TradeAction) -> Void
    let onAdd: (InstrumentDetail) -> Void
    let onOpenInCalculator: (TradeEntity) -> Void
    let onPaywall: (AnalyticsFeature) -> Void

    @AppStorage("planning.scope") private var scopeRaw = PlanningScope.default.rawValue
    @AppStorage("planning.insightThresholds") private var thresholdsRaw = ""
    @State private var showingPnL = false
    @State private var showingPrompt = false
    @State private var showingThresholds = false
    @State private var deleting: TradeEntity?

    private var scope: PlanningScope { PlanningScope.of(scopeRaw) }
    private var exchange: ExchangeID { env.selectedExchange }
    private var currency: String { exchange.currencyCode }
    private var deposits: [DepositEntity] { (try? env.deposits.deposits(forExchange: exchange.rawValue)) ?? [] }
    private var deposit: DepositEntity? { env.selectedDeposit() }
    private var thresholds: InsightThresholds { InsightThresholds.decode(thresholdsRaw.isEmpty ? nil : thresholdsRaw) }

    var body: some View {
        if !env.subscriptions.isSubscribed {
            lockedSection
        } else {
            let trades = model.trades(for: exchange, deposit: deposit, among: deposits)
            let board = PlanningBoard.build(exchange: exchange, trades: trades, watchlist: watchlist, scope: scope)
            JournalDepositSection(deposits: deposits)
            if board.columns.isEmpty {
                Section {
                    ContentUnavailableView {
                        Label(L("web_planning_empty_title"), systemImage: "list.bullet.clipboard")
                    } description: {
                        Text(L("planning_empty_description"))
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 48)
                    .listRowBackground(Color.clear)
                }
            } else {
                totalsSection(board)
                insightsSection(board)
                ForEach(board.columns) { column in columnSection(column) }
                Section {} footer: { Text(L("web_planning_footer")) }
            }
            Color.clear.frame(height: 0)
                .listRowBackground(Color.clear)
                .sheet(isPresented: $showingPnL) {
                    PnLSimulationSheet(trades: PnLSimulation.trades(board, scope: scope), deposit: deposit?.balance, currency: currency)
                }
                .sheet(isPresented: $showingPrompt) {
                    AiPromptSheet(text: PnLSimulation.trades(board, scope: scope).isEmpty ? nil : TradePrompt.build(
                        exchange: exchange, currency: currency, deposit: deposit?.balance, scope: scope,
                        trades: PnLSimulation.trades(board, scope: scope)))
                }
                .sheet(isPresented: $showingThresholds) {
                    InsightThresholdsSheet(thresholds: thresholds) { thresholdsRaw = $0.encoded() ?? "" }
                }
                .confirmationDialog(L("web_delete_trade_title"), isPresented: deletingBinding, titleVisibility: .visible) {
                    Button(L("action_delete"), role: .destructive) {
                        if let deleting {
                            model.delete(deleting)
                            env.analytics.log(.tradeDeleted, [.exchange: exchange.rawValue])
                        }
                    }
                }
        }
    }

    private var deletingBinding: Binding<Bool> {
        Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } })
    }

    /// Planning is paid on iOS: the segment shows what it does and gates inside the action.
    private var lockedSection: some View {
        Section {
            VStack(spacing: 12) {
                Image(systemName: "list.bullet.clipboard").font(.largeTitle).foregroundStyle(Color.proGold)
                Text(L("web_planning_title")).font(.headline)
                Text(L("planning_locked_description"))
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                Button {
                    onPaywall(.pnlChart)
                } label: {
                    HStack { Text(String(localized: "action_subscribe")); ProBadge() }
                }
                .buttonStyle(.borderedProminent)
                .accessibilityIdentifier("planning.subscribe")
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 24)
        }
    }

    // MARK: Totals

    private func totalsSection(_ board: PlanningBoard) -> some View {
        let totals = board.totals
        let balance = deposit?.balance
        func share(_ amount: Decimal) -> String? {
            guard let balance, balance > 0 else { return nil }
            return String(format: L("web_planning_share_of_deposit"), "\(formatDecimal((amount * 100 / balance).rounded(scale: 2))) %")
        }
        return Section {
            Picker(L("web_planning_scope"), selection: $scopeRaw) {
                Text(L("web_planning_scope_open")).tag(PlanningScope.open.rawValue)
                Text(L("web_planning_scope_all")).tag(PlanningScope.all.rawValue)
            }
            .accessibilityIdentifier("planning.scope")
            row(L("web_planning_trades"), String(format: L("web_planning_trades_value"), totals.openCount, totals.plannedCount), sub: [
                board.hiddenCount > 0 ? Lp("web_planning_hidden_count", board.hiddenCount) : nil,
                totals.breakevenCount > 0 ? Lp("web_planning_breakeven_count", totals.breakevenCount) : nil,
            ])
            row(L("web_field_risk_at_stops"), formatMoney(totals.risk, currencyCode: currency), sub: [share(totals.risk)])
            row(String(localized: "field_margin_short"), formatMoney(totals.margin, currencyCode: currency), sub: [share(totals.margin)])
            row(L("web_field_positions_value"), formatMoney(totals.positionValue, currencyCode: currency))
            if totals.count > totals.withoutTakeProfit {
                row(L("web_field_profit_at_take_profits"), formatSignedMoney(totals.takeProfit, currencyCode: currency),
                    tone: profitColor(totals.takeProfit), sub: [
                        share(totals.takeProfit),
                        totals.withoutTakeProfit > 0 ? Lp("web_planning_without_take_profit", totals.withoutTakeProfit) : nil,
                    ])
            }
            if let rr = totals.rewardToRisk { row(L("web_field_reward_to_risk"), formatRewardToRisk(rr)) }
            Button { showingPnL = true } label: { Label(L("web_pnl_open"), systemImage: "chart.line.uptrend.xyaxis") }
                .accessibilityIdentifier("planning.pnl")
            Button { showingPrompt = true } label: { Label(L("web_ai_open"), systemImage: "sparkles") }
                .accessibilityIdentifier("planning.ai")
        } header: {
            Text(L("web_planning_totals"))
        }
    }

    private func row(_ title: String, _ value: String, tone: Color? = nil, sub: [String?] = []) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack {
                Text(title)
                Spacer()
                Text(value).fontWeight(.semibold).foregroundStyle(tone ?? .primary)
            }
            ForEach(sub.compactMap { $0 }, id: \.self) { Text($0).font(.footnote).foregroundStyle(.secondary) }
        }
        .accessibilityElement(children: .combine)
    }

    // MARK: Insights

    private func insightsSection(_ board: PlanningBoard) -> some View {
        let insights = TradeInsights.of(exchange: exchange, board: board, scope: scope, deposit: deposit?.balance,
                                        now: .now, thresholds: thresholds)
        let entries = InsightEntry.of(insights)
        let text = InsightText(currency: currency, limits: thresholds)
        return Section {
            if entries.isEmpty {
                Label(L("web_insights_none"), systemImage: "checkmark.circle").foregroundStyle(.green).font(.subheadline)
            }
            ForEach(Array(entries.enumerated()), id: \.offset) { _, entry in
                HStack(alignment: .top, spacing: 10) {
                    Image(systemName: Self.icon(entry.severity)).foregroundStyle(Self.tint(entry.severity))
                    VStack(alignment: .leading, spacing: 4) {
                        switch entry {
                        case .general(let insight):
                            let lines = text.general(insight)
                            Text(lines.title).font(.subheadline.weight(.semibold))
                            Text(lines.body).font(.footnote).foregroundStyle(.secondary)
                        case .trade(_, let trade, let list):
                            Text(text.tradeTitle(trade)).font(.subheadline.weight(.semibold))
                            ForEach(Array(list.enumerated()), id: \.offset) { _, insight in
                                let line = text.tradeLine(insight)
                                Text("\(line.title): \(line.detail)").font(.footnote).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }
        } header: {
            HStack {
                Text(L("web_insights_title"))
                Spacer()
                Button { showingThresholds = true } label: { Image(systemName: "slider.horizontal.3") }
                    .buttonStyle(.borderless)
                    .accessibilityLabel(L("web_insight_settings_title"))
                    .accessibilityIdentifier("planning.insightSettings")
            }
        } footer: {
            Text(L("web_insights_note"))
        }
    }

    static func icon(_ severity: InsightSeverity) -> String {
        switch severity {
        case .critical: return "exclamationmark.octagon.fill"
        case .warning: return "exclamationmark.triangle.fill"
        case .info: return "info.circle.fill"
        }
    }

    static func tint(_ severity: InsightSeverity) -> Color {
        switch severity {
        case .critical: return .red
        case .warning: return .orange
        case .info: return .blue
        }
    }

    // MARK: Columns

    private func columnSection(_ column: PlanningColumn) -> some View {
        Section {
            if column.trades.isEmpty {
                Text(L("web_planning_column_empty")).font(.footnote).foregroundStyle(.secondary)
            }
            ForEach(column.trades) { trade in
                PlanningTradeRow(trade: trade, counted: scope.counts(trade), currency: currency,
                                 onStatus: { status in
                                     if status == .closed { onAction(.complete(trade)) } else { model.changeStatus(trade, to: status) }
                                 },
                                 onClosePart: { onAction(.closePart(trade)) })
                    .contextMenu {
                        Button { model.setHidden(trade, !trade.isHidden) } label: {
                            Label(L(trade.isHidden ? "web_action_show" : "web_action_hide"),
                                  systemImage: trade.isHidden ? "eye" : "eye.slash")
                        }
                        TradeMenuItems(trade: trade, model: model, onAction: onAction,
                                       onOpenInCalculator: onOpenInCalculator, onDelete: { deleting = trade })
                    }
                    .swipeActions(edge: .leading) {
                        Button { model.setHidden(trade, !trade.isHidden) } label: {
                            Label(L(trade.isHidden ? "web_action_show" : "web_action_hide"),
                                  systemImage: trade.isHidden ? "eye" : "eye.slash")
                        }
                        .tint(.gray)
                    }
                    .swipeActions(edge: .trailing) {
                        Button(role: .destructive) { deleting = trade } label: { Label(L("action_delete"), systemImage: "trash") }
                    }
            }
            Button {
                onAdd(InstrumentDetail(exchange: exchange, family: column.family, symbol: column.symbol,
                                       expiration: column.expiration, iconURLString: nil))
            } label: {
                Label(L("web_planning_add_trade"), systemImage: "plus")
            }
            .buttonStyle(.borderless)
            .accessibilityIdentifier("planning.add.\(column.symbol)")
        } header: {
            HStack {
                Text(column.isFavorite ? InstrumentArtwork.displayName(forFamily: column.family) : column.displayName)
                Text(column.symbol).foregroundStyle(.secondary)
                if let expiration = column.expiration {
                    Text(formatDate(expiration, in: exchange.timeZone)).foregroundStyle(.secondary)
                }
                Spacer()
                if !column.isFavorite { Text(L("planning_not_in_calculators")).foregroundStyle(.secondary) }
            }
        } footer: {
            if column.totals.count > 0 {
                Text("\(String(localized: "field_risk")) \(formatMoney(column.totals.risk, currencyCode: currency)) · \(String(localized: "field_margin_short")) \(formatMoney(column.totals.margin, currencyCode: currency))"
                     + (column.totals.count > column.totals.withoutTakeProfit
                        ? " · \(L("web_take_profit")) \(formatSignedMoney(column.totals.takeProfit, currencyCode: currency))" : ""))
            }
        }
    }
}

/// A trade on the planning board: direction, entry/stop, lots held, its figures and its status menu.
private struct PlanningTradeRow: View {
    let trade: TradeEntity
    let counted: Bool
    let currency: String
    let onStatus: (TradeStatus) -> Void
    let onClosePart: () -> Void

    var body: some View {
        let figures = TradeFigures.of(trade)
        VStack(alignment: .leading, spacing: 6) {
            TradePricesLine(trade: trade, showExit: false)
            HStack(spacing: 12) {
                Text(figures.lots == trade.lots ? lotsText(trade.lots) : String(format: L("web_trade_held_lots"), figures.lots, trade.lots))
                Text("\(String(localized: "field_risk")) \(formatMoney(figures.risk, currencyCode: currency))")
                if let plan = figures.takeProfit {
                    Text("TP \(formatSignedMoney(plan.totalProfit, currencyCode: currency))").foregroundStyle(profitColor(plan.totalProfit))
                }
                if let rr = figures.rewardToRisk { Text(formatRewardToRisk(rr)) }
            }
            .font(.footnote)
            .foregroundStyle(.secondary)
            RealizedLine(trade: trade)
            HStack {
                if trade.isHidden { Label(L("web_action_hide"), systemImage: "eye.slash").font(.footnote).foregroundStyle(.secondary) }
                Spacer()
                TradeStatusMenu(trade: trade, onStatus: onStatus, onClosePart: onClosePart)
            }
        }
        .opacity(counted ? 1 : 0.5)
        .padding(.vertical, 2)
    }
}

/// The insights' texts: a port of the web panel's wording.
@MainActor
private struct InsightText {
    let currency: String
    let limits: InsightThresholds

    func money(_ value: Decimal) -> String { formatMoney(value, currencyCode: currency) }
    func percent(_ value: Decimal) -> String { "\(formatDecimal(value.rounded(scale: 1))) %" }
    func trade(_ trade: TradeEntity) -> String {
        String(format: L("web_insight_trade"), trade.symbol, formatPrice(trade.entryPrice, tick: trade.tick))
    }
    func trades(_ list: [TradeEntity]) -> String { list.map(trade).joined(separator: ", ") }
    func symbols(_ list: [TradeEntity]) -> String {
        var seen = Set<String>()
        return list.map(\.symbol).filter { seen.insert($0).inserted }.joined(separator: ", ")
    }

    func general(_ insight: Insight) -> (title: String, body: String) {
        switch insight.kind {
        case .totalRisk(let risk, let share):
            return (L("web_insight_total_risk_title"),
                    String(format: L("web_insight_total_risk_body"), money(risk), percent(share), percent(limits[.totalRiskWarning])))
        case .margin(let share):
            return (L("web_insight_margin_title"), String(format: L("web_insight_margin_body"), percent(share)))
        case .noTakeProfit(let list):
            return (L("web_insight_no_take_profit_title"),
                    String.localizedStringWithFormat(L("web_insight_no_take_profit_body"), list.count, trades(list)))
        case .concentration(_, _, let list, let share):
            return (L("web_insight_concentration_title"), String(format: L("web_insight_concentration_body"), symbols(list), percent(share)))
        case .offsetting(let group, let list):
            return (L("web_insight_offsetting_title"),
                    String(format: L("web_insight_offsetting_body"), L("web_asset_group_\(group.rawValue)"), trades(list)))
        case .expiring(let symbol, let daysLeft, _):
            guard let daysLeft else { return (L("web_insight_expired_title"), String(format: L("web_insight_expired_body"), symbol)) }
            return (L("web_insight_expiring_title"), daysLeft == 0
                    ? String(format: L("web_insight_expiring_today"), symbol)
                    : String.localizedStringWithFormat(L("web_insight_expiring_body"), daysLeft, symbol))
        case .tradeRisk, .riskOutlier, .lowRewardToRisk:
            let line = tradeLine(insight)
            return (line.title, line.detail)
        }
    }

    func tradeTitle(_ trade: TradeEntity) -> String {
        let side = L(trade.tradeDirection == .long ? "trade_direction_buy" : "trade_direction_sell")
        return "\(InstrumentArtwork.displayName(forFamily: trade.family)) · "
            + String(format: L("web_insight_trade_side"), trade.symbol, side, formatPrice(trade.entryPrice, tick: trade.tick))
    }

    func tradeLine(_ insight: Insight) -> (title: String, detail: String) {
        switch insight.kind {
        case .tradeRisk(let trade, let share):
            return (String(format: L("web_insight_trade_risk_title"), percent(limits[.tradeRisk])),
                    String(format: L("web_insight_trade_risk_short"), money(TradeFigures.of(trade).risk), percent(share)))
        case .riskOutlier(_, let times, let typical):
            return (L("web_insight_outlier_title"),
                    String(format: L("web_insight_outlier_short"), formatDecimal(times.rounded(scale: 1)), money(typical)))
        case .lowRewardToRisk(_, let ratio):
            return (L("web_insight_low_rr_title"), String(format: L("web_insight_low_rr_short"), formatRewardToRisk(ratio)))
        default:
            return (L("web_insight_no_take_profit_title"), L("web_insight_no_take_profit_short"))
        }
    }
}

// MARK: - Sheets

/// The planning's "what if": the deposit trade by trade; every trade starts at its take-profits, a tap
/// on one closes it at its stop instead (and back).
struct PnLSimulationSheet: View {
    @Environment(\.dismiss) private var dismiss
    let trades: [TradeEntity]
    let deposit: Decimal?
    let currency: String
    @State private var stopped: Set<UUID> = []

    var body: some View {
        NavigationStack {
            List {
                if let deposit, deposit > 0, !trades.isEmpty {
                    let path = PnLSimulation.run(start: deposit, trades: trades, stopped: stopped)
                    Section {
                        Chart {
                            LineMark(x: .value("#", 0), y: .value("deposit", (path.start as NSDecimalNumber).doubleValue))
                            ForEach(Array(path.steps.enumerated()), id: \.offset) { index, step in
                                LineMark(x: .value("#", index + 1), y: .value("deposit", (step.deposit as NSDecimalNumber).doubleValue))
                                PointMark(x: .value("#", index + 1), y: .value("deposit", (step.deposit as NSDecimalNumber).doubleValue))
                                    .foregroundStyle(step.outcome == .stopLoss ? Color.red : Color.green)
                            }
                        }
                        .chartYScale(domain: .automatic(includesZero: false))
                        .frame(height: 200)
                        .accessibilityLabel(String(format: L("web_pnl_chart_label"), formatMoney(path.start, currencyCode: currency),
                                                   formatMoney(path.end, currencyCode: currency)))
                        ResultRow(L("web_pnl_start"), formatMoney(path.start, currencyCode: currency))
                        ResultRow(L("web_pnl_end"), formatMoney(path.end, currencyCode: currency))
                        HStack {
                            Text(L("web_pnl_change"))
                            Spacer()
                            Text(formatSignedMoney(path.change, currencyCode: currency)
                                 + (path.changePercent.map { " · \(formatSignedDecimal($0.rounded(scale: 2))) %" } ?? ""))
                                .foregroundStyle(profitColor(path.change))
                        }
                        ResultRow(L("web_pnl_outcomes"), String(format: L("web_pnl_outcomes_value"), path.takeProfitCount, path.stopLossCount))
                        HStack {
                            Button(L("web_pnl_all_take_profit")) { stopped = [] }
                            Spacer()
                            Button(L("web_pnl_all_stop")) { stopped = Set(trades.map(\.id)) }
                        }
                        .buttonStyle(.bordered)
                    } footer: {
                        Text(L("web_pnl_hint") + (path.withoutTakeProfit > 0 ? "\n" + L("web_pnl_without_take_profit") : ""))
                    }
                    Section {
                        ForEach(path.steps) { step in
                            Button {
                                if stopped.contains(step.id) { stopped.remove(step.id) } else { stopped.insert(step.id) }
                            } label: {
                                HStack {
                                    Image(systemName: step.outcome == .stopLoss ? "xmark.circle.fill" : "checkmark.circle.fill")
                                        .foregroundStyle(step.outcome == .stopLoss ? .red : .green)
                                    VStack(alignment: .leading) {
                                        Text("\(step.trade.symbol) · \(L(step.outcome == .stopLoss ? "web_pnl_outcome_stop" : "web_pnl_outcome_take_profit"))")
                                            .foregroundStyle(Color.primary)
                                        Text(String(format: L("web_pnl_deposit_after"), formatMoney(step.deposit, currencyCode: currency)))
                                            .font(.footnote).foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    Text(formatSignedMoney(step.change, currencyCode: currency)).foregroundStyle(profitColor(step.change))
                                }
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityHint(L("web_pnl_brick_hint"))
                        }
                    }
                } else if trades.isEmpty {
                    ContentUnavailableView(L("web_pnl_empty_title"), systemImage: "chart.line.uptrend.xyaxis",
                                           description: Text(L("web_pnl_empty_description")))
                } else {
                    ContentUnavailableView(L("web_pnl_no_deposit_title"), systemImage: "banknote",
                                           description: Text(L("pnl_no_deposit_description")))
                }
            }
            .navigationTitle(Text(L("web_pnl_title")))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button(L("action_close")) { dismiss() } }
            }
        }
    }
}

/// The AI prompt: shown and copied, never sent anywhere.
struct AiPromptSheet: View {
    @Environment(\.dismiss) private var dismiss
    let text: String?
    @State private var copied = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if let text {
                        Text(L("ai_prompt_description")).font(.footnote).foregroundStyle(.secondary)
                        Text(text)
                            .font(.callout.monospaced())
                            .textSelection(.enabled)
                            .padding(12)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 10))
                    } else {
                        Text(L("web_ai_empty")).foregroundStyle(.secondary)
                    }
                }
                .padding()
            }
            .navigationTitle(Text(L("web_ai_title")))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L("action_close")) { dismiss() } }
                if let text {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(L(copied ? "web_ai_copied" : "web_ai_copy")) {
                            #if os(iOS)
                            UIPasteboard.general.string = text
                            #else
                            NSPasteboard.general.clearContents()
                            NSPasteboard.general.setString(text, forType: .string)
                            #endif
                            copied = true
                        }
                        .accessibilityIdentifier("ai.copy")
                    }
                }
            }
        }
    }
}

/// The insights' thresholds: every limit as a field; "Defaults" puts the usual values back. Saved on
/// Done, when every field is valid.
struct InsightThresholdsSheet: View {
    @Environment(\.dismiss) private var dismiss
    let thresholds: InsightThresholds
    let onSave: (InsightThresholds) -> Void
    @State private var texts: [InsightThresholds.Key: String] = [:]

    private static let sections: [(title: String, fields: [(InsightThresholds.Key, String, Bool)])] = [
        ("web_insight_settings_deposit", [
            (.tradeRisk, "web_insight_settings_trade_risk", false),
            (.totalRiskWarning, "web_insight_settings_total_warning", false),
            (.totalRiskCritical, "web_insight_settings_total_critical", false),
            (.marginWarning, "web_insight_settings_margin_warning", false),
            (.marginCritical, "web_insight_settings_margin_critical", false),
        ]),
        ("web_insight_settings_trades", [
            (.outlierTimes, "web_insight_settings_outlier", false),
            (.lowRewardToRisk, "web_insight_settings_reward_to_risk", false),
        ]),
        ("web_insight_settings_instruments", [
            (.concentrationShare, "web_insight_settings_concentration", false),
            (.expiringDays, "web_insight_settings_expiring", true),
        ]),
    ]

    var body: some View {
        let parsed = InsightThresholds.parse(texts)
        let problems: [InsightThresholds.Key: InsightThresholds.Problem] = {
            if case .failure(let failure) = parsed { return failure.problems }
            return [:]
        }()
        NavigationStack {
            Form {
                Section { Text(L("web_insight_settings_note")).font(.footnote).foregroundStyle(.secondary) }
                ForEach(Self.sections, id: \.title) { section in
                    Section(L(section.title)) {
                        ForEach(section.fields, id: \.0) { key, label, days in
                            VStack(alignment: .leading, spacing: 2) {
                                DecimalField(L(label), text: binding(key),
                                             prompt: days ? L("web_insight_settings_days_unit") : nil,
                                             accessibilityID: "insight.\(key.rawValue)")
                                if let problem = problems[key] {
                                    Text(message(key, problem)).font(.footnote).foregroundStyle(.red)
                                }
                            }
                        }
                    }
                }
                Section {
                    Button(L("web_insight_settings_reset")) { texts = Self.texts(.defaults) }
                }
            }
            .navigationTitle(Text(L("web_insight_settings_title")))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(String(localized: "action_cancel")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(L("action_done")) {
                        if case .success(let value) = parsed {
                            onSave(value)
                            dismiss()
                        }
                    }
                    .disabled(!problems.isEmpty)
                }
            }
        }
        .onAppear { texts = Self.texts(thresholds) }
    }

    private static func texts(_ value: InsightThresholds) -> [InsightThresholds.Key: String] {
        Dictionary(uniqueKeysWithValues: InsightThresholds.Key.allCases.map { ($0, formatDecimal(value[$0])) })
    }

    private func binding(_ key: InsightThresholds.Key) -> Binding<String> {
        Binding(get: { texts[key] ?? "" }, set: { texts[key] = $0 })
    }

    private func message(_ key: InsightThresholds.Key, _ problem: InsightThresholds.Problem) -> String {
        switch problem {
        case .notAbove(let other):
            let label = Self.sections.flatMap(\.fields).first { $0.0 == other }?.1 ?? ""
            return String(format: L("web_insight_settings_not_above"), L(label), texts[other] ?? "")
        case .invalid:
            if key == .expiringDays { return L("web_insight_settings_whole_days") }
            if key == .outlierTimes { return L("web_insight_settings_above_one") }
            return L("web_insight_settings_positive")
        }
    }
}
