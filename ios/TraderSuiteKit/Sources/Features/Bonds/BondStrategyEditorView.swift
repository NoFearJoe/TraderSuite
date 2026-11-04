import SwiftUI
import Core
import ExchangeKit
import Persistence

/// The bucket-strategy editor (bullet / barbell / income): kind parameters,
/// the buckets with their bonds and prices, the allocation summary, and the
/// ladder-style draft actions — apply to portfolio / reset / delete.
struct BondStrategyEditorView: View {
    @Environment(AppEnvironment.self) private var env
    @Environment(\.dismiss) private var dismiss
    let entity: BondStrategyEntity

    @State private var model: BondStrategyEditorViewModel?
    /// Which bucket the bond picker is adding into.
    @State private var pickerBucket: PickedBucket?
    @State private var showApplyAlert = false
    @State private var showDeleteAlert = false
    @State private var isAutoFilling = false

    var body: some View {
        Group {
            if let model {
                EditorContent(
                    model: model,
                    pickerBucket: $pickerBucket,
                    showApplyAlert: $showApplyAlert,
                    showDeleteAlert: $showDeleteAlert,
                    isAutoFilling: $isAutoFilling,
                    // The strategy has done its job — back to the portfolio
                    // (the ladder editor's behavior).
                    onApplied: { dismiss() }
                )
            } else {
                ProgressView()
            }
        }
        .navigationTitle(Text("strategy_editor_title"))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            // Deletion lives in the toolbar, like the ladder editor.
            ToolbarItem(placement: .secondaryAction) {
                Button(role: .destructive) {
                    showDeleteAlert = true
                } label: {
                    Label("ladder_delete", systemImage: "trash")
                }
                .accessibilityIdentifier("strategy.delete")
            }
        }
        .trackScreen(.bondStrategyEditor)
        .task {
            if model == nil {
                model = BondStrategyEditorViewModel(
                    entity: entity,
                    store: env.bondStrategies,
                    portfolioStore: env.portfolios,
                    bondStore: env.bonds,
                    registry: env.registry
                )
            }
        }
        .alert(Text("ladder_delete_confirm_title"), isPresented: $showDeleteAlert) {
            Button(String(localized: "ladder_delete"), role: .destructive) {
                if model?.deleteStrategy() == true { dismiss() }
            }
            Button(String(localized: "portfolio_alert_cancel"), role: .cancel) {}
        } message: {
            Text("strategy_delete_confirm_message")
        }
    }
}

// MARK: - Content

private struct EditorContent: View {
    @Bindable var model: BondStrategyEditorViewModel
    @Binding var pickerBucket: PickedBucket?
    @Binding var showApplyAlert: Bool
    @Binding var showDeleteAlert: Bool
    @Binding var isAutoFilling: Bool
    /// A successful apply closes the editor (the host pops it).
    let onApplied: () -> Void

    var body: some View {
        Form {
            if let error = model.errorMessage {
                Section { Text(error).foregroundStyle(.red).font(.footnote) }
            }
            paramsSection
            budgetSection
            if model.kind == .income {
                coverageSection
            }
            ForEach(0..<model.bucketCount, id: \.self) { index in
                bucketSection(index)
            }
            unassignedSection
            allocationSection
            actionsSection
        }
        .dismissKeyboardOnTap()
        #if os(macOS)
        .formStyle(.grouped)
        #endif
        .sheet(item: $pickerBucket) { picked in
            BucketBondPickerView(model: model, bucket: picked.index)
        }
        .alert(Text("ladder_apply_confirm_title"), isPresented: $showApplyAlert) {
            if model.unassignedPositions.isEmpty {
                Button(String(localized: "ladder_apply")) {
                    if model.applyToPortfolio() { onApplied() }
                }
            } else {
                Button(String(localized: "ladder_apply_keep")) {
                    if model.applyToPortfolio(keepingUnassigned: true) { onApplied() }
                }
                Button(String(localized: "ladder_apply_remove"), role: .destructive) {
                    if model.applyToPortfolio(keepingUnassigned: false) { onApplied() }
                }
            }
            Button(String(localized: "portfolio_alert_cancel"), role: .cancel) {}
        } message: {
            Text(applyMessage)
        }
    }

    private var applyMessage: String {
        var parts = [String(localized: "strategy_apply_confirm_message")]
        let unassigned = model.unassignedPositions.count
        if unassigned > 0 {
            parts.append(String(
                format: String(localized: "ladder_apply_unassigned_format"), unassigned
            ))
        }
        if model.kind == .barbell, model.emptyBucketCount > 0 {
            parts.append(String(
                format: String(localized: "strategy_apply_empty_format"), model.emptyBucketCount
            ))
        }
        return parts.joined(separator: "\n\n")
    }

    // MARK: Parameters

    @ViewBuilder
    private var paramsSection: some View {
        switch model.kind {
        case .bullet:
            Section {
                DatePicker(
                    String(localized: "strategy_bullet_target"),
                    selection: Binding(
                        get: { model.payload.targetDate ?? Date() },
                        set: { model.setTargetDate($0) }
                    ),
                    displayedComponents: .date
                )
                Stepper(
                    String(format: String(localized: "strategy_bullet_window_format"),
                           model.payload.windowMonths ?? 6),
                    value: Binding(
                        get: { model.payload.windowMonths ?? 6 },
                        set: { model.setWindowMonths($0) }
                    ),
                    in: 1...24
                )
            } header: {
                Text("section_parameters")
            } footer: {
                Text("strategy_bullet_params_footer")
            }
        case .barbell:
            Section {
                Stepper(
                    String(format: String(localized: "strategy_barbell_share_format"),
                           model.payload.shortSharePercent ?? 50,
                           100 - (model.payload.shortSharePercent ?? 50)),
                    value: Binding(
                        get: { model.payload.shortSharePercent ?? 50 },
                        set: { model.setShortShare($0) }
                    ),
                    in: 10...90,
                    step: 5
                )
                Stepper(
                    String(format: String(localized: "strategy_barbell_short_format"),
                           model.payload.shortMaxYears ?? 3),
                    value: Binding(
                        get: { model.payload.shortMaxYears ?? 3 },
                        set: { model.setShortMaxYears($0) }
                    ),
                    in: 1...10
                )
                Stepper(
                    String(format: String(localized: "strategy_barbell_long_format"),
                           model.payload.longMinYears ?? 10),
                    value: Binding(
                        get: { model.payload.longMinYears ?? 10 },
                        set: { model.setLongMinYears($0) }
                    ),
                    in: 2...30
                )
            } header: {
                Text("section_parameters")
            } footer: {
                Text("strategy_barbell_params_footer")
            }
        case .income:
            EmptyView()
        }
    }

    private var budgetSection: some View {
        Section("ladder_section_budget") {
            DecimalField(
                String(format: String(localized: "ladder_budget_field"),
                       model.exchange.currencyCode),
                text: Binding(
                    get: { model.budgetText },
                    set: { model.setBudget($0) }
                ),
                accessibilityID: "strategy.budget"
            )
        }
    }

    // MARK: Income coverage

    private static let monthColumns = Array(
        repeating: GridItem(.flexible(), spacing: 6), count: 6
    )

    private var coverageSection: some View {
        let covered = model.coveredMonths
        return Section {
            // Standard row insets on the card background — zero insets push
            // the edge chips under the section's rounded corners and they
            // get clipped (the strategies_intro gotcha class).
            LazyVGrid(columns: Self.monthColumns, spacing: 6) {
                ForEach(1...12, id: \.self) { month in
                    Text(Self.monthSymbol(month))
                        .font(.caption.weight(.semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                        .background(
                            covered.contains(month)
                                ? Color.accentColor.opacity(0.8)
                                : Color.secondary.opacity(0.15),
                            in: RoundedRectangle(cornerRadius: 6, style: .continuous)
                        )
                        .foregroundStyle(covered.contains(month) ? .white : .secondary)
                }
            }
            .padding(.vertical, 2)

            // Borderless + contentShape: the tap-arbitration gotcha again.
            Button {
                isAutoFilling = true
                Task {
                    _ = await model.autoFillIncome()
                    isAutoFilling = false
                }
            } label: {
                HStack {
                    if isAutoFilling {
                        ProgressView()
                        Text("strategy_income_autofill_loading")
                    } else {
                        Label(String(localized: "strategy_income_autofill"), systemImage: "wand.and.stars")
                            .foregroundStyle(Color.accentColor)
                    }
                    Spacer()
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .disabled(isAutoFilling || covered.count == 12)
            .accessibilityIdentifier("strategy.autofill")
        } header: {
            Text("strategy_income_coverage")
        } footer: {
            Text(covered.count == 12
                ? "strategy_income_coverage_full"
                : "strategy_income_coverage_footer")
        }
    }

    private static func monthSymbol(_ month: Int) -> String {
        let symbols = Calendar.current.shortStandaloneMonthSymbols
        guard symbols.indices.contains(month - 1) else { return "\(month)" }
        return symbols[month - 1].uppercased()
    }

    // MARK: Buckets

    private func bucketTitle(_ index: Int) -> String {
        switch model.kind {
        case .bullet:
            return String(localized: "strategy_bucket_bullet")
        case .barbell:
            return index == 0
                ? String(format: String(localized: "strategy_bucket_short_format"),
                         model.payload.shortMaxYears ?? 3)
                : String(format: String(localized: "strategy_bucket_long_format"),
                         model.payload.longMinYears ?? 10)
        case .income:
            return String(localized: "strategy_bucket_income")
        }
    }

    private func bucketSection(_ index: Int) -> some View {
        Section {
            let bonds = model.bonds(inBucket: index)
            ForEach(Array(bonds.enumerated()), id: \.element.symbol) { bondIndex, bond in
                bucketRow(bond, bondIndex: bondIndex, bucket: index)
            }
            .onDelete { offsets in
                for offset in offsets.sorted(by: >) {
                    model.removeBond(at: offset, inBucket: index)
                }
            }
            // Plain style + full-width contentShape: a default-styled button
            // in a section whose sibling rows hold TextFields loses plain
            // taps to the list's gesture arbitration (the project gotcha —
            // the ladder's rung cells use the same fix).
            Button {
                pickerBucket = PickedBucket(index: index)
            } label: {
                HStack {
                    Label(String(localized: "strategy_add_bond"), systemImage: "plus")
                        .foregroundStyle(Color.accentColor)
                    Spacer()
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityIdentifier("strategy.addBond.\(index)")
        } header: {
            Text(bucketTitle(index))
        } footer: {
            if model.hasFallbackPrices(inBucket: index) {
                Label(
                    String(localized: "strategy_price_fallback_warning"),
                    systemImage: "exclamationmark.triangle.fill"
                )
                .foregroundStyle(.orange)
            }
        }
    }

    private func bucketRow(_ bond: RungBond, bondIndex: Int, bucket: Int) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(bond.displayName)
                Spacer()
                if let maturity = bond.maturityDate {
                    Text(formatDate(maturity))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            HStack(spacing: 8) {
                if bond.isPriceFallback == true {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(.orange)
                        .font(.subheadline)
                        .accessibilityLabel(Text("strategy_price_fallback_warning"))
                }
                DecimalField(
                    String(format: String(localized: "strategy_price_field"),
                           model.exchange.currencyCode),
                    text: Binding(
                        get: { bond.priceString },
                        set: { model.setPrice($0, bondIndex: bondIndex, bucketIndex: bucket) }
                    ),
                    accessibilityID: "strategy.price.\(bond.symbol)"
                )
                .font(.subheadline)
            }
        }
        .padding(.vertical, 2)
    }

    // MARK: Unassigned & allocation

    @ViewBuilder
    private var unassignedSection: some View {
        let unassigned = model.unassignedPositions
        if !unassigned.isEmpty {
            Section {
                ForEach(unassigned, id: \.symbol) { position in
                    HStack {
                        Text(position.displayName)
                        Spacer()
                        Text("\(position.quantity) \(String(localized: "portfolio_pieces_suffix"))")
                            .foregroundStyle(.secondary)
                    }
                }
            } header: {
                Text("strategy_unassigned_section")
            } footer: {
                Text("strategy_unassigned_footer")
            }
        }
    }

    @ViewBuilder
    private var allocationSection: some View {
        if let output = model.output {
            Section {
                ForEach(output.bucketAllocations, id: \.index) { bucket in
                    ForEach(bucket.entries, id: \.bond.symbol) { entry in
                        HStack {
                            Text(entry.bond.displayName)
                            Spacer()
                            Text("\(entry.quantity) \(String(localized: "portfolio_pieces_suffix")) · \(money(entry.cost))")
                                .foregroundStyle(.secondary)
                                .font(.subheadline)
                        }
                    }
                }
                ResultRow(String(localized: "ladder_total_cost"), money(output.totalCost))
                ResultRow(String(localized: "ladder_remainder"), money(output.remainder))
            } header: {
                Text("strategy_allocation_section")
            } footer: {
                Text("strategy_allocation_footer")
            }
        }
    }

    /// EXPLICIT button styles only: default-styled buttons in these forms
    /// lose plain taps to the list's gesture arbitration (the project
    /// gotcha) — mirrors the ladder editor's action row verbatim.
    private var actionsSection: some View {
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
                .accessibilityIdentifier("strategy.reset")

                Button {
                    showApplyAlert = true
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
                .accessibilityIdentifier("strategy.apply")
            }
            .listRowInsets(EdgeInsets(top: 8, leading: 0, bottom: 8, trailing: 0))
            .listRowBackground(Color.clear)
        }
    }

    private func money(_ value: Decimal) -> String {
        formatMoney(value, currencyCode: model.exchange.currencyCode)
    }
}

// MARK: - Bucket picker

/// Pick a bond into a bucket: candidates are pre-filtered to the bucket's
/// maturity window (any maturity for the income strategy), searchable.
private struct BucketBondPickerView: View {
    @Environment(\.dismiss) private var dismiss
    let model: BondStrategyEditorViewModel
    let bucket: Int

    @State private var query = ""
    @State private var candidates: [BondSummary] = []
    @State private var isLoading = true

    var body: some View {
        NavigationStack {
            List {
                if isLoading {
                    HStack {
                        ProgressView()
                        Text("bond_schedule_loading").foregroundStyle(.secondary)
                    }
                } else if candidates.isEmpty {
                    Text("strategy_picker_empty")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                } else {
                    ForEach(candidates, id: \.symbol) { summary in
                        Button {
                            model.addBond(summary, toBucket: bucket)
                            dismiss()
                        } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(summary.displayName)
                                    if let maturity = summary.maturityDate {
                                        Text(formatDate(maturity))
                                            .font(.footnote)
                                            .foregroundStyle(.secondary)
                                    }
                                }
                                Spacer()
                                if let coupon = summary.couponPercent {
                                    Text("\(formatDecimal(coupon)) %")
                                        .font(.subheadline)
                                        .foregroundStyle(.secondary)
                                }
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("strategyPick.\(summary.symbol)")
                    }
                }
            }
            .searchable(text: $query, prompt: Text("bonds_search_prompt"))
            .navigationTitle(Text("strategy_add_bond"))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(String(localized: "portfolio_alert_cancel")) { dismiss() }
                }
            }
            .task { await reload() }
            .onChange(of: query) {
                Task { await reload() }
            }
        }
        #if os(macOS)
        .frame(minWidth: 420, minHeight: 520)
        #endif
    }

    private func reload() async {
        isLoading = candidates.isEmpty
        candidates = await model.candidates(forBucket: bucket, query: query)
        isLoading = false
    }
}

/// `sheet(item:)` needs an Identifiable payload for the picked bucket.
struct PickedBucket: Identifiable {
    let index: Int
    var id: Int { index }
}

// MARK: - Strategy descriptions

/// Plain-language description of one bucket strategy, shown from the info
/// button on the strategies picker.
struct BondStrategyInfoView: View {
    @Environment(\.dismiss) private var dismiss
    let kind: BondStrategyKind

    var body: some View {
        NavigationStack {
            ScrollView {
                Text(bodyKey)
                    .font(.callout)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding()
            }
            .navigationTitle(Text(String(localized: kind.titleKey)))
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
        .frame(minWidth: 420, minHeight: 360)
        #endif
    }

    private var bodyKey: LocalizedStringKey {
        switch kind {
        case .bullet:  "strategy_bullet_info"
        case .barbell: "strategy_barbell_info"
        case .income:  "strategy_income_info"
        }
    }
}
