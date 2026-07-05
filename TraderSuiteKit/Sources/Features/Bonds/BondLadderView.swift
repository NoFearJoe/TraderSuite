import SwiftUI
import Charts
import Core
import ExchangeKit
import Persistence

/// The ladder strategy, done in order: (1) budget, (2) a rung grid — term and
/// spacing, e.g. 5 years every 6 months, (3) bonds picked PER RUNG, maturing
/// near the rung's target date. This root screen lists the saved ladders;
/// "+" offers to start from the portfolio or from scratch.
struct BondLadderView: View {
    @Environment(AppEnvironment.self) private var env
    @State private var model: LadderListViewModel?
    @State private var showCreateDialog = false
    @State private var showStrategyInfo = false
    @State private var setupMode: LadderSetupMode?
    @State private var presentedLadder: BondLadderEntity?

    private var infoPlacement: ToolbarItemPlacement {
        #if os(iOS)
        .topBarLeading
        #else
        .navigation
        #endif
    }

    var body: some View {
        Group {
            if let model {
                ladderList(model)
            } else {
                ProgressView()
            }
        }
        .navigationTitle(Text("portfolio_ladder_button"))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: infoPlacement) {
                Button {
                    showStrategyInfo = true
                } label: {
                    Image(systemName: "info.circle")
                }
                .accessibilityLabel(Text("ladder_info_title"))
                .accessibilityIdentifier("ladder.info")
            }
            ToolbarItem(placement: .primaryAction) {
                Button {
                    showCreateDialog = true
                } label: {
                    Image(systemName: "plus")
                }
                .accessibilityLabel(Text("ladder_create_title"))
                .accessibilityIdentifier("ladder.add")
            }
        }
        .sheet(isPresented: $showStrategyInfo) {
            LadderStrategyInfoView()
        }
        .confirmationDialog(
            Text("ladder_create_title"),
            isPresented: $showCreateDialog,
            titleVisibility: .visible
        ) {
            Button(String(localized: "ladder_create_from_portfolio")) {
                setupMode = .portfolio
            }
            Button(String(localized: "ladder_create_blank")) {
                setupMode = .blank
            }
        }
        .sheet(item: $setupMode) { mode in
            LadderSetupView { termYears, stepMonths in
                if let created = model?.createLadder(
                    termYears: termYears,
                    stepMonths: stepMonths,
                    fromPortfolio: mode == .portfolio
                ) {
                    presentedLadder = created
                }
            }
        }
        .navigationDestination(item: $presentedLadder) { ladder in
            LadderEditorView(ladder: ladder)
        }
        .trackScreen(.bondLadder)
        .task {
            if model == nil {
                model = LadderListViewModel(
                    store: env.ladders,
                    bondStore: env.bonds,
                    portfolioStore: env.portfolios
                )
            }
        }
        .onAppear { model?.reload() }
    }

    @ViewBuilder
    private func ladderList(_ model: LadderListViewModel) -> some View {
        if model.ladders.isEmpty {
            ContentUnavailableView {
                Label(String(localized: "ladder_empty_title"), systemImage: "square.stack.3d.up")
            } description: {
                Text("ladder_empty_description")
            }
        } else {
            List {
                if let error = model.errorMessage {
                    Section { Text(error).foregroundStyle(.red).font(.footnote) }
                }
                ForEach(model.ladders, id: \.id) { ladder in
                    Button {
                        presentedLadder = ladder
                    } label: {
                        ladderRow(ladder)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("ladder.row.\(ladder.id.uuidString)")
                }
                .onDelete { offsets in
                    let items = model.ladders
                    for index in offsets where items.indices.contains(index) {
                        model.delete(items[index])
                    }
                }
            }
        }
    }

    private func ladderRow(_ ladder: BondLadderEntity) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(ladder.name).font(.headline)
                Text(String(format: String(localized: "ladder_row_rungs_format"), ladder.rungCount))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            if ladder.budget > 0 {
                Text(formatMoney(ladder.budget, currencyCode: ExchangeID.moex.currencyCode))
                    .foregroundStyle(.secondary)
            }
        }
        .contentShape(Rectangle())
    }
}

// MARK: - Strategy description

/// What the ladder strategy is and how the screen maps onto its steps.
private struct LadderStrategyInfoView: View {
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

/// How a new ladder starts: seeded from the portfolio or empty.
private enum LadderSetupMode: String, Identifiable {
    case portfolio
    case blank

    var id: String { rawValue }
}

// MARK: - Setup sheet (term × step)

/// Step 2 of the strategy: the rung grid. Term in years and rung spacing in
/// months; the rung count is derived.
private struct LadderSetupView: View {
    @Environment(\.dismiss) private var dismiss
    let onCreate: (_ termYears: Int, _ stepMonths: Int) -> Void

    @State private var termYears = 5
    @State private var stepMonths = 6

    private var rungCount: Int { max(1, termYears * 12 / stepMonths) }

    var body: some View {
        NavigationStack {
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
                        dismiss()
                    }
                    .accessibilityIdentifier("ladder.create")
                }
                ToolbarItem(placement: .cancellationAction) {
                    Button(String(localized: "portfolio_alert_cancel")) { dismiss() }
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 380, minHeight: 320)
        #endif
    }
}

// MARK: - Editor

/// One ladder: budget, the rung grid with its bonds, and the allocation with
/// the maturity chart.
private struct LadderEditorView: View {
    @Environment(AppEnvironment.self) private var env
    let ladder: BondLadderEntity
    @State private var model: LadderEditorViewModel?
    /// The rung whose picker is open.
    @State private var pickerTarget: RungPickerTarget?

    var body: some View {
        Group {
            if let model {
                editorForm(model)
            } else {
                ProgressView()
            }
        }
        .navigationTitle(ladder.name)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .trackScreen(.bondLadderEditor)
        .task {
            if model == nil {
                model = LadderEditorViewModel(
                    ladder: ladder, store: env.ladders, registry: env.registry
                )
            }
        }
        .sheet(item: $pickerTarget) { target in
            if let model {
                RungBondPickerView(model: model, target: target)
            }
        }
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
            allocationSection(model)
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
            Text("ladder_rungs_footer")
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

    // MARK: Allocation

    @ViewBuilder
    private func allocationSection(_ model: LadderEditorViewModel) -> some View {
        Section("ladder_section_result") {
            if let output = model.output {
                maturityChart(output)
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
    private func maturityChart(_ output: LadderEditorViewModel.Output) -> some View {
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
        .chartXScale(domain: ladder.startDate...(model?.targetDates.last ?? ladder.startDate))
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

#Preview {
    NavigationStack { BondLadderView() }
        .environment(AppEnvironment.inMemory())
}
