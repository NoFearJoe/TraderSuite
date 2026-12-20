import SwiftUI
import Core
import ExchangeKit
import Persistence

// MARK: - Completing a trade

/// Completes a trade, or closes a part of an open one (web 2026-11-22, iOS 2026-12-20). Asks for the
/// lots (an open trade: all held by default; fewer keeps it in progress) and an optional exit price:
/// left blank, the part closes without a result, which the stats skip.
struct TradeCompleteSheet: View {
    @Environment(AppEnvironment.self) private var env
    @Environment(\.dismiss) private var dismiss
    let model: TradeJournalViewModel
    let trade: TradeEntity
    /// "Закрыть часть": the lots are required and start blank.
    let partial: Bool

    @State private var lotsText = ""
    @State private var exitText = ""
    @State private var showLotsError = false
    @FocusState private var focused: Bool

    private var held: Int { trade.remainingLots }
    /// Only an open trade closes in parts; a planned one closes whole.
    private var asksLots: Bool { trade.isOpen && held > 1 }

    private var lots: Int? {
        let text = lotsText.trimmingCharacters(in: .whitespaces)
        if text.isEmpty { return partial ? nil : held }
        guard let value = Int(text), value >= 1, value <= held else { return nil }
        return value
    }

    private var preview: Decimal? {
        guard let lots else { return nil }
        return model.previewProfit(for: trade, exitPriceText: exitText, lots: lots)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TradeRowHeader(trade: trade)
                    ResultRow(String(localized: "field_entry_price"), formatPrice(trade.entryPrice, tick: trade.tick))
                    if !asksLots { ResultRow(String(localized: "field_lots"), "\(held)") }
                }
                if asksLots {
                    Section {
                        HStack {
                            Text(String(localized: "field_lots"))
                            Spacer()
                            TextField("\(held)", text: $lotsText)
                                .multilineTextAlignment(.trailing)
                                #if os(iOS)
                                .keyboardType(.numberPad)
                                #endif
                                .accessibilityIdentifier("journal.exitLots")
                        }
                    } footer: {
                        if showLotsError && lots == nil {
                            Text(String(format: L("web_close_lots_error"), held)).foregroundStyle(.red)
                        } else if trade.closedLots > 0 {
                            Text(String(format: L("web_close_lots_hint_partial"), held, trade.lots))
                        } else {
                            Text(String(format: L("web_close_lots_hint"), held))
                        }
                    }
                }
                Section {
                    DecimalField(String(localized: "field_exit_price"), text: $exitText,
                                 accessibilityID: "journal.exitPrice")
                        .focused($focused)
                    if let preview {
                        HStack {
                            Text(L("web_close_result"))
                            Spacer()
                            Text(formatSignedMoney(preview, currencyCode: trade.currencyCode))
                                .fontWeight(.semibold)
                                .foregroundStyle(profitColor(preview))
                        }
                    }
                } footer: {
                    Text(L(partial || (lots ?? held) < held ? "web_close_part_hint" : "web_close_trade_hint")
                         + "\n" + String(localized: "journal_commission_note"))
                }
                if let error = model.errorMessage {
                    Section { Text(error).foregroundStyle(.red).font(.footnote) }
                }
            }
            .navigationTitle(Text(partial ? L("web_close_part_title") : String(localized: "close_trade_title")))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(String(localized: "action_cancel")) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(confirmTitle) { save() }
                        .accessibilityIdentifier("journal.saveClose")
                }
            }
        }
        .task {
            try? await Task.sleep(for: .milliseconds(400))
            focused = true
        }
        #if os(macOS)
        .frame(minWidth: 380, minHeight: 360)
        #endif
    }

    private var confirmTitle: String {
        if let lots, lots < held { return String(format: L("web_action_close_lots"), lots) }
        return L("web_action_complete_trade")
    }

    private func save() {
        guard let lots else {
            showLotsError = true
            return
        }
        let done = lots < held
            ? model.exit(trade, lotsText: String(lots), exitPriceText: exitText)
            : model.changeStatus(trade, to: .closed, exitPriceText: exitText)
        if done {
            if trade.status == .closed {
                env.analytics.log(.tradeClosed, [.exchange: trade.exchangeIDRaw, .symbol: trade.symbol])
            }
            dismiss()
        }
    }
}

// MARK: - Take-profit levels

/// What the take-profit editor shows while a level is typed.
typealias TakeProfitPreviewer = (_ id: UUID?, _ priceText: String, _ lotsText: String) -> TakeProfitInputs.Preview

/// Adds or edits one take-profit level: its price and lots (blank shares the rest evenly), "Все · N"
/// for the lots the other levels don't name, and the level's profit live as it is typed.
struct TakeProfitEditorSheet: View {
    @Environment(\.dismiss) private var dismiss
    let level: TakeProfitInput?
    let currency: String
    let preview: TakeProfitPreviewer
    let onCommit: (_ priceText: String, _ lotsText: String) -> Void
    var hint: String?

    @State private var priceText = ""
    @State private var lotsText = ""
    @FocusState private var focused: Bool

    var body: some View {
        let current = preview(level?.id, priceText, lotsText)
        NavigationStack {
            Form {
                Section {
                    DecimalField(L("web_take_profit_price"), text: $priceText, accessibilityID: "takeProfit.price")
                        .focused($focused)
                    HStack {
                        Text(String(localized: "field_lots"))
                        Spacer()
                        if let free = current.freeLots, free > 0 {
                            Button(String(format: L("web_take_profit_all_lots"), free)) { lotsText = String(free) }
                                .buttonStyle(.bordered)
                                .controlSize(.small)
                                .accessibilityIdentifier("takeProfit.allLots")
                        }
                        TextField("—", text: $lotsText)
                            .multilineTextAlignment(.trailing)
                            .frame(maxWidth: 80)
                            #if os(iOS)
                            .keyboardType(.numberPad)
                            #endif
                            .accessibilityIdentifier("takeProfit.lots")
                    }
                } footer: {
                    Text([L("web_take_profit_lots_hint"), hint].compactMap { $0 }.joined(separator: "\n"))
                }
                Section {
                    previewRow(current)
                }
            }
            .navigationTitle(Text(L("web_take_profit")))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(String(localized: "action_cancel")) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(String(localized: "action_save")) {
                        onCommit(priceText, lotsText)
                        dismiss()
                    }
                    .accessibilityIdentifier("takeProfit.save")
                }
                if level != nil {
                    ToolbarItem(placement: .destructiveAction) {
                        Button(L("action_delete"), role: .destructive) {
                            onCommit("", "")
                            dismiss()
                        }
                    }
                }
            }
        }
        .onAppear {
            priceText = level?.priceText ?? ""
            lotsText = level?.lotsText ?? ""
        }
        .task {
            try? await Task.sleep(for: .milliseconds(400))
            focused = true
        }
    }

    @ViewBuilder
    private func previewRow(_ preview: TakeProfitInputs.Preview) -> some View {
        switch preview.display {
        case .plan(let plan, _) where plan.legs.indices.contains(preview.index):
            let leg = plan.legs[preview.index]
            HStack {
                Text(L("web_field_profit_at_take_profit"))
                Spacer()
                Text("\(Features.lotsText(leg.lots)) · \(formatSignedMoney(leg.profit, currencyCode: currency))")
                    .foregroundStyle(profitColor(leg.profit))
            }
        case .invalid(let message):
            Text(message).foregroundStyle(.red).font(.footnote)
        case .incomplete:
            Text(L("web_take_profit_incomplete")).foregroundStyle(.secondary).font(.footnote)
        default:
            Text(L("web_take_profit_preview_waiting")).foregroundStyle(.secondary).font(.footnote)
        }
    }
}

/// The take-profit rows of a calculator or the trade dialog: each level (tap to edit), then "+".
struct TakeProfitRows: View {
    let levels: [TakeProfitInput]
    let display: TakeProfitDisplay?
    let currency: String
    let tick: Decimal
    let onEdit: (TakeProfitInput?) -> Void

    var body: some View {
        ForEach(Array(levels.enumerated()), id: \.element.id) { index, level in
            Button { onEdit(level) } label: {
                HStack {
                    Text(String(format: L("web_take_profit_numbered"), index + 1)).foregroundStyle(Color.primary)
                    Spacer()
                    Text(levelText(level, index: index)).foregroundStyle(.secondary)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("takeProfit.level.\(index)")
        }
        Button { onEdit(nil) } label: {
            Label(L("web_action_add_take_profit"), systemImage: "plus")
        }
        .buttonStyle(.borderless)
        .accessibilityIdentifier("takeProfit.add")
        if case .plan(let plan, let rewardToRisk) = display {
            HStack {
                Text(L(levels.count > 1 ? "web_field_profit_at_take_profits" : "web_field_profit_at_take_profit"))
                Spacer()
                Text(formatSignedMoney(plan.totalProfit, currencyCode: currency))
                    .fontWeight(.semibold)
                    .foregroundStyle(profitColor(plan.totalProfit))
            }
            if let rewardToRisk {
                ResultRow(L("web_field_reward_to_risk"), formatRewardToRisk(rewardToRisk))
            }
            if plan.unassignedLots > 0 {
                ResultRow(L("web_take_profit_unassigned"), lotsText(plan.unassignedLots))
            }
        } else if case .invalid(let message) = display {
            Text(message).font(.footnote).foregroundStyle(.red)
        } else if case .incomplete = display {
            Text(L("web_take_profit_incomplete")).font(.footnote).foregroundStyle(.secondary)
        }
    }

    private func levelText(_ level: TakeProfitInput, index: Int) -> String {
        let price = parseDecimal(level.priceText).map { formatPrice($0, tick: tick) } ?? level.priceText
        let lots = display?.plan.flatMap { $0.legs.indices.contains(index) ? $0.legs[index].lots : nil }
            ?? Int(level.lotsText.trimmingCharacters(in: .whitespaces))
        return lots.map { "\(price) × \($0)" } ?? price
    }
}

// MARK: - The trade dialog

/// Adds a trade on a contract (planning's "+"), in a chosen status, or edits one in place. Sized like
/// the lot calculator from the selected deposit; no draft.
struct TradeEditorSheet: View {
    @Environment(AppEnvironment.self) private var env
    @Environment(\.dismiss) private var dismiss
    @State private var model: TradeEditorViewModel
    @State private var spec: ContractSpec?
    @State private var specError: String?
    @State private var editingLevel: EditedLevel?
    @State private var showingDepositPicker = false
    let onSaved: () -> Void

    private struct EditedLevel: Identifiable {
        let level: TakeProfitInput?
        var id: String { level?.id.uuidString ?? "new" }
    }

    init(detail: InstrumentDetail, editing: TradeEntity?, depositRisk: Decimal?, onSaved: @escaping () -> Void) {
        _model = State(initialValue: TradeEditorViewModel(detail: detail, editing: editing, depositRisk: depositRisk))
        self.onSaved = onSaved
    }

    private var deposits: [DepositEntity] {
        (try? env.deposits.deposits(forExchange: model.detail.exchange.rawValue, assetClass: .futures)) ?? []
    }
    private var deposit: DepositEntity? { deposits.first { $0.id == env.selectedDepositID } }
    private var currency: String { model.detail.exchange.currencyCode }
    private var calc: LotCalcViewModel { model.calc }
    private var outcome: LotCalcViewModel.Outcome { calc.outcome(depositBalance: deposit?.balance, spec: spec) }

    var body: some View {
        @Bindable var calc = model.calc
        NavigationStack {
            Form {
                Section {
                    TradeRowHeaderTitle(family: model.detail.family, symbol: model.detail.symbol)
                    if model.editing == nil { depositRow }
                    Picker(String(localized: "field_trade_type"), selection: $calc.direction) {
                        Text("trade_direction_buy").tag(TradeDirection.long)
                        Text("trade_direction_sell").tag(TradeDirection.short)
                    }
                    .pickerStyle(.segmented)
                    DecimalField(String(localized: "field_entry_price"), text: $calc.entryText, accessibilityID: "trade.entry")
                    DecimalField(String(localized: "field_stop_loss_price"), text: $calc.stopText, accessibilityID: "trade.stop")
                    RiskSelector(presets: LotCalcViewModel.presetRiskPercents, choice: $calc.riskChoice, customText: $calc.customRiskText)
                    if model.editing == nil {
                        Picker(L("web_trade_status"), selection: $model.status) {
                            Text(L("web_trade_status_planned")).tag(TradeStatus.planned)
                            Text(L("web_trade_status_open")).tag(TradeStatus.open)
                        }
                        .accessibilityIdentifier("trade.statusPicker")
                    }
                } footer: {
                    Text(L("web_trade_dialog_lots_note"))
                }
                resultSection
                Section(L("web_take_profits")) {
                    TakeProfitRows(levels: calc.takeProfits, display: outcome.value?.takeProfit, currency: currency,
                                   tick: spec?.minStep ?? 1) { editingLevel = EditedLevel(level: $0) }
                }
                if let error = model.saveError ?? specError {
                    Section { Text(error).foregroundStyle(.red).font(.footnote) }
                }
            }
            .navigationTitle(Text(L(model.editing == nil ? "web_trade_dialog_add" : "web_trade_dialog_edit")))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(String(localized: "action_cancel")) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(String(localized: "action_save")) { save() }
                        .disabled(model.plan(spec: spec, depositBalance: deposit?.balance, depositID: deposit?.id) == nil)
                        .accessibilityIdentifier("trade.save")
                }
            }
            .sheet(item: $editingLevel) { edited in
                TakeProfitEditorSheet(
                    level: edited.level, currency: currency,
                    preview: { id, price, lots in
                        calc.takeProfitPreview(id: id, priceText: price, lotsText: lots, depositBalance: deposit?.balance, spec: spec)
                    },
                    onCommit: { price, lots in calc.commitTakeProfit(id: edited.level?.id, priceText: price, lotsText: lots) }
                )
            }
        }
        .sheet(isPresented: $showingDepositPicker) {
            DepositPickerSheet(selectedID: deposit?.id) { id in selectDeposit(id) }
        }
        .onAppear(perform: prepareDeposit)
        .task { await loadSpec() }
    }

    /// The deposit the trade is sized from and belongs to: the calculators' selection, changeable here.
    /// With no deposit yet the row asks for one; the picker can create it.
    private var depositRow: some View {
        Button { showingDepositPicker = true } label: {
            HStack {
                Text(L("web_deposit")).foregroundStyle(Color.primary)
                Spacer()
                if let deposit {
                    Text(deposit.name).foregroundStyle(.secondary)
                } else {
                    Text(String(localized: "select_deposit_prompt")).foregroundStyle(.tint)
                }
                Image(systemName: "chevron.right").font(.footnote).foregroundStyle(.tertiary)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("trade.deposit")
    }

    /// A new trade with no deposit picked yet takes the first one, and its default risk.
    private func prepareDeposit() {
        guard model.editing == nil, deposit == nil, let first = deposits.first else { return }
        selectDeposit(first.id)
    }

    private func selectDeposit(_ id: UUID) {
        env.selectedDepositID = id
        if model.editing == nil { calc.applyDepositRisk(deposits.first { $0.id == id }?.defaultRiskPercent) }
    }

    @ViewBuilder
    private var resultSection: some View {
        Section {
            switch outcome {
            case .empty:
                Text(String(localized: "empty_lot_calc_prompt")).foregroundStyle(.secondary).font(.footnote)
            case .invalid(let message):
                Text(message).foregroundStyle(.red).font(.footnote)
            case .value(let result):
                ResultRow(String(localized: "field_lots"), "\(result.lots)")
                ResultRow(String(localized: "field_loss_at_stop"), formatMoney(result.lossAtStop, currencyCode: currency))
                ResultRow(String(localized: "field_margin_short"), formatMoney(result.margin, currencyCode: currency))
                if let held = model.heldFigures(spec: spec, depositBalance: deposit?.balance), let editing = model.editing {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(String(format: L("web_trade_held_lots"), held.lots, result.lots)).fontWeight(.semibold)
                        Text("\(String(localized: "field_risk")) \(formatMoney(held.risk, currencyCode: currency)) · \(String(localized: "field_margin_short")) \(formatMoney(held.margin, currencyCode: currency))")
                            .font(.footnote)
                        if let plan = held.takeProfit {
                            Text("\(L("web_take_profit")) \(formatSignedMoney(plan.totalProfit, currencyCode: currency))").font(.footnote)
                        }
                        Text(L("web_trade_dialog_held_note")).font(.footnote).foregroundStyle(.secondary)
                    }
                    .accessibilityIdentifier("trade.held.\(editing.closedLots)")
                }
            }
        }
    }

    private func loadSpec() async {
        do {
            spec = try await env.specProvider.spec(symbol: model.detail.symbol, exchange: model.detail.exchange)
            specError = nil
        } catch {
            specError = String(localized: "error_load_contract_spec")
        }
    }

    private func save() {
        if model.save(store: env.trades, spec: spec, depositBalance: deposit?.balance, depositID: deposit?.id) {
            env.analytics.log(.tradeSaved, [.exchange: model.detail.exchange.rawValue, .symbol: model.detail.symbol])
            onSaved()
            dismiss()
        }
    }
}

/// The contract a trade dialog is about: its name and symbol.
struct TradeRowHeaderTitle: View {
    let family: String
    let symbol: String

    var body: some View {
        HStack {
            Text(InstrumentArtwork.displayName(forFamily: family)).font(.headline)
            Spacer()
            Text(symbol).foregroundStyle(.secondary)
        }
    }
}
