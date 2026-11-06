import SwiftUI
import Charts
import Core
import ExchangeKit
import Persistence

/// The strategy editor: legs picked from the underlying's chain (one series
/// per strategy), the exact expiration payoff — breakevens, extremes, a
/// chart — and a what-if estimate before expiry. Every mutation persists
/// into the entity's payload immediately (draft semantics like the bond
/// ladder). The chain loads on demand through `OptionsViewModel` (Cboe
/// serves one heavy document per underlying; MOEX slices its cached board).
struct OptionStrategyEditorView: View {
    @Environment(AppEnvironment.self) private var env
    let entity: OptionStrategyEntity
    let exchange: ExchangeID
    let optionsModel: OptionsViewModel

    @State private var model: OptionStrategyEditorViewModel?

    var body: some View {
        Group {
            if let model {
                OptionStrategyEditorContent(model: model, exchange: exchange)
            } else {
                ProgressView()
            }
        }
        .trackScreen(.optionStrategyEditor)
        .task {
            if model == nil {
                let chain = await optionsModel.loadChain(
                    family: entity.underlyingFamily, exchange: exchange
                )
                let created = OptionStrategyEditorViewModel(
                    entity: entity, store: env.optionStrategies, chain: chain
                )
                model = created
                if let provider = await env.registry.optionChainProvider(for: exchange) {
                    await created.autoFillFuturesPrice(using: provider)
                }
            }
        }
    }
}

private struct OptionStrategyEditorContent: View {
    @Environment(AppEnvironment.self) private var env
    let exchange: ExchangeID

    @Bindable var model: OptionStrategyEditorViewModel
    @State private var showLegPicker = false
    @State private var showRename = false
    @State private var renameText = ""
    @State private var pendingTemplate: StrategyTemplate?
    @State private var templateHint: String?

    init(model: OptionStrategyEditorViewModel, exchange: ExchangeID) {
        self.exchange = exchange
        self._model = Bindable(model)
    }

    var body: some View {
        Form {
            paramsSection
            legsSection
            analysisSection
            whatIfSection
        }
        .navigationTitle(Text(model.name))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .dismissKeyboardOnTap()
        .toolbar { toolbarMenu }
        .onDisappear { model.persist() }
        .sheet(isPresented: $showLegPicker) {
            StrategyLegPickerView(model: model, exchange: exchange)
        }
        .alert(Text("option_strategy_rename"), isPresented: $showRename) {
            TextField(String(localized: "portfolios_name_placeholder"), text: $renameText)
            Button(String(localized: "action_save")) { model.rename(to: renameText) }
            Button(String(localized: "portfolio_alert_cancel"), role: .cancel) {}
        }
        .alert(
            Text("option_template_replace_title"),
            isPresented: Binding(
                get: { pendingTemplate != nil },
                set: { if !$0 { pendingTemplate = nil } }
            ),
            presenting: pendingTemplate
        ) { template in
            Button(String(localized: "option_template_replace_confirm"), role: .destructive) {
                apply(template)
            }
            Button(String(localized: "portfolio_alert_cancel"), role: .cancel) {}
        } message: { _ in
            Text("option_template_replace_message")
        }
    }

    // MARK: Toolbar

    private var toolbarMenu: some ToolbarContent {
        ToolbarItem(placement: .primaryAction) {
            Menu {
                Button {
                    renameText = model.name
                    showRename = true
                } label: {
                    Label(String(localized: "option_strategy_rename"), systemImage: "pencil")
                }
                Menu {
                    ForEach(StrategyTemplate.allCases) { template in
                        Button(String(localized: template.titleKey)) {
                            if model.legs.isEmpty {
                                apply(template)
                            } else {
                                pendingTemplate = template
                            }
                        }
                    }
                } label: {
                    Label(String(localized: "option_templates"), systemImage: "square.stack.3d.up")
                }
            } label: {
                Image(systemName: "ellipsis.circle")
            }
            .accessibilityIdentifier("strategy.menu")
        }
    }

    private func apply(_ template: StrategyTemplate) {
        if !model.applyTemplate(template) {
            templateHint = L("option_template_needs_price")
        } else {
            templateHint = nil
        }
    }

    // MARK: Params

    private var paramsSection: some View {
        Section {
            DecimalField(
                String(localized: "option_chain_futures_price"),
                text: Bindable(model).futuresPriceText,
                prompt: String(localized: "option_placeholder_points"),
                accessibilityID: "strategy.futures"
            )
            if let expiration = model.expiration {
                ResultRow(String(localized: "option_chain_series"), formatDate(expiration, in: exchange.timeZone))
                if let days = model.daysToExpiry, days >= 0 {
                    ResultRow(String(localized: "option_days_left"), "\(days)")
                }
            }
            if let hint = templateHint {
                Text(hint).font(.footnote).foregroundStyle(.red)
            }
        } header: {
            Text("section_option_inputs")
        } footer: {
            if let underlying = model.underlyingSymbol {
                Text(String(
                    format: String(localized: "option_chain_underlying_format"),
                    underlying
                ))
            }
        }
    }

    // MARK: Legs

    private var legsSection: some View {
        Section {
            ForEach(model.legs) { leg in
                StrategyLegRow(leg: leg, model: model)
            }
            .onDelete { model.removeLegs(at: $0) }

            Menu {
                Button {
                    showLegPicker = true
                } label: {
                    Label(String(localized: "option_leg_add_option"), systemImage: "list.number")
                }
                Button {
                    model.addUnderlyingLeg(isLong: true)
                } label: {
                    Label(String(localized: "option_leg_add_futures_long"), systemImage: "arrow.up.right")
                }
                Button {
                    model.addUnderlyingLeg(isLong: false)
                } label: {
                    Label(String(localized: "option_leg_add_futures_short"), systemImage: "arrow.down.right")
                }
            } label: {
                Label(String(localized: "option_leg_add"), systemImage: "plus")
            }
            .accessibilityIdentifier("strategy.addLeg")
        } header: {
            Text("option_legs_title")
        } footer: {
            if model.unpricedLegCount > 0 {
                Text(String(
                    format: String(localized: "option_legs_unpriced_format"),
                    model.unpricedLegCount
                ))
            } else if model.legs.isEmpty {
                Text("option_legs_empty_hint")
            }
        }
    }

    // MARK: Analysis

    @ViewBuilder
    private var analysisSection: some View {
        if let analysis = model.analysis {
            Section {
                payoffChart(analysis)
                if !analysis.breakevens.isEmpty {
                    ResultRow(
                        String(localized: "option_strategy_breakevens"),
                        analysis.breakevens.map { formatPrice($0, tick: breakevenTick) }.joined(separator: " · ")
                    )
                }
                ResultRow(String(localized: "option_strategy_max_profit"), bound(analysis.maxProfit))
                ResultRow(String(localized: "option_strategy_max_loss"), bound(analysis.maxLoss))
            } header: {
                Text("option_strategy_payoff")
            } footer: {
                Text("option_strategy_payoff_footer")
            }
        }
    }

    /// Breakevens can be divisions: shown at the precision of the strikes.
    private var breakevenTick: Decimal {
        model.legs.compactMap { parseDecimal($0.strikeText) }
            .max { fractionDigits(of: $0) < fractionDigits(of: $1) } ?? 1
    }

    private func payoffChart(_ analysis: OptionStrategyEditorViewModel.Analysis) -> some View {
        Chart {
            ForEach(Array(analysis.profile.enumerated()), id: \.offset) { _, point in
                LineMark(
                    x: .value(String(localized: "option_chain_futures_price"), double(point.underlying)),
                    y: .value("P/L", double(point.profit))
                )
                .foregroundStyle(Color.accentColor)
            }
            RuleMark(y: .value("0", 0))
                .lineStyle(StrokeStyle(lineWidth: 1, dash: [4]))
                .foregroundStyle(.secondary)
            ForEach(Array(analysis.breakevens.enumerated()), id: \.offset) { _, breakeven in
                PointMark(
                    x: .value(String(localized: "option_strategy_breakevens"), double(breakeven)),
                    y: .value("P/L", 0)
                )
                .foregroundStyle(.orange)
            }
        }
        // Pin the X axis to the computed window — Charts' automatic numeric
        // domain includes 0, which squeezes high-strike profiles (e.g. GOLD
        // 3300/3400) into the right edge of the plot.
        .chartXScale(domain: chartDomain(analysis.profile))
        .frame(height: 190)
        .padding(.vertical, 4)
    }

    private func chartDomain(_ profile: [PayoffPoint]) -> ClosedRange<Double> {
        let xs = profile.map { double($0.underlying) }
        guard let low = xs.min(), let high = xs.max(), high > low else { return 0...1 }
        return low...high
    }

    private func bound(_ bound: PayoffBound) -> String {
        switch bound {
        case .unlimited:
            return String(localized: "option_strategy_unlimited")
        case .amount(let points):
            if let pointValue = model.pointValue {
                return formatMoney(points * pointValue, currencyCode: exchange.currencyCode)
            }
            return "\(formatDecimal(points)) \(String(localized: "option_points_suffix"))"
        }
    }

    // MARK: What if

    @ViewBuilder
    private var whatIfSection: some View {
        if model.analysis != nil {
            Section {
                DecimalField(
                    String(localized: "field_whatif_futures"),
                    text: Bindable(model).whatIfFuturesText,
                    prompt: String(localized: "option_placeholder_points"),
                    accessibilityID: "strategy.whatIfFutures"
                )
                DecimalField(
                    String(localized: "field_whatif_vol"),
                    text: Bindable(model).whatIfVolText,
                    prompt: "25",
                    accessibilityID: "strategy.whatIfVol"
                )
                DecimalField(
                    String(localized: "field_whatif_days"),
                    text: Bindable(model).whatIfDaysText,
                    prompt: "0",
                    accessibilityID: "strategy.whatIfDays"
                )
                whatIfResult
            } header: {
                Text("section_what_if")
            } footer: {
                Text("option_strategy_whatif_footer")
            }
        }
    }

    @ViewBuilder
    private var whatIfResult: some View {
        switch model.whatIf {
        case .empty:
            EmptyView()
        case .invalid(let message):
            Text(message).font(.footnote).foregroundStyle(.red)
        case .value(let output):
            HStack {
                Text(output.remainingDays == 0
                    ? String(localized: "option_strategy_whatif_expiry")
                    : String(
                        format: String(localized: "option_whatif_result_days"),
                        output.remainingDays
                    ))
                Spacer()
                Text(profitText(output))
                    .fontWeight(.semibold)
                    .foregroundStyle(output.profitPoints >= 0 ? Color.green : Color.red)
            }
        }
    }

    private func profitText(_ output: OptionStrategyEditorViewModel.WhatIfOutput) -> String {
        if let money = output.profitMoney {
            let formatted = formatMoney(abs(money), currencyCode: exchange.currencyCode)
            return money < 0 ? "−\(formatted)" : "+\(formatted)"
        }
        let formatted = "\(formatDecimal(abs(output.profitPoints))) \(String(localized: "option_points_suffix"))"
        return output.profitPoints < 0 ? "−\(formatted)" : "+\(formatted)"
    }

    private func double(_ value: Decimal) -> Double {
        NSDecimalNumber(decimal: value).doubleValue
    }
}

// MARK: - Leg row

/// One leg: side + kind + strike title, a quantity stepper, and the inline
/// premium (or entry price) field the payoff waits for.
private struct StrategyLegRow: View {
    let leg: StrategyLeg
    let model: OptionStrategyEditorViewModel

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(sideText)
                    .font(.caption.weight(.bold))
                    .foregroundStyle(leg.isLong ? Color.green : Color.red)
                Text(kindText)
                    .font(.subheadline.weight(.semibold))
                Spacer()
                Stepper(
                    value: Binding(
                        get: { leg.quantity },
                        set: { newValue in
                            var updated = leg
                            updated.quantity = max(1, newValue)
                            model.updateLeg(updated)
                        }
                    ),
                    in: 1...1000
                ) {
                    Text("×\(leg.quantity)")
                        .font(.subheadline.monospacedDigit())
                }
                .fixedSize()
            }
            DecimalField(
                String(localized: leg.kind == .underlying
                    ? "option_leg_entry_price"
                    : "field_premium_points"),
                text: Binding(
                    get: { leg.premiumText },
                    set: { newValue in
                        var updated = leg
                        updated.premiumText = newValue
                        model.updateLeg(updated)
                    }
                ),
                prompt: String(localized: "option_placeholder_points"),
                accessibilityID: "strategyLeg.premium.\(leg.id.uuidString)"
            )
            .font(.subheadline)
        }
        .padding(.vertical, 2)
    }

    private var sideText: String {
        String(localized: leg.isLong ? "option_leg_side_long" : "option_leg_side_short")
    }

    private var kindText: String {
        switch leg.kind {
        case .call:
            return "\(String(localized: "option_type_call")) \(leg.strikeText)"
        case .put:
            return "\(String(localized: "option_type_put")) \(leg.strikeText)"
        case .underlying:
            return String(localized: "option_leg_futures")
        }
    }
}

// MARK: - Leg picker

/// Pick an option leg from the family's chain: side, type, series (locked to
/// the strategy's series once one exists) and the strike. Tapping a strike
/// adds the leg and closes the sheet; the premium is filled on the row.
private struct StrategyLegPickerView: View {
    @Environment(\.dismiss) private var dismiss
    let model: OptionStrategyEditorViewModel
    let exchange: ExchangeID

    @State private var isLong = true
    @State private var type: OptionType = .call
    @State private var series: Date?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Picker(String(localized: "field_trade_type"), selection: $isLong) {
                        Text("trade_direction_buy").tag(true)
                        Text("trade_direction_sell").tag(false)
                    }
                    .pickerStyle(.segmented)
                    Picker(String(localized: "field_option_type"), selection: $type) {
                        Text("option_type_call").tag(OptionType.call)
                        Text("option_type_put").tag(OptionType.put)
                    }
                    .pickerStyle(.segmented)
                    seriesRow
                }

                strikeSection
            }
            .navigationTitle(Text("option_leg_add_option"))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(String(localized: "portfolio_alert_cancel")) { dismiss() }
                }
            }
            .onAppear { if series == nil { series = model.candidateSeries.first } }
        }
        #if os(macOS)
        .frame(minWidth: 420, minHeight: 520)
        #endif
    }

    private var seriesRow: some View {
        HStack {
            Text("option_chain_series")
            Spacer()
            Menu {
                ForEach(model.candidateSeries, id: \.self) { date in
                    Button(formatDate(date, in: exchange.timeZone)) { series = date }
                }
            } label: {
                HStack(spacing: 4) {
                    Text(series.map { formatDate($0, in: exchange.timeZone) } ?? "—")
                    Image(systemName: "chevron.up.chevron.down").font(.caption2)
                }
            }
            .disabled(model.candidateSeries.count <= 1)
        }
    }

    @ViewBuilder
    private var strikeSection: some View {
        if let series {
            let rows = model.strikeRows(series: series)
            Section(String(localized: "option_chain_strike")) {
                ForEach(rows) { row in
                    if let option = type == .call ? row.call : row.put {
                        Button {
                            model.addLeg(from: option, isLong: isLong)
                            dismiss()
                        } label: {
                            HStack {
                                Text(formatStrike(row.strike))
                                Spacer()
                                if let margin = option.marginBuy {
                                    Text(formatMoney(margin, currencyCode: exchange.currencyCode))
                                        .font(.footnote)
                                        .foregroundStyle(.secondary)
                                }
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("strategyPick.\(option.symbol)")
                    }
                }
            }
        }
    }
}
