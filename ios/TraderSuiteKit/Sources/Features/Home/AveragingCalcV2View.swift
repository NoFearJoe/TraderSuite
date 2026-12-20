import SwiftUI
import Core
import Persistence

/// The redesigned position-averaging screen (2026-07-29), opened INSTEAD of
/// the old `AveragingCalcView` (which is kept as-is). Same visual language as
/// `LotCalcV2View`: no scroll, inline nav bar, a big trailing readout of the
/// lots to ADD at the top, the trade details under it ("—" until a result),
/// problems in a status line above the inputs, and the input block pinned
/// above the keyboard — the open-position legs, the new entry + common stop
/// fields and the compact deposit / risk / trade-type chips.
struct AveragingCalcV2View: View {
    @Environment(AppEnvironment.self) private var env
    let detail: InstrumentDetail

    @State private var model = AveragingCalcViewModel()
    @State private var spec: ContractSpec?
    @State private var isLoadingSpec = false
    @State private var specError: String?
    @State private var showingDepositPicker = false
    @State private var selectedDepositID: UUID?
    @State private var draftLoaded = false
    /// The averaged position is already journaled (same rules as the old
    /// screen — recomputed on appear and on every input change).
    @State private var savedToJournal = false
    @State private var showSaveTradeError = false
    /// The custom-risk popup (a Menu can't host a text field).
    @State private var showCustomRisk = false
    @State private var editingLevel: EditedLevel?

    private struct EditedLevel: Identifiable {
        let level: TakeProfitInput?
        var id: String { level?.id.uuidString ?? "new" }
    }
    /// The leg being edited in the popup; `legID == nil` adds a new one.
    @State private var legEditor: LegEditorTarget?
    @State private var legEntryText = ""
    @State private var legLotsText = ""

    private struct LegEditorTarget: Identifiable {
        let legID: UUID?
        var id: String { legID?.uuidString ?? "new" }
    }

    var body: some View {
        VStack(spacing: 14) {
            resultDisplay
            detailRows
            saveToJournalButton
            Spacer(minLength: 0)
            statusRow
            legsBlock
            fieldsRow
            takeProfitRow
            controlsRow
        }
        .padding(.top, 8)
        .padding(.horizontal, 20)
        .padding(.bottom, 12)
        .dismissKeyboardOnTap()
        .navigationTitle(Text("averaging_title"))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .principal) {
                InstrumentHeaderRow(detail: detail)
            }
            ToolbarItem(placement: .primaryAction) {
                Button(action: clearAll) {
                    Image(systemName: "eraser")
                }
                .disabled(model.draft.isEmpty)
                .accessibilityLabel(Text("action_clear_fields"))
                .accessibilityIdentifier("averaging.clear")
            }
        }
        .sheet(isPresented: $showingDepositPicker) {
            DepositPickerSheet(selectedID: selectedDepositID) { id in
                selectDeposit(id)
            }
        }
        .sheet(item: $editingLevel) { edited in
            TakeProfitEditorSheet(
                level: edited.level, currency: currency,
                preview: { id, price, lots in
                    model.takeProfitPreview(id: id, priceText: price, lotsText: lots,
                                            depositBalance: selectedDeposit?.balance, spec: spec)
                },
                onCommit: { price, lots in model.commitTakeProfit(id: edited.level?.id, priceText: price, lotsText: lots) },
                hint: L("web_take_profit_averaging_hint")
            )
        }
        .alert(Text("field_risk_percent"), isPresented: $showCustomRisk) {
            TextField("0", text: $model.customRiskText)
                #if os(iOS)
                .keyboardType(.decimalPad)
                #endif
            Button(String(localized: "action_done")) { model.riskChoice = .custom }
            Button(String(localized: "action_cancel"), role: .cancel) {}
        }
        .alert(Text("error_save_trade"), isPresented: $showSaveTradeError) {
            Button(String(localized: "action_done"), role: .cancel) {}
        }
        .task { await loadSpec() }
        .trackScreen(.averaging)
        .onChange(of: model.riskChoice) { _, _ in trackRiskSelected() }
        .onChange(of: model.draft) { _, _ in
            refreshSavedToJournal()
            // Persist on EVERY edit (the lot screen's rule) — a
            // disappear-only save loses the inputs when the app is
            // backgrounded/killed straight from this screen.
            saveDraft()
        }
        .onChange(of: selectedDepositID) { _, _ in refreshSavedToJournal() }
        .onAppear {
            prepareDeposit()
            loadDraft()
            stripBlankLegs()
            refreshSavedToJournal()
        }
        .onDisappear {
            trackResult()
            saveDraft()
        }
    }

    // MARK: Result readout

    /// The big trailing number: how many lots to ADD. Always on screen ("0"
    /// until a result — problems surface in `statusRow`).
    private var resultDisplay: some View {
        VStack(alignment: .trailing, spacing: 2) {
            Text("field_add_lots")
                .font(.footnote)
                .foregroundStyle(.secondary)
            Text("\(result?.newLots ?? 0)")
                .font(.system(size: 72, weight: .bold, design: .monospaced))
                .lineLimit(1)
                .minimumScaleFactor(0.3)
                .contentTransition(.numericText())
                .animation(.snappy, value: result?.newLots ?? 0)
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .accessibilityIdentifier("averaging.result")
    }

    /// What blocks the calculation, if anything.
    private var displayError: String? {
        if let specError { return specError }
        if case .invalid(let message) = outcome { return message }
        return nil
    }

    /// Status line right above the inputs: the error (warning icon), or —
    /// while the inputs are incomplete — the fill-in prompt (info icon).
    @ViewBuilder
    private var statusRow: some View {
        if isLoadingSpec {
            HStack(spacing: 8) {
                ProgressView()
                Spacer(minLength: 0)
            }
        } else if let message = displayError {
            Label(message, systemImage: "exclamationmark.triangle.fill")
                .font(.footnote)
                .foregroundStyle(.red)
                .frame(maxWidth: .infinity, alignment: .leading)
        } else if result == nil {
            Label(L("empty_averaging_prompt"), systemImage: "info.circle")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    // MARK: Trade details

    /// The averaged position's details — ALWAYS on screen; dashes until the
    /// calculation produces values.
    private var detailRows: some View {
        VStack(spacing: 6) {
            CalcV2DetailRow(
                L("field_total_lots"),
                result.map { "\($0.totalLots)" } ?? "—"
            )
            CalcV2DetailRow(
                L("field_average_price"),
                result.map { formatPrice($0.averagePrice, tick: spec?.minStep ?? 0) } ?? "—"
            )
            CalcV2DetailRow(
                L("field_loss_at_stop"),
                result.map { moneyWithDepositShare($0.lossAtStop) } ?? "—"
            )
            CalcV2DetailRow(
                L("field_margin_short"),
                result.map { moneyWithDepositShare($0.margin) } ?? "—"
            )
            if let plan = result?.takeProfit.plan, case .plan(_, let rr) = result?.takeProfit {
                CalcV2DetailRow(L(model.takeProfits.count > 1 ? "web_field_profit_at_take_profits" : "web_field_profit_at_take_profit"),
                                moneyWithDepositShare(plan.totalProfit) + (rr.map { " · \(formatRewardToRisk($0))" } ?? ""))
            }
            if let result {
                if !result.canAdd {
                    CalcV2WarningRow("warning_risk_budget_exhausted")
                } else if result.limitedByMargin {
                    CalcV2WarningRow("warning_margin_limited")
                }
            }
        }
    }

    /// "9 612 RUB · 1,92 %" — the amount plus its share of the selected
    /// deposit; the bare amount when no positive balance to relate to.
    private func moneyWithDepositShare(_ amount: Decimal) -> String {
        let money = formatMoney(amount, currencyCode: currency)
        guard let balance = selectedDeposit?.balance, balance > 0 else { return money }
        return "\(money) · \(formatDecimal(amount / balance * 100)) %"
    }

    /// Save the NEW leg as a planned trade (web rule, 2026-12-20) — under the details, hidden while
    /// there is nothing to add. Once saved it reads "Сохранено".
    @ViewBuilder
    private var saveToJournalButton: some View {
        if let plan = currentPlan {
            Button(action: { saveTrade(plan) }) {
                Label(
                    savedToJournal ? L("trade_saved") : L("action_save_trade"),
                    systemImage: savedToJournal ? "checkmark" : "book"
                )
                .fontWeight(.semibold)
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .buttonBorderShape(.roundedRectangle(radius: 12))
            .disabled(savedToJournal)
            .accessibilityIdentifier("averaging.saveTrade")
        }
    }

    /// The take-profit levels for the whole position from the average price, as compact chips.
    private var takeProfitRow: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(Array(model.takeProfits.enumerated()), id: \.element.id) { index, level in
                    Button { editingLevel = EditedLevel(level: level) } label: {
                        Text("\(String(format: L("web_take_profit_short"), index + 1)) · \(level.priceText)"
                             + (level.lotsText.isEmpty ? "" : " × \(level.lotsText)"))
                            .font(.footnote.weight(.semibold))
                            .padding(.horizontal, 10)
                            .padding(.vertical, 6)
                            .background(Color.green.opacity(0.15), in: Capsule())
                            .foregroundStyle(.green)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("takeProfit.level.\(index)")
                }
                Button { editingLevel = EditedLevel(level: nil) } label: {
                    Label(L("web_action_add_take_profit"), systemImage: "plus")
                        .font(.footnote.weight(.semibold))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(.fill.tertiary, in: Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("takeProfit.add")
            }
        }
    }

    // MARK: Open-position legs

    /// The already-open legs as ONE fixed-height row of compact "entry ×
    /// lots" chips (horizontally scrollable) — the full per-leg editor was
    /// squeezing the result block out of the screen. Tapping a chip opens
    /// the edit popup (change / delete); the trailing "+" chip adds a leg
    /// through the same popup.
    private var legsBlock: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("section_open_positions")
                .font(.caption)
                .foregroundStyle(.secondary)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(Array(model.legs.enumerated()), id: \.element.id) { index, leg in
                        Button {
                            legEntryText = leg.entryText
                            legLotsText = leg.lotsText
                            legEditor = LegEditorTarget(legID: leg.id)
                        } label: {
                            legChip(leg)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("averaging.leg.\(index)")
                    }
                    Button {
                        legEntryText = ""
                        legLotsText = ""
                        legEditor = LegEditorTarget(legID: nil)
                    } label: {
                        Label(String(localized: "action_add_position"), systemImage: "plus")
                            .font(.subheadline.weight(.medium))
                            .padding(.horizontal, 12)
                            .padding(.vertical, 9)
                            .background(
                                .fill.tertiary,
                                in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                            )
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("averaging.addLeg")
                }
                .padding(.vertical, 1)
            }
        }
        .alert(
            Text(legEditor?.legID == nil ? "action_add_position" : "averaging_position_alert_title"),
            isPresented: Binding(
                get: { legEditor != nil },
                set: { if !$0 { legEditor = nil } }
            ),
            presenting: legEditor
        ) { editor in
            TextField(String(localized: "field_entry_price"), text: $legEntryText)
                #if os(iOS)
                .keyboardType(.decimalPad)
                #endif
            TextField(String(localized: "field_lots"), text: $legLotsText)
                #if os(iOS)
                .keyboardType(.numberPad)
                #endif
            Button(String(localized: "action_done")) { commitLegEditor(editor) }
            if editor.legID != nil {
                Button(String(localized: "action_delete"), role: .destructive) {
                    deleteLeg(editor)
                }
            }
            Button(String(localized: "action_cancel"), role: .cancel) {}
        }
    }

    /// One chip: "92 500 × 2"; dashes while a part is not set yet.
    private func legChip(_ leg: AveragingCalcViewModel.Leg) -> some View {
        let entry = leg.entryText.trimmingCharacters(in: .whitespaces)
        let lots = leg.lotsText.trimmingCharacters(in: .whitespaces)
        let filled = model.isFilled(leg)
        return Text("\(entry.isEmpty ? "—" : entry) × \(lots.isEmpty ? "—" : lots)")
            .font(.subheadline.weight(.semibold))
            .monospacedDigit()
            .foregroundStyle(filled ? Color.primary : Color.secondary)
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(.fill.tertiary, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    /// "Готово" in the leg popup: update the tapped leg, or append a new one
    /// (blank input is a no-op — nothing worth adding).
    private func commitLegEditor(_ editor: LegEditorTarget) {
        let entry = legEntryText.trimmingCharacters(in: .whitespaces)
        let lots = legLotsText.trimmingCharacters(in: .whitespaces)
        withAnimation(.snappy) {
            if let legID = editor.legID {
                guard let index = model.legs.firstIndex(where: { $0.id == legID }) else { return }
                model.legs[index].entryText = entry
                model.legs[index].lotsText = lots
            } else {
                guard !entry.isEmpty || !lots.isEmpty else { return }
                var leg = AveragingCalcViewModel.Leg()
                leg.entryText = entry
                leg.lotsText = lots
                model.legs.append(leg)
            }
        }
    }

    private func deleteLeg(_ editor: LegEditorTarget) {
        guard let legID = editor.legID else { return }
        withAnimation(.snappy) {
            model.legs.removeAll { $0.id == legID }
        }
    }

    /// The V2 screen shows NO chip while there are no open positions — only
    /// the "+" chip. The shared view model pads an empty leg list with one
    /// blank leg (the OLD screen renders field rows and needs one), so strip
    /// blanks after every point that (re)seeds them.
    private func stripBlankLegs() {
        model.legs.removeAll {
            $0.entryText.trimmingCharacters(in: .whitespaces).isEmpty
                && $0.lotsText.trimmingCharacters(in: .whitespaces).isEmpty
        }
    }

    // MARK: New position + common stop

    private var fieldsRow: some View {
        HStack(spacing: 10) {
            CalcV2PriceField(
                label: L("new_position_label"),
                text: $model.newEntryText,
                accessibilityID: "averaging.newEntry"
            )
            CalcV2PriceField(
                label: L("field_common_stop"),
                text: $model.stopText,
                accessibilityID: "averaging.stop"
            )
        }
    }

    // MARK: Compact controls (deposit / risk / trade type)

    private var controlsRow: some View {
        HStack(spacing: 10) {
            depositControl
            riskControl
            directionControl
        }
    }

    @ViewBuilder
    private var depositControl: some View {
        if deposits.isEmpty {
            // Nothing to pick from a menu — the sheet hosts the add flow.
            Button { showingDepositPicker = true } label: {
                CalcV2ChipLabel(caption: "section_deposit", value: L("select_deposit_prompt"))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("averaging.deposit")
        } else {
            Menu {
                ForEach(deposits) { deposit in
                    Button {
                        selectDeposit(deposit.id)
                    } label: {
                        if deposit.id == selectedDeposit?.id {
                            Label(depositMenuTitle(deposit), systemImage: "checkmark")
                        } else {
                            Text(depositMenuTitle(deposit))
                        }
                    }
                }
                Divider()
                Button { showingDepositPicker = true } label: {
                    Label(L("deposits_title"), systemImage: "ellipsis.circle")
                }
            } label: {
                CalcV2ChipLabel(caption: "section_deposit", value: depositValueText)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("averaging.deposit")
        }
    }

    private func depositMenuTitle(_ deposit: DepositEntity) -> String {
        let money = formatMoney(deposit.balance, currencyCode: deposit.currencyCode)
        return deposit.name.isEmpty ? money : "\(deposit.name) · \(money)"
    }

    private var depositValueText: String {
        guard let deposit = selectedDeposit else { return L("select_deposit_prompt") }
        return formatCompactMoney(deposit.balance)
    }

    private var riskControl: some View {
        Menu {
            ForEach(AveragingCalcViewModel.presetRiskPercents, id: \.self) { percent in
                Button {
                    model.riskChoice = .preset(percent)
                } label: {
                    if model.riskChoice == .preset(percent) {
                        Label(riskTitle(percent), systemImage: "checkmark")
                    } else {
                        Text(riskTitle(percent))
                    }
                }
                .accessibilityIdentifier(
                    "risk.preset.\(NSDecimalNumber(decimal: percent).stringValue)"
                )
            }
            Divider()
            Button { showCustomRisk = true } label: {
                if case .custom = model.riskChoice {
                    Label(L("risk_custom"), systemImage: "checkmark")
                } else {
                    Text(L("risk_custom"))
                }
            }
            .accessibilityIdentifier("risk.custom")
        } label: {
            CalcV2ChipLabel(caption: "field_risk_per_position", value: riskValueText)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("averaging.risk")
    }

    private func riskTitle(_ percent: Decimal) -> String {
        "\(NSDecimalNumber(decimal: percent).stringValue) %"
    }

    private var riskValueText: String {
        if let whole = model.riskWholePercent { return "\(formatDecimal(whole)) %" }
        return L("risk_custom")
    }

    /// Two options only — tapping the chip TOGGLES the direction in place,
    /// no popup; the swap icon signals it.
    private var directionControl: some View {
        Button {
            withAnimation(.snappy) {
                model.direction = model.direction == .long ? .short : .long
            }
        } label: {
            CalcV2ChipLabel(
                caption: "field_trade_type",
                value: model.direction == .long
                    ? L("trade_direction_buy")
                    : L("trade_direction_sell"),
                icon: "arrow.left.arrow.right",
                valueColor: model.direction == .long ? .green : .red
            )
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("averaging.direction")
    }

    // MARK: Analytics (same events as the old screen)

    private func trackRiskSelected() {
        var params: [AnalyticsProperty: String] = [
            .screen: AnalyticsScreen.averaging.rawValue,
            .exchange: detail.exchange.rawValue,
            .isPreset: { if case .preset = model.riskChoice { return "true" } else { return "false" } }(),
        ]
        if let whole = model.riskWholePercent {
            params[.riskPercent] = NSDecimalNumber(decimal: whole).stringValue
        }
        env.analytics.log(.riskSelected, params)
    }

    private func trackResult() {
        guard let result else { return }
        env.analytics.log(.averagingCalculated, [
            .exchange: detail.exchange.rawValue,
            .symbol: detail.symbol,
            .lots: String(result.totalLots),
        ])
    }

    // MARK: Outcome

    private var outcome: AveragingCalcViewModel.Outcome {
        model.outcome(depositBalance: selectedDeposit?.balance, spec: spec)
    }

    private var result: AveragingDisplay? {
        if case .value(let value) = outcome { return value }
        return nil
    }

    // MARK: Journal (same rules as the old screen)

    private var currentPlan: TradePlan? {
        model.plan(detail: detail, spec: spec, depositBalance: selectedDeposit?.balance, depositID: selectedDeposit?.id)
    }

    /// The deposit's planned or in-progress trade on the new leg's entry and the common stop.
    private var journaledTrade: TradeEntity? {
        guard let entry = parseDecimal(model.newEntryText), let stop = parseDecimal(model.stopText) else { return nil }
        return try? env.trades.activeTrade(
            exchangeIDRaw: detail.exchange.rawValue,
            symbol: detail.symbol,
            directionRaw: model.direction.journalRawValue,
            entryPrice: entry,
            stopPrice: stop,
            depositID: selectedDeposit?.id
        )
    }

    private func refreshSavedToJournal() {
        savedToJournal = journaledTrade != nil
    }

    private func saveTrade(_ plan: TradePlan) {
        guard journaledTrade == nil else {
            savedToJournal = true
            return
        }
        do {
            try TradeJournal.save(env.trades, plan: plan)
            savedToJournal = true
            env.analytics.log(.tradeSaved, [
                .exchange: detail.exchange.rawValue,
                .symbol: detail.symbol,
                .lots: String(plan.lots),
            ])
        } catch {
            showSaveTradeError = true
        }
    }

    /// Size from another deposit, taking its default risk when it has one.
    private func selectDeposit(_ id: UUID) {
        selectedDepositID = id
        env.selectedDepositID = id
        model.applyDepositRisk(selectedDeposit?.defaultRiskPercent)
    }

    // MARK: Deposits

    private var deposits: [DepositEntity] {
        (try? env.deposits.deposits(forExchange: detail.exchange.rawValue, assetClass: .futures)) ?? []
    }

    private var selectedDeposit: DepositEntity? {
        deposits.first { $0.id == selectedDepositID } ?? deposits.first
    }

    private var currency: String {
        selectedDeposit?.currencyCode ?? detail.exchange.currencyCode
    }

    private func prepareDeposit() {
        if selectedDepositID == nil {
            selectedDepositID = env.selectedDepositID ?? deposits.first?.id
        }
        env.selectedDepositID = selectedDepositID
    }

    // MARK: Draft persistence (shared with the old screen — same kind/key)

    private func loadDraft() {
        guard let entity = try? env.calcDrafts.draft(
                exchangeIDRaw: detail.exchange.rawValue,
                symbol: detail.symbol,
                kindRaw: CalcKind.averaging.rawValue),
              let draft = try? JSONDecoder().decode(AveragingCalcDraft.self, from: entity.payload)
        else {
            model.applyDepositRisk(selectedDeposit?.defaultRiskPercent)
            return
        }
        model.apply(draft)
        draftLoaded = true
    }

    private func saveDraft() {
        let draft = model.draft
        if draft.isEmpty {
            try? env.calcDrafts.delete(
                exchangeIDRaw: detail.exchange.rawValue, symbol: detail.symbol, kindRaw: CalcKind.averaging.rawValue)
        } else if let data = try? JSONEncoder().encode(draft) {
            try? env.calcDrafts.save(
                exchangeIDRaw: detail.exchange.rawValue, symbol: detail.symbol,
                kindRaw: CalcKind.averaging.rawValue, payload: data)
        }
    }

    private func clearAll() {
        model.clear()
        stripBlankLegs()   // clear() re-seeds one blank leg for the old screen
        draftLoaded = false
        try? env.calcDrafts.delete(
            exchangeIDRaw: detail.exchange.rawValue, symbol: detail.symbol, kindRaw: CalcKind.averaging.rawValue)
    }

    // MARK: Loading

    private func loadSpec() async {
        isLoadingSpec = true
        specError = nil
        defer { isLoadingSpec = false }
        do {
            spec = try await env.specProvider.spec(symbol: detail.symbol, exchange: detail.exchange)
        } catch {
            specError = L("error_load_contract_spec")
        }
    }
}
