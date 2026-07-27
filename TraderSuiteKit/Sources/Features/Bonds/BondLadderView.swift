import SwiftUI
import Charts
import Core
import ExchangeKit
import Persistence

// MARK: - Editor

/// A portfolio's ladder: budget, the rung grid with its bonds, and the
/// allocation with the maturity chart. The ladder is a DRAFT built from the
/// portfolio — "Сбросить" re-seeds it from the portfolio, "Применить"
/// replaces the portfolio's positions with the ladder's allocation.
struct LadderEditorView: View {
    @Environment(AppEnvironment.self) private var env
    @Environment(\.dismiss) private var dismiss
    let ladder: BondLadderEntity
    @State private var model: LadderEditorViewModel?
    /// The rung whose picker is open.
    @State private var pickerTarget: RungPickerTarget?
    @State private var confirmApply = false
    @State private var confirmDelete = false

    var body: some View {
        Group {
            if let model {
                editorForm(model)
            } else {
                ProgressView()
            }
        }
        .navigationTitle(Text("strategy_editor_title"))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .secondaryAction) {
                Button(role: .destructive) {
                    confirmDelete = true
                } label: {
                    Label("ladder_delete", systemImage: "trash")
                }
                .accessibilityIdentifier("ladder.delete")
            }
        }
        .trackScreen(.bondLadderEditor)
        .task {
            if model == nil {
                model = LadderEditorViewModel(
                    ladder: ladder,
                    store: env.ladders,
                    portfolioStore: env.portfolios,
                    bondStore: env.bonds,
                    registry: env.registry
                )
            }
        }
        .sheet(item: $pickerTarget) { target in
            if let model {
                RungBondPickerView(model: model, target: target)
            }
        }
        .alert(Text("ladder_apply_confirm_title"), isPresented: $confirmApply) {
            if model?.unassignedPositions.isEmpty == false {
                Button(String(localized: "ladder_apply_keep")) {
                    if model?.applyToPortfolio(keepingUnassigned: true) == true {
                        dismiss()
                    }
                }
                Button(String(localized: "ladder_apply_remove"), role: .destructive) {
                    if model?.applyToPortfolio(keepingUnassigned: false) == true {
                        dismiss()
                    }
                }
            } else {
                Button(String(localized: "ladder_apply"), role: .destructive) {
                    if model?.applyToPortfolio() == true {
                        dismiss()
                    }
                }
            }
            Button(String(localized: "portfolio_alert_cancel"), role: .cancel) {}
        } message: {
            Text(applyMessage)
        }
        .alert(Text("ladder_delete_confirm_title"), isPresented: $confirmDelete) {
            Button(String(localized: "ladder_delete"), role: .destructive) {
                if model?.deleteStrategy() == true {
                    dismiss()
                }
            }
            Button(String(localized: "portfolio_alert_cancel"), role: .cancel) {}
        } message: {
            Text("ladder_delete_confirm_message")
        }
    }

    /// The confirmation spells out everything the apply will and will not
    /// touch: base semantics, bonds outside the ladder, and EMPTY rungs whose
    /// budget slice stays uninvested.
    private var applyMessage: String {
        var parts = [String(localized: "ladder_apply_confirm_message")]
        if let model {
            let unassigned = model.unassignedPositions.count
            if unassigned > 0 {
                parts.append(String(
                    format: String(localized: "ladder_apply_unassigned_format"), unassigned
                ))
            }
            let empty = model.emptyRungCount
            if empty > 0 {
                parts.append(String(
                    format: String(localized: "ladder_apply_empty_format"), empty
                ))
            }
        }
        return parts.joined(separator: "\n\n")
    }

    private func editorForm(_ model: LadderEditorViewModel) -> some View {
        Form {
            if let error = model.errorMessage {
                Section { Text(error).foregroundStyle(.red).font(.footnote) }
            }

            Section("ladder_section_budget") {
                DecimalField(
                    String(format: String(localized: "ladder_budget_field"), model.exchange.currencyCode),
                    text: Binding(
                        get: { model.budgetText },
                        set: { model.setBudget($0) }
                    ),
                    accessibilityID: "ladder.budget"
                )
            }

            rungsSection(model)
            unassignedSection(model)
            allocationSection(model)
            actionsSection(model)
        }
        .dismissKeyboardOnTap()
        #if os(macOS)
        .formStyle(.grouped)
        #endif
    }

    // MARK: Rungs

    private func rungsSection(_ model: LadderEditorViewModel) -> some View {
        Section {
            let targets = model.targetDates
            ForEach(targets.indices, id: \.self) { index in
                rungCell(model, index: index, target: targets[index])
            }
        } header: {
            Text("ladder_section_rungs")
        } footer: {
            VStack(alignment: .leading, spacing: 4) {
                Text("ladder_rungs_footer")
                if model.hasFallbackPrices {
                    Label(
                        String(localized: "strategy_price_fallback_warning"),
                        systemImage: "exclamationmark.triangle.fill"
                    )
                    .foregroundStyle(.orange)
                }
            }
        }
    }

    /// A rung cell: target date header, the bonds already seated (with price
    /// fields and removal), and the add affordance. An empty rung is one big
    /// "add" button.
    @ViewBuilder
    private func rungCell(_ model: LadderEditorViewModel, index: Int, target: Date) -> some View {
        let bonds = model.bonds(inRung: index)
        if bonds.isEmpty {
            Button {
                pickerTarget = RungPickerTarget(index: index, date: target)
            } label: {
                HStack {
                    Text(rungTitle(index: index, target: target))
                    Spacer()
                    Image(systemName: "plus.circle")
                        .foregroundStyle(Color.accentColor)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("ladder_rung_add"))
            .accessibilityIdentifier("ladder.rung.\(index)")
        } else {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text(rungTitle(index: index, target: target))
                        .font(.subheadline.weight(.semibold))
                    Spacer()
                    Button {
                        pickerTarget = RungPickerTarget(index: index, date: target)
                    } label: {
                        Image(systemName: "plus.circle")
                            .foregroundStyle(Color.accentColor)
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel(Text("ladder_rung_add"))
                    .accessibilityIdentifier("ladder.rung.add.\(index)")
                }
                ForEach(Array(bonds.enumerated()), id: \.element.symbol) { bondIndex, bond in
                    rungBondRow(model, bond: bond, bondIndex: bondIndex, rungIndex: index)
                }
            }
        }
    }

    private func rungBondRow(
        _ model: LadderEditorViewModel,
        bond: RungBond,
        bondIndex: Int,
        rungIndex: Int
    ) -> some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(bond.displayName).font(.subheadline)
                if let maturity = bond.maturityDate {
                    Text(String(format: String(localized: "bond_maturity_until"), formatDate(maturity)))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            Spacer()
            if bond.isPriceFallback == true {
                Image(systemName: "exclamationmark.triangle.fill")
                    .foregroundStyle(.orange)
                    .font(.subheadline)
                    .accessibilityLabel(Text("strategy_price_fallback_warning"))
            }
            TextField(
                String(localized: "portfolio_price_placeholder"),
                text: Binding(
                    get: { model.bonds(inRung: rungIndex)[safe: bondIndex]?.priceString ?? "" },
                    set: { model.setPrice($0, bondIndex: bondIndex, rungIndex: rungIndex) }
                )
            )
            .multilineTextAlignment(.trailing)
            .frame(maxWidth: 90)
            #if os(iOS)
            .keyboardType(.decimalPad)
            #endif
            .font(.subheadline)
            Text(model.exchange.currencyCode)
                .font(.subheadline)
                .foregroundStyle(.secondary)
            Button {
                model.removeBond(at: bondIndex, inRung: rungIndex)
            } label: {
                Image(systemName: "xmark.circle.fill")
                    .foregroundStyle(.tertiary)
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(Text("ladder_rung_remove"))
        }
    }

    private func rungTitle(index: Int, target: Date) -> String {
        String(format: String(localized: "ladder_rung_format"), index + 1, formatDate(target))
    }

    // MARK: Unassigned positions

    /// Portfolio bonds the plan leaves out — the user must see them.
    @ViewBuilder
    private func unassignedSection(_ model: LadderEditorViewModel) -> some View {
        let unassigned = model.unassignedPositions
        if !unassigned.isEmpty {
            Section {
                ForEach(unassigned, id: \.symbol) { position in
                    HStack {
                        Text(position.displayName)
                        Spacer()
                        Text(String(
                            format: String(localized: "ladder_quantity_format"),
                            position.quantity
                        ))
                        .foregroundStyle(.secondary)
                    }
                }
            } header: {
                Text("ladder_unassigned_section")
            } footer: {
                Text("ladder_unassigned_footer")
            }
        }
    }

    // MARK: Allocation result

    @ViewBuilder
    private func allocationSection(_ model: LadderEditorViewModel) -> some View {
        Section("ladder_section_result") {
            if let output = model.output {
                maturityChart(model, output)
                ForEach(output.rungAllocations, id: \.index) { rung in
                    allocationRows(rung)
                }
                ResultRow(String(localized: "ladder_per_rung"), money(model, output.perRungBudget))
                ResultRow(String(localized: "ladder_total_cost"), money(model, output.totalCost))
                ResultRow(String(localized: "ladder_remainder"), money(model, output.remainder))
            } else {
                Text("ladder_result_hint")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
    }

    /// The rung silhouette as horizontal bars: one row per filled rung
    /// (Y axis), each bar running from the ladder's start to the rung's
    /// maturity date (X axis) — the staircase from shortest to longest.
    private func maturityChart(
        _ model: LadderEditorViewModel,
        _ output: LadderEditorViewModel.Output
    ) -> some View {
        Chart(output.rungAllocations, id: \.index) { rung in
            BarMark(
                xStart: .value("start", ladder.startDate),
                xEnd: .value("maturity", rung.targetDate),
                y: .value("rung", String(
                    format: String(localized: "ladder_rung_short_format"), rung.index + 1
                ))
            )
            .foregroundStyle(Color.accentColor)
            .cornerRadius(3)
        }
        .chartXScale(domain: ladder.startDate...(model.targetDates.last ?? ladder.startDate))
        .frame(height: CGFloat(output.rungAllocations.count) * 32 + 40)
        .padding(.vertical, 4)
        .accessibilityLabel(Text("ladder_chart_accessibility"))
    }

    @ViewBuilder
    private func allocationRows(_ rung: LadderEditorViewModel.RungAllocation) -> some View {
        ForEach(Array(rung.entries.enumerated()), id: \.offset) { _, entry in
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(entry.0.displayName)
                    Text(String(format: String(localized: "ladder_rung_short_format"), rung.index + 1))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                VStack(alignment: .trailing, spacing: 2) {
                    Text(String(format: String(localized: "ladder_quantity_format"), entry.1))
                        .fontWeight(.semibold)
                        // A rung the budget slice cannot afford is a planning
                        // problem — make it visible.
                        .foregroundStyle(entry.1 == 0 ? Color.red : Color.primary)
                    if let model {
                        Text(money(model, entry.2))
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
            }
        }
    }

    // MARK: Draft actions

    /// The draft's exits: back to the portfolio's state, or onto it.
    private func actionsSection(_ model: LadderEditorViewModel) -> some View {
        Section {
            HStack(spacing: 12) {
                Button {
                    model.resetToPortfolio()
                } label: {
                    Text("ladder_reset")
                        .font(.subheadline.weight(.semibold))
                        .lineLimit(1)
                        .minimumScaleFactor(0.5)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                }
                .buttonStyle(.bordered)
                .accessibilityIdentifier("ladder.reset")

                Button {
                    confirmApply = true
                } label: {
                    Text("ladder_apply")
                        .font(.subheadline.weight(.semibold))
                        .lineLimit(1)
                        .minimumScaleFactor(0.5)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                }
                .buttonStyle(.borderedProminent)
                .disabled(model.output == nil)
                .accessibilityIdentifier("ladder.apply")
            }
            .listRowInsets(EdgeInsets(top: 8, leading: 0, bottom: 8, trailing: 0))
            .listRowBackground(Color.clear)
        } footer: {
            Text("ladder_actions_footer")
        }
    }

    private func money(_ model: LadderEditorViewModel, _ amount: Decimal) -> String {
        formatMoney(amount, currencyCode: model.exchange.currencyCode)
    }
}

/// Which rung the picker is filling.
private struct RungPickerTarget: Identifiable {
    let index: Int
    let date: Date
    var id: Int { index }
}

// MARK: - Grid setup (term × step)

/// Step 2 of the strategy: the rung grid. Term in years and rung spacing in
/// months; the rung count is derived. Pushed inside the strategies sheet.
struct LadderSetupView: View {
    let onCreate: (_ termYears: Int, _ stepMonths: Int) -> Void

    @State private var termYears = 5
    @State private var stepMonths = 6

    private var rungCount: Int { max(1, termYears * 12 / stepMonths) }

    var body: some View {
        Form {
            Picker(String(localized: "ladder_setup_term"), selection: $termYears) {
                ForEach(1...10, id: \.self) { years in
                    Text("\(years)").tag(years)
                }
            }
            Picker(String(localized: "ladder_setup_step"), selection: $stepMonths) {
                Text("ladder_step_3").tag(3)
                Text("ladder_step_6").tag(6)
                Text("ladder_step_12").tag(12)
            }
            ResultRow(
                String(localized: "ladder_setup_rungs"),
                String(rungCount)
            )
        }
        #if os(macOS)
        .formStyle(.grouped)
        #endif
        .navigationTitle(Text("ladder_create_title"))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(String(localized: "ladder_setup_create")) {
                    onCreate(termYears, stepMonths)
                }
                .accessibilityIdentifier("ladder.create")
            }
        }
    }
}

// MARK: - Strategy description

/// What the ladder strategy is and how the screen maps onto its steps.
struct LadderStrategyInfoView: View {
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text("ladder_info_intro")
                    Text("ladder_info_steps")
                    Text("ladder_info_benefit")
                        .foregroundStyle(.secondary)
                }
                .padding()
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .navigationTitle(Text("ladder_info_title"))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(String(localized: "action_done")) { dismiss() }
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 420, minHeight: 420)
        #endif
    }
}

// MARK: - Rung bond picker

/// Step 3 of the strategy: bonds for one rung. Pre-filtered to maturities
/// within ±1 week of the rung's target date; the search narrows further.
private struct RungBondPickerView: View {
    @Environment(\.dismiss) private var dismiss
    let model: LadderEditorViewModel
    let target: RungPickerTarget

    @State private var query = ""
    @State private var candidates: [BondSummary] = []
    @State private var loaded = false

    var body: some View {
        NavigationStack {
            Group {
                if !loaded || model.isLoadingMarket {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                } else if candidates.isEmpty {
                    ContentUnavailableView {
                        Label(String(localized: "ladder_picker_empty_title"), systemImage: "calendar.badge.exclamationmark")
                    } description: {
                        Text("ladder_picker_empty_description")
                    }
                } else {
                    List(candidates, id: \.symbol) { summary in
                        Button {
                            model.addBond(summary, toRung: target.index)
                            dismiss()
                        } label: {
                            candidateRow(summary)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("ladder.candidate.\(summary.symbol)")
                    }
                }
            }
            .navigationTitle(Text(String(
                format: String(localized: "ladder_picker_title"), formatDate(target.date)
            )))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            .searchable(
                text: $query,
                placement: .navigationBarDrawer(displayMode: .always),
                prompt: Text("bonds_search_prompt")
            )
            #else
            .searchable(text: $query, prompt: Text("bonds_search_prompt"))
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(String(localized: "portfolio_alert_cancel")) { dismiss() }
                }
            }
            .task { await refresh() }
            .onChange(of: query) { _, _ in
                Task { await refresh() }
            }
        }
        #if os(macOS)
        .frame(minWidth: 420, minHeight: 520)
        #endif
    }

    private func refresh() async {
        candidates = await model.candidates(forRung: target.index, query: query)
        loaded = true
    }

    private func candidateRow(_ summary: BondSummary) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(summary.displayName).font(.body)
                HStack(spacing: 8) {
                    if let maturity = summary.maturityDate {
                        Text(String(format: String(localized: "bond_maturity_until"), formatDate(maturity)))
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    if let stars = BondReliability.stars(forListingLevel: summary.listingLevel) {
                        ReliabilityStars(stars: stars, size: 9)
                    }
                }
            }
            Spacer()
            if let percent = summary.couponPercent {
                Text("\(formatDecimal(percent)) %")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
        }
        .contentShape(Rectangle())
    }
}

private extension Array {
    subscript(safe index: Int) -> Element? {
        indices.contains(index) ? self[index] : nil
    }
}
