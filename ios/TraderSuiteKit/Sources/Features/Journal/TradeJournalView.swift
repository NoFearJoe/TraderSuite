import SwiftUI
import Core
import Persistence

/// The journal segment of the futures tab: the period filter, aggregate
/// statistics over closed trades, the open trades (closable with an exit
/// price) and the closed ones with their money result and R-multiple.
/// Rendered as SECTIONS inside the tab's single stable List (see the
/// searchable/nav-bar gotcha); the close sheet and the P&L toolbar entry
/// live on the host screen (`HomeView`).
struct TradeJournalSections: View {
    @Environment(AppEnvironment.self) private var env
    let model: TradeJournalViewModel
    @Binding var period: JournalPeriod
    /// An open trade asked to be closed — the host presents the sheet.
    let onClose: (TradeEntity) -> Void
    /// The P&L chart row was tapped — the host gates the subscription and pushes.
    let onOpenChart: () -> Void

    var body: some View {
        if model.count(for: env.selectedExchange) == 0 {
            emptyStateSection {
                ContentUnavailableView {
                    Label(String(localized: "empty_journal_title"), systemImage: "book")
                } description: {
                    Text("empty_journal_description")
                }
            }
        } else {
            // The filter row stays visible while a period comes up empty, so
            // the user can always switch back to a wider window. A titled,
            // carded section — a second chrome-less segmented control would
            // read as another page switcher.
            Section {
                JournalPeriodPicker(period: $period)
            } header: {
                Text("journal_period_label")
            }
            periodSections
        }
    }

    @ViewBuilder
    private var periodSections: some View {
        let open = model.openTrades(for: env.selectedExchange, period: period)
        let closed = model.closedTrades(for: env.selectedExchange, period: period)
        if open.isEmpty && closed.isEmpty {
            emptyStateSection {
                ContentUnavailableView(
                    String(localized: "journal_period_empty"),
                    systemImage: "calendar.badge.exclamationmark"
                )
            }
        } else {
            if let error = model.errorMessage {
                Section { Text(error).foregroundStyle(.red).font(.footnote) }
            }
            if let stats = model.stats(for: env.selectedExchange, period: period) {
                statsSection(stats)
                chartSection
            }
            if !open.isEmpty {
                Section(String(localized: "section_open_trades")) {
                    ForEach(open) { trade in
                        OpenTradeRow(trade: trade) { onClose(trade) }
                    }
                    .onDelete { offsets in delete(offsets, in: open) }
                }
            }
            if !closed.isEmpty {
                Section(String(localized: "section_closed_trades")) {
                    ForEach(closed) { trade in
                        ClosedTradeRow(trade: trade)
                    }
                    .onDelete { offsets in delete(offsets, in: closed) }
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

    /// Entry to the P&L chart, right under the statistics it expands on.
    /// Subscription-gated by the HOST inside the action (no `proGated`
    /// overlay on list rows — the gesture gotcha); the badge shows the lock.
    private var chartSection: some View {
        Section {
            Button(action: onOpenChart) {
                HStack {
                    Label {
                        Text("pnl_chart_title")
                            .foregroundStyle(Color.primary)
                    } icon: {
                        Image(systemName: "chart.xyaxis.line")
                            .foregroundStyle(Color.accentColor)
                    }
                    Spacer()
                    if !env.subscriptions.isSubscribed {
                        ProBadge()
                    }
                    Image(systemName: "chevron.right")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.secondary)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("journal.pnlChart")
        }
    }

    private func delete(_ offsets: IndexSet, in displayed: [TradeEntity]) {
        for index in offsets where displayed.indices.contains(index) {
            model.delete(displayed[index])
            env.analytics.log(.tradeDeleted, [.exchange: env.selectedExchange.rawValue])
        }
    }

    private func emptyStateSection(@ViewBuilder _ content: () -> some View) -> some View {
        Section {
            content()
                .frame(maxWidth: .infinity, alignment: .center)
                .padding(.vertical, 48)
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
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
            // Muted direction tag: a small colored dot carries the buy/sell
            // signal, the text stays gray — a full colored capsule shouted
            // over the row's actual accent (the money result).
            HStack(spacing: 4) {
                Circle()
                    .fill(trade.tradeDirection == .long ? Color.green : Color.red)
                    .frame(width: 6, height: 6)
                Text(trade.tradeDirection == .long
                    ? String(localized: "trade_direction_buy")
                    : String(localized: "trade_direction_sell"))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            Text(trade.symbol)
                .font(.subheadline)
                .foregroundStyle(.secondary)
        }
    }
}

/// A price in a journal row, prefixed with a small icon that says which price
/// it is: entry (arrow), stop-loss (stop sign) or exit (checkered flag).
/// Deliberately MUTED — outline glyphs in the same gray as the price, so the
/// distinctive shapes still label the numbers without adding a third color to
/// the row (the money result should be the only accent).
private struct PriceTag: View {
    enum Kind {
        case entry, stop, exit

        var icon: String {
            switch self {
            case .entry: return "arrow.right.circle.fill"
            case .stop: return "hand.raised.fill"
            case .exit: return "flag.checkered"
            }
        }

        var titleKey: String {
            switch self {
            case .entry: return "field_entry_price"
            case .stop: return "field_stop_loss_price"
            case .exit: return "field_exit_price"
            }
        }
        
        var tint: Color {
            switch self {
            case .entry: return .blue
            case .stop: return .red
            case .exit: return .indigo
            }
        }
    }

    let kind: Kind
    let price: Decimal
    /// The contract's tick, snapshotted on the trade.
    let tick: Decimal

    var body: some View {
        HStack(spacing: 3) {
            Image(systemName: kind.icon)
                .font(.caption)
                .foregroundStyle(kind.tint.opacity(0.5))
            Text(formatPrice(price, tick: tick))
                .font(.subheadline)
                .foregroundStyle(.primary)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(L(kind.titleKey)) \(formatPrice(price, tick: tick))")
    }
}

/// The prices line of a journal row: tagged prices left, the lot count right.
private struct TradePricesLine: View {
    let trade: TradeEntity
    /// Include the exit price (closed trades).
    let showExit: Bool

    var body: some View {
        HStack(spacing: 12) {
            PriceTag(kind: .entry, price: trade.entryPrice, tick: trade.minStep)
            PriceTag(kind: .stop, price: trade.stopPrice, tick: trade.minStep)
            if showExit, let exit = trade.exitPrice {
                PriceTag(kind: .exit, price: exit, tick: trade.minStep)
            }
            Spacer()
            Text(String.localizedStringWithFormat(
                NSLocalizedString("lots_count_format", comment: ""), trade.lots
            ))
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
                    .fontWeight(.semibold)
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
struct TradeCloseSheet: View {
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
                    ResultRow(String(localized: "field_entry_price"), formatPrice(trade.entryPrice, tick: trade.minStep))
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
    @Previewable @State var period: JournalPeriod = .all
    let env = AppEnvironment.inMemory()
    NavigationStack {
        List {
            TradeJournalSections(
                model: TradeJournalViewModel(store: env.trades),
                period: $period,
                onClose: { _ in },
                onOpenChart: {}
            )
        }
    }
    .environment(env)
}
