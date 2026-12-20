import SwiftUI
import Core
import Persistence

/// The redesigned lot-sizing screen (2026-07-27), opened INSTEAD of the old
/// `LotCalcView` (which is kept as-is): a calculator-style layout that fits
/// entirely above the keyboard — NO scroll view.
///
/// Top to bottom: a big trailing result readout (the Apple Calculator look;
/// errors render in the same spot), the trade details (loss at the stop, ГО),
/// one row with the entry/stop price fields and one row of compact controls
/// (deposit / risk / trade type) that show ONLY the selected option — the
/// alternatives pop up on tap (Menu). Saving to the journal moved to the
/// navigation bar. The nav bar itself matches the old screen.
struct LotCalcV2View: View {
    @Environment(AppEnvironment.self) private var env
    let detail: InstrumentDetail

    @State private var model = LotCalcViewModel()
    @State private var spec: ContractSpec?
    @State private var isLoadingSpec = false
    @State private var specError: String?
    @State private var showingDepositPicker = false
    @State private var selectedDepositID: UUID?
    @State private var draftLoaded = false
    /// The current inputs are already in the journal as an open trade (see
    /// `LotCalcView.savedToJournal` — same duplicate-detection rules).
    @State private var savedToJournal = false
    @State private var showSaveTradeError = false
    @State private var showDeleteTradeError = false
    /// The custom-risk popup (a Menu can't host a text field).
    @State private var showCustomRisk = false
    /// The take-profit level being edited (nil id = a new one).
    @State private var editingLevel: EditedLevel?
    /// Completing the journaled trade from here asks for the exit price.
    @State private var completing: TradeEntity?
    @State private var journalModel: TradeJournalViewModel?

    private struct EditedLevel: Identifiable {
        let level: TakeProfitInput?
        var id: String { level?.id.uuidString ?? "new" }
    }
    @FocusState private var entryFocused: Bool

    var body: some View {
        VStack(spacing: 14) {
            resultDisplay
            detailRows
            saveToJournalButton
            Spacer(minLength: 0)
            modePicker
            statusRow
            fieldsRow
            takeProfitRow
            controlsRow
        }
        .padding(.top, 8)
        .padding(.horizontal, 20)
        .padding(.bottom, 12)
        .dismissKeyboardOnTap()
        // No screen title — the nav bar is inline and carries only the
        // instrument header (principal item) and the eraser.
        .navigationTitle(Text("action_position_sizing"))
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
                .accessibilityIdentifier("calc.clear")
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
                onCommit: { price, lots in model.commitTakeProfit(id: edited.level?.id, priceText: price, lotsText: lots) }
            )
        }
        .sheet(item: $completing, onDismiss: refreshSavedToJournal) { trade in
            if let journalModel { TradeCompleteSheet(model: journalModel, trade: trade, partial: false) }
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
        .alert(Text("error_delete_trade"), isPresented: $showDeleteTradeError) {
            Button(String(localized: "action_done"), role: .cancel) {}
        }
        .task { await loadSpec() }
        .task {
            // Focus the entry field once the push transition settles. Skipped
            // during demo capture so keyboard timing is driven by the test.
            guard !UITestMode.isActive else { return }
            try? await Task.sleep(for: .milliseconds(400))
            entryFocused = true
        }
        .trackScreen(.lotCalc)
        .onChange(of: model.riskChoice) { _, _ in trackRiskSelected() }
        .onChange(of: model.draft) { _, _ in
            refreshSavedToJournal()
            // Persist on EVERY edit (the strategy editors' rule), not only in
            // onDisappear — a disappear-only save loses the inputs when the
            // app is backgrounded/killed straight from this screen.
            saveDraft()
        }
        .onChange(of: selectedDepositID) { _, _ in refreshSavedToJournal() }
        .onAppear {
            if journalModel == nil { journalModel = TradeJournalViewModel(store: env.trades) }
            prepareDeposit()
            loadDraft()
            refreshSavedToJournal()
        }
        .onDisappear {
            trackResult()
            saveDraft()
            UITestMode.writeMarker("end") // video: recording stops here
        }
    }

    // MARK: Result readout

    /// The calculator-style display: the caption and the big trailing lots
    /// count are ALWAYS on screen ("0" until a result exists — problems
    /// surface in `statusRow` above the price fields instead). Scales down
    /// rather than clipping so the no-scroll layout always fits.
    private var resultDisplay: some View {
        VStack(alignment: .trailing, spacing: 2) {
            Text(readoutCaption)
                .font(.footnote)
                .foregroundStyle(.secondary)
            Text(readoutValue)
                .font(.system(size: 72, weight: .bold, design: .monospaced))
                .lineLimit(1)
                .minimumScaleFactor(0.3)
                .contentTransition(.numericText())
                .animation(.snappy, value: readoutValue)
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .accessibilityIdentifier("calc.result")
    }

    /// What the mode solves for: the lots, the risk the typed lots take, or the stop they allow.
    private var readoutCaption: String {
        switch model.mode {
        case .lots: return L("field_lots_count")
        case .risk: return L("web_field_risk_share")
        case .stop: return L("field_stop_loss_price")
        }
    }

    private var readoutValue: String {
        switch model.mode {
        case .lots: return "\(result?.lots ?? 0)"
        case .risk: return result.map { "\(formatDecimal(($0.riskShare * 100).rounded(scale: 2))) %" } ?? "0 %"
        case .stop: return result.map { formatPrice($0.stop, tick: spec?.minStep ?? 1) } ?? "—"
        }
    }

    /// "Что считать": Лоты | Риск | Стоп-лосс (web 2026-11-22). Switching carries what the current
    /// mode solved into its field.
    private var modePicker: some View {
        Picker(L("web_calc_mode"), selection: Binding(
            get: { model.mode },
            set: { next in withAnimation(.snappy) { model.switchMode(next, current: result) } }
        )) {
            Text(L("field_lots")).tag(LotCalcMode.lots)
            Text(L("field_risk")).tag(LotCalcMode.risk)
            Text(L("field_stop_loss_price")).tag(LotCalcMode.stop)
        }
        .pickerStyle(.segmented)
        .accessibilityIdentifier("calc.mode")
    }

    /// What blocks the calculation, if anything.
    private var displayError: String? {
        if let specError { return specError }
        if case .invalid(let message) = outcome { return message }
        return nil
    }

    /// Status line right above the price fields: the error (warning icon),
    /// or — while the inputs are incomplete — the fill-in prompt (info icon).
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
            Label(L(emptyPromptKey), systemImage: "info.circle")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var emptyPromptKey: String {
        switch model.mode {
        case .lots: return "empty_lot_calc_prompt"
        case .risk: return "web_empty_risk_calc_prompt"
        case .stop: return "web_empty_stop_calc_prompt"
        }
    }

    // MARK: Trade details

    /// Loss at the stop + margin (ГО), each with its share of the deposit —
    /// ALWAYS on screen; a dash until the calculation produces values.
    private var detailRows: some View {
        VStack(spacing: 6) {
            CalcV2DetailRow(
                L("field_position_value"),
                result.map { formatMoney($0.positionValue, currencyCode: currency) } ?? "—"
            )
            CalcV2DetailRow(
                L("field_loss_at_stop"),
                result.map { moneyWithDepositShare($0.lossAtStop) } ?? "—"
            )
            CalcV2DetailRow(
                L("field_margin_short"),
                result.map { moneyWithDepositShare($0.margin) } ?? "—"
            )
            if model.mode == .lots {
                if let plan = result?.takeProfit.plan, case .plan(_, let rr) = result?.takeProfit {
                    CalcV2DetailRow(L(model.takeProfits.count > 1 ? "web_field_profit_at_take_profits" : "web_field_profit_at_take_profit"),
                                    moneyWithDepositShare(plan.totalProfit) + (rr.map { " · \(formatRewardToRisk($0))" } ?? ""))
                }
            } else {
                CalcV2DetailRow(
                    model.mode == .risk ? L("web_field_stop_distance") : L("field_lots"),
                    result.map { model.mode == .risk
                        ? String.localizedStringWithFormat(L("web_ticks_count"), NSDecimalNumber(decimal: $0.adverseTicks).intValue)
                        : "\($0.lots)" } ?? "—"
                )
            }
            if let result, result.limitedByMargin {
                CalcV2WarningRow("warning_margin_limited")
            }
            if let result, result.exceedsMargin {
                CalcV2WarningRow(LocalizedStringKey(L("web_warning_margin_exceeds_deposit")))
            }
            if let setRisk = result?.setRisk {
                CalcV2WarningRow(LocalizedStringKey(String(
                    format: L(setRisk.relation == .roundedDown ? "web_risk_rounded_down" : "web_warning_risk_over_set"),
                    formatDecimal(setRisk.percent))))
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

    /// The journal row under the details (web rules, 2026-12-20): "Сохранить в журнал" saves the
    /// sizing as a PLANNED trade; once these inputs are in the deposit's journal (planned or in
    /// progress) the row shows the trade's status (switchable), "Обновить в журнале" when the inputs
    /// changed since, and the destructive remove (re-saving restores it, so no confirmation).
    @ViewBuilder
    private var saveToJournalButton: some View {
        if let trade = journaledTrade {
            HStack(spacing: 10) {
                TradeStatusMenu(trade: trade, onStatus: { status in
                    if status == .closed { completing = trade } else {
                        journalModel?.changeStatus(trade, to: status)
                        refreshSavedToJournal()
                    }
                }, onClosePart: {})
                if let plan = currentPlan, plan.differs(from: trade) {
                    Button { updateTrade(trade, plan) } label: {
                        Label(L("web_action_update_trade"), systemImage: "arrow.triangle.2.circlepath")
                            .fontWeight(.semibold)
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered)
                    .buttonBorderShape(.roundedRectangle(radius: 12))
                    .accessibilityIdentifier("calc.updateTrade")
                } else {
                    Spacer()
                }
                Button(role: .destructive, action: deleteTrade) {
                    Image(systemName: "trash")
                }
                .buttonStyle(.bordered)
                .buttonBorderShape(.roundedRectangle(radius: 12))
                .accessibilityLabel(L("action_remove_from_journal"))
                .accessibilityIdentifier("calc.deleteTrade")
            }
        } else if let plan = currentPlan {
            Button(action: { saveTrade(plan) }) {
                Label(L("action_save_trade"), systemImage: "book")
                    .fontWeight(.semibold)
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .buttonBorderShape(.roundedRectangle(radius: 12))
            .accessibilityIdentifier("calc.saveTrade")
        }
    }

    // MARK: Price fields

    private var fieldsRow: some View {
        HStack(spacing: 10) {
            CalcV2PriceField(
                label: L("field_entry_price"),
                text: $model.entryText,
                accessibilityID: "calc.entry",
                focus: $entryFocused
            )
            if model.mode != .stop {
                CalcV2PriceField(
                    label: L("field_stop_loss_price"),
                    text: $model.stopText,
                    accessibilityID: "calc.stop"
                )
            }
            if model.mode != .lots {
                CalcV2PriceField(
                    label: L("field_lots"),
                    text: $model.lotsText,
                    accessibilityID: "calc.lots",
                    wholeNumbers: true
                )
            }
        }
    }

    /// The take-profit levels as one scrollable row of compact chips ("TP 1 · 110 × 2"), then "+".
    /// A tap edits the level in a sheet with its live profit.
    private var takeProfitRow: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(Array(model.takeProfits.enumerated()), id: \.element.id) { index, level in
                    Button { editingLevel = EditedLevel(level: level) } label: {
                        Text(takeProfitChipText(level, index: index))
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

    private func takeProfitChipText(_ level: TakeProfitInput, index: Int) -> String {
        let name = String(format: L("web_take_profit_short"), index + 1)
        let price = parseDecimal(level.priceText).map { formatPrice($0, tick: spec?.minStep ?? 1) } ?? level.priceText
        let lots = result?.takeProfit.plan.flatMap { $0.legs.indices.contains(index) ? $0.legs[index].lots : nil }
        return lots.map { "\(name) · \(price) × \($0)" } ?? "\(name) · \(price)"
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
            .accessibilityIdentifier("calc.deposit")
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
            .accessibilityIdentifier("calc.deposit")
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
            ForEach(LotCalcViewModel.presetRiskPercents, id: \.self) { percent in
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
            CalcV2ChipLabel(caption: "field_risk", value: riskValueText)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("calc.risk")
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
        .accessibilityIdentifier("calc.direction")
    }

    // MARK: Analytics (same events as the old screen)

    private func trackRiskSelected() {
        var params: [AnalyticsProperty: String] = [
            .screen: AnalyticsScreen.lotCalc.rawValue,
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
        var params: [AnalyticsProperty: String] = [
            .exchange: detail.exchange.rawValue,
            .symbol: detail.symbol,
            .lots: String(result.lots),
            .limitedByMargin: result.limitedByMargin ? "true" : "false",
        ]
        if let whole = model.riskWholePercent {
            params[.riskPercent] = NSDecimalNumber(decimal: whole).stringValue
        }
        env.analytics.log(.positionCalculated, params)
    }

    // MARK: Outcome

    private var outcome: LotCalcViewModel.Outcome {
        model.outcome(depositBalance: selectedDeposit?.balance, spec: spec)
    }

    private var result: LotCalcResult? {
        if case .value(let value) = outcome { return value }
        return nil
    }

    // MARK: Journal (same rules as the old screen)

    /// What "save to journal" saves: the sized trade with its levels (nil at 0 lots or while a level
    /// is unfinished or wrong).
    private var currentPlan: TradePlan? {
        model.plan(detail: detail, spec: spec, depositBalance: selectedDeposit?.balance, depositID: selectedDeposit?.id)
    }

    /// The deposit's planned or in-progress trade on these inputs: entry, stop (typed or found) and
    /// direction.
    private var journaledTrade: TradeEntity? {
        _ = savedToJournal // re-read when the journal changes from here
        guard let entry = parseDecimal(model.entryText),
              let stop = model.mode == .stop ? result?.stop : parseDecimal(model.stopText) else { return nil }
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
        savedToJournal.toggle()
    }

    private func saveTrade(_ plan: TradePlan) {
        do {
            try TradeJournal.save(env.trades, plan: plan)
            env.analytics.log(.tradeSaved, [
                .exchange: detail.exchange.rawValue,
                .symbol: detail.symbol,
                .lots: String(plan.lots),
            ])
        } catch {
            showSaveTradeError = true
        }
        refreshSavedToJournal()
    }

    private func updateTrade(_ trade: TradeEntity, _ plan: TradePlan) {
        if plan.lots < trade.closedLots { return showSaveTradeError = true }
        do {
            try TradeJournal.update(env.trades, trade: trade, plan: plan)
        } catch {
            showSaveTradeError = true
        }
        refreshSavedToJournal()
    }

    /// Remove the trade matching the current inputs; the next save re-creates it.
    private func deleteTrade() {
        guard let trade = journaledTrade else { return refreshSavedToJournal() }
        do {
            try env.trades.delete(trade)
            env.analytics.log(.tradeDeleted, [.exchange: detail.exchange.rawValue])
        } catch {
            showDeleteTradeError = true
        }
        refreshSavedToJournal()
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

    /// Size from another deposit, taking its default risk when it has one.
    private func selectDeposit(_ id: UUID) {
        selectedDepositID = id
        env.selectedDepositID = id
        model.applyDepositRisk(selectedDeposit?.defaultRiskPercent)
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
                kindRaw: CalcKind.lot.rawValue),
              let draft = try? JSONDecoder().decode(LotCalcDraft.self, from: entity.payload)
        else {
            // No draft: the deposit's default risk, when it has one.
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
                exchangeIDRaw: detail.exchange.rawValue, symbol: detail.symbol, kindRaw: CalcKind.lot.rawValue)
        } else if let data = try? JSONEncoder().encode(draft) {
            try? env.calcDrafts.save(
                exchangeIDRaw: detail.exchange.rawValue, symbol: detail.symbol,
                kindRaw: CalcKind.lot.rawValue, payload: data)
        }
    }

    private func clearAll() {
        model.clear()
        draftLoaded = false
        try? env.calcDrafts.delete(
            exchangeIDRaw: detail.exchange.rawValue, symbol: detail.symbol, kindRaw: CalcKind.lot.rawValue)
        entryFocused = true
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
