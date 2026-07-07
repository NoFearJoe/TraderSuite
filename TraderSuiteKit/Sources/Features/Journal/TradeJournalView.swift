import SwiftUI
import Core
import Persistence

/// Trade journal for the currently selected exchange: aggregate statistics over
/// closed trades, the open trades (closable with an exit price), and the closed
/// ones with their money result and R-multiple. Pushed from the home toolbar.
struct TradeJournalView: View {
    @Environment(AppEnvironment.self) private var env
    @State private var model: TradeJournalViewModel?
    @State private var closingTrade: TradeEntity?
    @State private var period: JournalPeriod = .all

    var body: some View {
        Group {
            if let model {
                content(model)
            } else {
                ProgressView()
            }
        }
        .navigationTitle(Text("journal_title"))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                NavigationLink(value: HomeRoute.pnlChart(period)) {
                    Image(systemName: "chart.xyaxis.line")
                        .proTinted(!env.subscriptions.isSubscribed)
                }
                .proGated(!env.subscriptions.isSubscribed, feature: .pnlChart)
                .accessibilityLabel(Text("pnl_chart_title"))
                .accessibilityIdentifier("journal.pnlChart")
            }
        }
        .sheet(item: $closingTrade) { trade in
            if let model {
                TradeCloseSheet(model: model, trade: trade)
            }
        }
        .trackScreen(.journal)
        .task { if model == nil { model = TradeJournalViewModel(store: env.trades) } }
    }

    @ViewBuilder
    private func content(_ model: TradeJournalViewModel) -> some View {
        if model.count(for: env.selectedExchange) == 0 {
            ContentUnavailableView {
                Label(String(localized: "empty_journal_title"), systemImage: "book")
            } description: {
                Text("empty_journal_description")
            }
        } else {
            // The filter row stays visible while a period comes up empty, so the
            // user can always switch back to a wider window.
            VStack(spacing: 0) {
                JournalPeriodPicker(period: $period)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 8)
                periodContent(model)
            }
        }
    }

    @ViewBuilder
    private func periodContent(_ model: TradeJournalViewModel) -> some View {
        let open = model.openTrades(for: env.selectedExchange, period: period)
        let closed = model.closedTrades(for: env.selectedExchange, period: period)
        if open.isEmpty && closed.isEmpty {
            ContentUnavailableView(
                String(localized: "journal_period_empty"),
                systemImage: "calendar.badge.exclamationmark"
            )
        } else {
            List {
                if let error = model.errorMessage {
                    Section { Text(error).foregroundStyle(.red).font(.footnote) }
                }
                if let stats = model.stats(for: env.selectedExchange, period: period) {
                    statsSection(stats)
                }
                if !open.isEmpty {
                    Section(String(localized: "section_open_trades")) {
                        ForEach(open) { trade in
                            OpenTradeRow(trade: trade) { closingTrade = trade }
                        }
                        .onDelete { offsets in delete(offsets, in: open, model: model) }
                    }
                }
                if !closed.isEmpty {
                    Section(String(localized: "section_closed_trades")) {
                        ForEach(closed) { trade in
                            ClosedTradeRow(trade: trade)
                        }
                        .onDelete { offsets in delete(offsets, in: closed, model: model) }
                    }
                }
            }
        }
    }

    private func statsSection(_ stats: JournalStats) -> some View {
        Section(String(localized: "section_statistics")) {
            ResultRow(String(localized: "field_trades_count"), "\(stats.closedCount)")
            ResultRow(
                String(localized: "field_winrate"),
                "\(stats.winCount) (\(formatDecimal(stats.winRatePercent)) %)"
            )
            HStack {
                Text("field_total_result")
                Spacer()
                Text(formatSignedMoney(stats.totalProfit, currencyCode: env.selectedExchange.currencyCode))
                    .foregroundStyle(profitColor(stats.totalProfit))
            }
            if let averageR = stats.averageR {
                HStack {
                    Text("field_average_r")
                    Spacer()
                    Text("\(formatSignedDecimal(averageR)) R")
                        .foregroundStyle(profitColor(averageR))
                }
            }
        }
    }

    private func delete(_ offsets: IndexSet, in displayed: [TradeEntity], model: TradeJournalViewModel) {
        for index in offsets where displayed.indices.contains(index) {
            model.delete(displayed[index])
            env.analytics.log(.tradeDeleted, [.exchange: env.selectedExchange.rawValue])
        }
    }
}

// MARK: - Period filter

/// The time-window filter row shared by the journal and the P&L chart. One
/// segmented control above everything it scopes.
struct JournalPeriodPicker: View {
    @Binding var period: JournalPeriod

    var body: some View {
        Picker(String(localized: "journal_period_label"), selection: $period) {
            ForEach(JournalPeriod.allCases, id: \.self) { period in
                Text(period.titleKey).tag(period)
            }
        }
        .pickerStyle(.segmented)
        .accessibilityIdentifier("journal.period")
    }
}

extension JournalPeriod {
    /// Segment label. Short on purpose — four segments share one row.
    var titleKey: LocalizedStringKey {
        switch self {
        case .all: return "journal_period_all"
        case .month: return "journal_period_month"
        case .week: return "journal_period_week"
        case .today: return "journal_period_today"
        }
    }
}

// MARK: - Rows

/// Shared first line of a journal row: instrument name, direction, symbol.
private struct TradeRowHeader: View {
    let trade: TradeEntity

    var body: some View {
        HStack(spacing: 8) {
            Text(InstrumentArtwork.displayName(forFamily: trade.family))
                .font(.headline)
            Text(trade.tradeDirection == .long
                ? String(localized: "trade_direction_buy")
                : String(localized: "trade_direction_sell"))
                .font(.caption.weight(.semibold))
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(
                    (trade.tradeDirection == .long ? Color.green : Color.red).opacity(0.15),
                    in: Capsule()
                )
                .foregroundStyle(trade.tradeDirection == .long ? .green : .red)
            Spacer()
            Text(trade.symbol)
                .font(.subheadline)
                .foregroundStyle(.secondary)
        }
    }
}

/// A price in a journal row, prefixed with a small colored icon that says which
/// price it is: entry (blue arrow), stop-loss (red stop sign) or exit
/// (checkered flag). Keeps open and closed rows visually distinguishable.
private struct PriceTag: View {
    enum Kind {
        case entry, stop, exit

        var icon: String {
            switch self {
            case .entry: return "arrow.right.circle.fill"
            case .stop: return "octagon.fill"
            case .exit: return "flag.checkered.circle.fill"
            }
        }

        var tint: Color {
            switch self {
            case .entry: return .blue
            case .stop: return .red
            case .exit: return .indigo
            }
        }

        var titleKey: String {
            switch self {
            case .entry: return "field_entry_price"
            case .stop: return "field_stop_loss_price"
            case .exit: return "field_exit_price"
            }
        }
    }

    let kind: Kind
    let price: Decimal

    var body: some View {
        HStack(spacing: 3) {
            Image(systemName: kind.icon)
                .font(.caption)
                .foregroundStyle(kind.tint)
            Text(formatDecimal(price))
                .font(.subheadline)
                .foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(L(kind.titleKey)) \(formatDecimal(price))")
    }
}

/// The prices line of a journal row: tagged prices left, the lot count right.
private struct TradePricesLine: View {
    let trade: TradeEntity
    /// Include the exit price (closed trades).
    let showExit: Bool

    var body: some View {
        HStack(spacing: 12) {
            PriceTag(kind: .entry, price: trade.entryPrice)
            PriceTag(kind: .stop, price: trade.stopPrice)
            if showExit, let exit = trade.exitPrice {
                PriceTag(kind: .exit, price: exit)
            }
            Spacer()
            Text("\(trade.lots) \(String(localized: "inline_lot"))")
                .font(.subheadline)
                .foregroundStyle(.secondary)
        }
        .lineLimit(1)
        .minimumScaleFactor(0.8)
    }
}

/// An open trade: the plan (tagged entry + stop prices, lots, planned risk) and
/// a close button.
private struct OpenTradeRow: View {
    let trade: TradeEntity
    let onClose: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            TradeRowHeader(trade: trade)
            TradePricesLine(trade: trade, showExit: false)
            HStack {
                Text("\(String(localized: "field_risk")) \(formatMoney(trade.plannedRisk, currencyCode: trade.currencyCode)) · \(formatDate(trade.openedAt))")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                Spacer()
                Button(String(localized: "action_close_trade"), action: onClose)
                    .buttonStyle(.bordered)
                    .buttonBorderShape(.capsule)
                    .controlSize(.small)
                    .accessibilityIdentifier("journal.closeTrade")
            }
        }
        .padding(.vertical, 2)
    }
}

/// A closed trade: tagged entry + stop + exit prices, then the money result
/// (colored) with its R-multiple.
private struct ClosedTradeRow: View {
    let trade: TradeEntity

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            TradeRowHeader(trade: trade)
            TradePricesLine(trade: trade, showExit: true)
            HStack {
                Text(formatDate(trade.openedAt))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                Spacer()
                Text(resultText)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(profitColor(trade.profit ?? 0))
            }
        }
        .padding(.vertical, 2)
    }

    /// "+2 970 RUB · +1,9 R" — the R part only when the planned risk was positive.
    private var resultText: String {
        let money = formatSignedMoney(trade.profit ?? 0, currencyCode: trade.currencyCode)
        guard let r = TradePerformance.rMultiple(profit: trade.profit ?? 0, plannedRisk: trade.plannedRisk) else {
            return money
        }
        return "\(money) · \(formatSignedDecimal(r)) R"
    }
}

// MARK: - Close sheet

/// Asks for the exit price and shows the live money result (commission included)
/// before persisting the close.
private struct TradeCloseSheet: View {
    @Environment(AppEnvironment.self) private var env
    @Environment(\.dismiss) private var dismiss
    let model: TradeJournalViewModel
    let trade: TradeEntity

    @State private var exitText = ""
    @FocusState private var exitFocused: Bool

    private var preview: Decimal? {
        model.previewProfit(for: trade, exitPriceText: exitText)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TradeRowHeader(trade: trade)
                    ResultRow(String(localized: "field_entry_price"), formatDecimal(trade.entryPrice))
                    ResultRow(String(localized: "field_lots"), "\(trade.lots)")
                }
                Section {
                    DecimalField(String(localized: "field_exit_price"), text: $exitText,
                                 accessibilityID: "journal.exitPrice")
                        .focused($exitFocused)
                    if let preview {
                        HStack {
                            Text("field_result")
                            Spacer()
                            Text(formatSignedMoney(preview, currencyCode: trade.currencyCode))
                                .fontWeight(.semibold)
                                .foregroundStyle(profitColor(preview))
                        }
                    }
                } footer: {
                    Text("journal_commission_note")
                }
            }
            .navigationTitle(Text("close_trade_title"))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(String(localized: "action_cancel")) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(String(localized: "action_save")) { save() }
                        .disabled(preview == nil)
                        .accessibilityIdentifier("journal.saveClose")
                }
            }
        }
        .task {
            try? await Task.sleep(for: .milliseconds(400))
            exitFocused = true
        }
        #if os(macOS)
        .frame(minWidth: 380, minHeight: 360)
        #endif
    }

    private func save() {
        if model.close(trade, exitPriceText: exitText) {
            env.analytics.log(.tradeClosed, [
                .exchange: trade.exchangeIDRaw, .symbol: trade.symbol,
            ])
            dismiss()
        }
    }
}

// MARK: - Formatting helpers

/// Money with an explicit sign for trade results: "+1 250 RUB" / "-300 RUB".
@MainActor
func formatSignedMoney(_ amount: Decimal, currencyCode: String) -> String {
    let formatted = formatMoney(abs(amount), currencyCode: currencyCode)
    if amount > 0 { return "+\(formatted)" }
    if amount < 0 { return "-\(formatted)" }
    return formatted
}

/// A plain number with an explicit sign, for R-multiples.
@MainActor
func formatSignedDecimal(_ value: Decimal) -> String {
    let formatted = formatDecimal(abs(value))
    if value > 0 { return "+\(formatted)" }
    if value < 0 { return "-\(formatted)" }
    return formatted
}

/// Green for profit, red for loss, secondary for a flat result.
func profitColor(_ value: Decimal) -> Color {
    if value > 0 { return .green }
    if value < 0 { return .red }
    return .secondary
}

#Preview {
    NavigationStack {
        TradeJournalView()
    }
    .environment(AppEnvironment.inMemory())
}
