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
    @FocusState private var entryFocused: Bool

    var body: some View {
        VStack(spacing: 14) {
            resultDisplay
            detailRows
            saveToJournalButton
            Spacer(minLength: 0)
            statusRow
            fieldsRow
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
                selectedDepositID = id
                env.selectedDepositID = id
            }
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
            loadDraft()
            prepareDeposit()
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
            Text("field_lots_count")
                .font(.footnote)
                .foregroundStyle(.secondary)
            Text("\(result?.lots ?? 0)")
                .font(.system(size: 72, weight: .bold, design: .monospaced))
                .lineLimit(1)
                .minimumScaleFactor(0.3)
                .contentTransition(.numericText())
                .animation(.snappy, value: result?.lots ?? 0)
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .accessibilityIdentifier("calc.result")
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
            Label(L("empty_lot_calc_prompt"), systemImage: "info.circle")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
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
            if let result, result.limitedByMargin {
                CalcV2WarningRow("warning_margin_limited")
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

    /// Save the displayed sizing as an open trade — under the details, hidden
    /// while the recommendation is zero lots (nothing to record). Once the
    /// inputs are in the journal the button turns into the destructive
    /// "remove from journal" (re-saving restores it, so no confirmation).
    @ViewBuilder
    private var saveToJournalButton: some View {
        if let result, result.lots > 0 {
            if savedToJournal {
                Button(role: .destructive, action: deleteTrade) {
                    Label(L("action_remove_from_journal"), systemImage: "trash")
                        .fontWeight(.semibold)
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
                .buttonBorderShape(.roundedRectangle(radius: 12))
                .accessibilityIdentifier("calc.deleteTrade")
            } else {
                Button(action: { saveTrade(result) }) {
                    Label(L("action_save_trade"), systemImage: "book")
                        .fontWeight(.semibold)
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
                .buttonBorderShape(.roundedRectangle(radius: 12))
                .accessibilityIdentifier("calc.saveTrade")
            }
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
            CalcV2PriceField(
                label: L("field_stop_loss_price"),
                text: $model.stopText,
                accessibilityID: "calc.stop"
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
            .accessibilityIdentifier("calc.deposit")
        } else {
            Menu {
                ForEach(deposits) { deposit in
                    Button {
                        selectedDepositID = deposit.id
                        env.selectedDepositID = deposit.id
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

    private var journaledTrade: TradeEntity? {
        guard let entry = parseDecimal(model.entryText),
              let stop = parseDecimal(model.stopText) else { return nil }
        return try? env.trades.openTrade(
            exchangeIDRaw: detail.exchange.rawValue,
            symbol: detail.symbol,
            directionRaw: model.direction.journalRawValue,
            entryPrice: entry,
            stopPrice: stop
        )
    }

    private func refreshSavedToJournal() {
        savedToJournal = journaledTrade != nil
    }

    private func saveTrade(_ result: LotCalcResult) {
        guard let spec,
              let deposit = selectedDeposit,
              let entry = parseDecimal(model.entryText),
              let stop = parseDecimal(model.stopText),
              let whole = model.riskWholePercent
        else { return }
        guard journaledTrade == nil else {
            savedToJournal = true
            return
        }
        do {
            try env.trades.add(
                exchangeIDRaw: detail.exchange.rawValue,
                family: detail.family,
                symbol: detail.symbol,
                depositID: deposit.id,
                currencyCode: currency,
                directionRaw: model.direction.journalRawValue,
                entryPrice: entry,
                stopPrice: stop,
                lots: result.lots,
                riskPercent: whole / 100,
                plannedRisk: result.lossAtStop,
                minStep: spec.minStep,
                stepPrice: spec.stepPrice,
                commissionRoundTripPerLot: CommissionModel(spec: spec, brokerFeePerSide: 0).roundTripPerLot
            )
            savedToJournal = true
            env.analytics.log(.tradeSaved, [
                .exchange: detail.exchange.rawValue,
                .symbol: detail.symbol,
                .lots: String(result.lots),
            ])
        } catch {
            showSaveTradeError = true
        }
    }

    /// Remove the open trade matching the current inputs. The row flips back
    /// to "Сохранить в журнал"; the next save re-creates it.
    private func deleteTrade() {
        guard let trade = journaledTrade else {
            savedToJournal = false
            return
        }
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
        else { return }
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
