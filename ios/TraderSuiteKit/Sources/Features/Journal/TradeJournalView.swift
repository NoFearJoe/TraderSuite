import SwiftUI
import Core
import Persistence

/// A request the journal hands to its host screen (`HomeView`), which presents the sheets.
enum TradeAction: Identifiable {
    /// Complete the trade (every held lot) with an optional exit price.
    case complete(TradeEntity)
    /// Close a part of an open trade.
    case closePart(TradeEntity)
    /// Edit the trade's plan in the trade dialog.
    case edit(TradeEntity)

    var id: String {
        switch self {
        case .complete(let trade): return "complete-\(trade.id)"
        case .closePart(let trade): return "part-\(trade.id)"
        case .edit(let trade): return "edit-\(trade.id)"
        }
    }
}

/// The journal segment of the futures tab (web rules, iOS 2026-12-20): the selected deposit's trades
/// by status — in progress, planned, completed — with the summary over a period on top. Rendered as
/// SECTIONS inside the tab's single stable List (see the searchable/nav-bar gotcha); the sheets and
/// the P&L chart entry live on the host screen (`HomeView`).
struct TradeJournalSections: View {
    @Environment(AppEnvironment.self) private var env
    let model: TradeJournalViewModel
    @Binding var period: JournalPeriod
    let onAction: (TradeAction) -> Void
    /// The P&L chart row was tapped — the host gates the subscription and pushes.
    let onOpenChart: () -> Void
    /// "Open in calculator" — the host loads the trade into the lot calculator's draft and pushes it.
    let onOpenInCalculator: (TradeEntity) -> Void

    @State private var deleting: TradeEntity?

    private var deposits: [DepositEntity] {
        (try? env.deposits.deposits(forExchange: env.selectedExchange.rawValue)) ?? []
    }

    private var deposit: DepositEntity? { env.selectedDeposit() }

    var body: some View {
        let trades = model.trades(for: env.selectedExchange, deposit: deposit, among: deposits)
        JournalDepositSection(deposits: deposits)
        if trades.isEmpty {
            emptyStateSection {
                ContentUnavailableView {
                    Label(String(localized: "empty_journal_title"), systemImage: "book")
                } description: {
                    Text(L("web_journal_empty_planned"))
                }
            }
        } else {
            if let error = model.errorMessage {
                Section { Text(error).foregroundStyle(.red).font(.footnote) }
            }
            JournalSummarySections(
                summary: model.summary(for: env.selectedExchange, deposit: deposit, among: deposits, period: period),
                period: $period,
                currency: env.selectedExchange.currencyCode
            )
            chartSection
            let board = JournalBoard.build(trades)
            tradeSection("web_trade_section_open", board.open)
            tradeSection("web_trade_section_planned", board.planned)
            tradeSection("web_trade_section_closed", board.closed)
        }
        Color.clear.frame(height: 0)
            .listRowBackground(Color.clear)
            .confirmationDialog(L("web_delete_trade_title"), isPresented: deletingBinding, titleVisibility: .visible) {
                Button(L("action_delete"), role: .destructive) {
                    if let deleting {
                        model.delete(deleting)
                        env.analytics.log(.tradeDeleted, [.exchange: env.selectedExchange.rawValue])
                    }
                }
            }
    }

    private var deletingBinding: Binding<Bool> {
        Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } })
    }

    @ViewBuilder
    private func tradeSection(_ titleKey: String, _ list: [TradeEntity]) -> some View {
        if !list.isEmpty {
            Section(L(titleKey)) {
                ForEach(list) { trade in
                    JournalTradeRow(trade: trade, onStatus: { status in changeStatus(trade, to: status) },
                                    onAction: onAction)
                        .contextMenu { menu(trade) }
                        .swipeActions(edge: .trailing) {
                            Button(role: .destructive) { deleting = trade } label: {
                                Label(L("action_delete"), systemImage: "trash")
                            }
                        }
                }
            }
        }
    }

    /// The row's "more" actions: edit (not once completed), breakeven (in progress), open in the
    /// calculator, delete (confirmed).
    @ViewBuilder
    private func menu(_ trade: TradeEntity) -> some View {
        TradeMenuItems(trade: trade, model: model, onAction: onAction, onOpenInCalculator: onOpenInCalculator,
                       onDelete: { deleting = trade })
    }

    private func changeStatus(_ trade: TradeEntity, to status: TradeStatus) {
        switch status {
        case .open:
            model.changeStatus(trade, to: .open)
        case .closed:
            onAction(.complete(trade))
        case .planned:
            break
        }
    }

    /// Entry to the P&L chart, right under the summary it expands on. Subscription-gated by the HOST
    /// inside the action (no `proGated` overlay on list rows — the gesture gotcha); the badge shows it.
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

/// The deposit the journal and the planning show: ONE selection per exchange, shared with the
/// calculators (`AppEnvironment.selectedDepositID`). Shown only with more than one deposit.
struct JournalDepositSection: View {
    @Environment(AppEnvironment.self) private var env
    let deposits: [DepositEntity]

    var body: some View {
        if deposits.count > 1, let selected = env.selectedDeposit() {
            Section {
                Menu {
                    ForEach(deposits) { deposit in
                        Button {
                            env.selectedDepositID = deposit.id
                        } label: {
                            if deposit.id == selected.id { Label(deposit.name, systemImage: "checkmark") } else { Text(deposit.name) }
                        }
                    }
                } label: {
                    HStack {
                        Text(L("web_deposit"))
                            .foregroundStyle(Color.primary)
                        Spacer()
                        Text(selected.name)
                        Image(systemName: "chevron.up.chevron.down")
                            .font(.footnote)
                    }
                }
                .accessibilityIdentifier("journal.depositSwitch")
            }
        }
    }
}

/// The items of a trade's "more" menu, shared by the journal and the planning screen.
struct TradeMenuItems: View {
    let trade: TradeEntity
    let model: TradeJournalViewModel
    let onAction: (TradeAction) -> Void
    let onOpenInCalculator: (TradeEntity) -> Void
    let onDelete: () -> Void

    var body: some View {
        if trade.isActive {
            Button { onAction(.edit(trade)) } label: { Label(L("action_edit"), systemImage: "pencil") }
        }
        if trade.isOpen {
            Button { model.setBreakeven(trade, !trade.stopAtBreakeven) } label: {
                Label(L(trade.stopAtBreakeven ? "web_action_breakeven_undo" : "web_action_breakeven"),
                      systemImage: trade.stopAtBreakeven ? "shield.slash" : "checkmark.shield")
            }
        }
        Button { onOpenInCalculator(trade) } label: {
            Label(L("web_action_open_in_calculator"), systemImage: "plus.forwardslash.minus")
        }
        Button(role: .destructive, action: onDelete) { Label(L("action_delete"), systemImage: "trash") }
    }
}

/// A trade's status as a menu: the statuses it may move to; "Закрыть часть" for an open trade with
/// more than one lot held.
struct TradeStatusMenu: View {
    let trade: TradeEntity
    let onStatus: (TradeStatus) -> Void
    let onClosePart: () -> Void

    var body: some View {
        Menu {
            ForEach(trade.status.next, id: \.self) { status in
                Button(L(status == .closed ? "web_action_complete_trade" : TradeStatusMenu.titleKey(status))) { onStatus(status) }
            }
            if trade.isOpen && trade.remainingLots > 1 {
                Button(L("web_action_close_part"), action: onClosePart)
            }
        } label: {
            HStack(spacing: 4) {
                Text(L(Self.titleKey(trade.status)))
                Image(systemName: "chevron.down").font(.caption2.weight(.semibold))
            }
            .font(.footnote.weight(.semibold))
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(Self.tint(trade.status).opacity(0.15), in: Capsule())
            .foregroundStyle(Self.tint(trade.status))
        }
        .disabled(trade.status.next.isEmpty)
        .accessibilityLabel(L("web_trade_status"))
        .accessibilityIdentifier("trade.status")
    }

    static func titleKey(_ status: TradeStatus) -> String {
        switch status {
        case .planned: return "web_trade_status_planned"
        case .open: return "web_trade_status_open"
        case .closed: return "web_trade_status_closed"
        }
    }

    static func tint(_ status: TradeStatus) -> Color {
        switch status {
        case .planned: return .orange
        case .open: return .accentColor
        case .closed: return .secondary
        }
    }
}

/// A journal row: the contract and the plan; the status (switchable) and, once completed, the result.
private struct JournalTradeRow: View {
    let trade: TradeEntity
    let onStatus: (TradeStatus) -> Void
    let onAction: (TradeAction) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            TradeRowHeader(trade: trade)
            TradePricesLine(trade: trade, showExit: trade.status == .closed)
            if !trade.takeProfits.isEmpty {
                Text("TP " + trade.takeProfits.map { formatPrice($0.price, tick: trade.tick) }.joined(separator: " · "))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            if trade.exits.count > 1 || (trade.exits.count == 1 && trade.status != .closed) {
                Text(L("web_trade_exits") + ": " + trade.exits.map { exit in
                    lotsText(exit.lots) + " × " + (exit.price.map { formatPrice($0, tick: trade.tick) } ?? L("web_trade_exit_no_price"))
                }.joined(separator: " · "))
                .font(.footnote)
                .foregroundStyle(.secondary)
                .accessibilityIdentifier("journal.trade.exits")
            }
            if trade.status != .closed { RealizedLine(trade: trade) }
            HStack {
                Text(formatDate(trade.status == .closed ? (trade.closedAt ?? trade.openedAt) : trade.openedAt))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                Spacer()
                if trade.status == .closed {
                    Text(resultText)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(trade.profit.map(profitColor) ?? .secondary)
                } else {
                    TradeStatusMenu(trade: trade, onStatus: onStatus, onClosePart: { onAction(.closePart(trade)) })
                }
            }
        }
        .padding(.vertical, 2)
    }

    /// "+2 970 RUB · +1,9 R", or "Без результата".
    private var resultText: String {
        guard let profit = trade.profit else { return L("web_trade_no_result") }
        let money = formatSignedMoney(profit, currencyCode: trade.currencyCode)
        guard let r = TradePerformance.rMultiple(profit: profit, plannedRisk: trade.plannedRisk) else { return money }
        return "\(money) · \(formatSignedDecimal(r.rounded(scale: 2))) R"
    }
}

/// An open trade closed in part: "Закрыто 3 из 10" and what those parts booked.
struct RealizedLine: View {
    let trade: TradeEntity

    var body: some View {
        if let realized = TradeJournal.realized(trade) {
            HStack {
                Text(String(format: L("web_trade_closed_part"), realized.lots, trade.lots))
                    .foregroundStyle(.secondary)
                Spacer()
                if let profit = realized.profit {
                    Text(formatSignedMoney(profit, currencyCode: trade.currencyCode))
                        .foregroundStyle(profitColor(profit))
                }
            }
            .font(.footnote)
            .accessibilityIdentifier("trade.realized")
        }
    }
}

/// "5 лотов", pluralized.
func lotsText(_ lots: Int) -> String {
    String.localizedStringWithFormat(NSLocalizedString("lots_count_format", comment: ""), lots)
}

extension TradeEntity {
    /// The tick a trade's prices show with: its snapshot.
    var tick: Decimal { minStep > 0 ? minStep : 1 }
}

// MARK: - Rows

/// Shared first line of a journal row: instrument name, direction, symbol.
struct TradeRowHeader: View {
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
struct TradePricesLine: View {
    let trade: TradeEntity
    /// Include the exit price (closed trades).
    let showExit: Bool

    var body: some View {
        HStack(spacing: 12) {
            PriceTag(kind: .entry, price: trade.entryPrice, tick: trade.minStep)
            if trade.atBreakeven {
                Text(L("web_trade_breakeven"))
                    .font(.subheadline)
                    .foregroundStyle(.green)
            } else {
                PriceTag(kind: .stop, price: trade.stopPrice, tick: trade.minStep)
            }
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
                onAction: { _ in },
                onOpenChart: {},
                onOpenInCalculator: { _ in }
            )
        }
    }
    .environment(env)
}
