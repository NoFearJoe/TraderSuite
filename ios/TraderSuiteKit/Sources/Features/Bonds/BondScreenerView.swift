import SwiftUI
import Core
import ExchangeKit

// The bond screener and compare screens (web 2026-12-06, iOS 2026-12-20; PAID — the bonds tab gates
// the entry). A port of the web's `BondScreener.tsx`; the logic is `BondScreener.swift` /
// `BondAnalytics.swift`.

/// Where the bonds tab pushes its tools.
enum BondsToolDestination: Hashable {
    case screener
    case compare([String])
}

/// The screener shows the first rows only: the full MOEX list is ~3k bonds.
private let screenerShownLimit = 200

private extension ScreenerSort {
    var titleKey: String { "web_screener_sort_\(rawValue)" }
}

private extension ScreenerCouponType {
    var title: String {
        switch self {
        case .fixed: return L("web_analytics_coupon_fixed")
        case .floating: return L("web_analytics_coupon_floating")
        case .indexed: return L("web_screener_coupon_indexed")
        case .unknown: return L("web_screener_coupon_unknown")
        }
    }
}

private extension TriState {
    var title: String {
        switch self {
        case .any: return L("web_screener_any")
        case .exclude: return L("web_screener_exclude")
        case .only: return L("web_screener_only")
        }
    }
}

@MainActor
private func decimalPercent(_ value: Decimal?) -> String {
    value.map { analyticsPercent(NSDecimalNumber(decimal: $0).doubleValue / 100) } ?? "—"
}

struct BondScreenerView: View {
    @State var model: BondScreenerViewModel
    let onOpen: (BondSummary) -> Void
    let onCompare: ([String]) -> Void
    @State private var selected: [String] = []
    @State private var showFilters = false

    var body: some View {
        let quoted = BondScreener.hasQuotedYields(model.list)
        List {
            if let error = model.errorMessage {
                Section { Text(error).foregroundStyle(.red).font(.footnote) }
            }
            Section {
                TextField(L("web_screener_query"), text: binding(\.query))
                    .accessibilityIdentifier("screener.query")
                DisclosureGroup(isExpanded: $showFilters) {
                    filters(quoted: quoted)
                } label: {
                    Text(model.filters.activeCount > 0
                         ? String(format: L("web_screener_filters_count"), model.filters.activeCount)
                         : L("web_screener_filters"))
                }
                // Picking the active sort again flips its direction (the web's column headers).
                Menu {
                    ForEach(ScreenerSort.allCases.filter { quoted || ![.yield, .spread, .duration].contains($0) }, id: \.self) { sort in
                        Button { model.sortBy(sort) } label: {
                            if sort == model.filters.sort {
                                Label(L(sort.titleKey), systemImage: model.filters.ascending ? "arrow.up" : "arrow.down")
                            } else {
                                Text(L(sort.titleKey))
                            }
                        }
                    }
                } label: {
                    HStack {
                        Text(L("web_screener_sort")).foregroundStyle(.primary)
                        Spacer()
                        Text(L(model.filters.sort.titleKey))
                        Image(systemName: model.filters.ascending ? "arrow.up" : "arrow.down")
                    }
                }
                .accessibilityIdentifier("screener.sort")
                if model.filters.activeCount > 0 {
                    Button(L("web_screener_reset"), role: .destructive) { model.reset() }
                        .buttonStyle(.borderless)
                }
            }
            results(quoted: quoted)
        }
        .navigationTitle(Text(L("web_screener_title")))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button(String(format: L("web_screener_compare"), selected.count)) { onCompare(selected) }
                    .disabled(selected.isEmpty)
                    .accessibilityIdentifier("screener.compare")
            }
        }
        .task { if !model.isLoaded { await model.load() } }
    }

    private func binding(_ keyPath: WritableKeyPath<ScreenerFilters, String>) -> Binding<String> {
        Binding(get: { model.filters[keyPath: keyPath] }, set: { value in model.update { $0[keyPath: keyPath] = value } })
    }

    @ViewBuilder
    private func filters(quoted: Bool) -> some View {
        ForEach(BondCategory.allCases, id: \.self) { category in
            Toggle(analyticsCategoryLabel(category.rawValue), isOn: Binding(
                get: { model.filters.categories.contains(category) },
                set: { on in model.update { f in f.categories = BondCategory.allCases.filter { $0 == category ? on : f.categories.contains($0) } } }
            ))
        }
        ForEach(ScreenerCouponType.allCases, id: \.self) { type in
            Toggle(type.title, isOn: Binding(
                get: { model.filters.couponTypes.contains(type) },
                set: { on in model.update { f in f.couponTypes = ScreenerCouponType.allCases.filter { $0 == type ? on : f.couponTypes.contains($0) } } }
            ))
        }
        let currencies = BondScreener.currencies(model.list)
        if currencies.count > 1 {
            Picker(L("web_analytics_by_currency"), selection: binding(\.currency)) {
                Text(L("web_screener_any")).tag("")
                ForEach(currencies, id: \.self) { Text($0).tag($0) }
            }
        }
        triPicker(L("web_screener_amortizing_filter"), \.amortizing)
        triPicker(L("web_screener_offer_filter"), \.offer)
        range(L("web_screener_years"), \.minYears, \.maxYears)
        if quoted {
            range(L("web_screener_yield_range"), \.minYield, \.maxYield)
            HStack {
                Text(L("web_screener_max_duration"))
                Spacer()
                numberField(L("web_screener_to"), binding(\.maxDuration))
            }
        }
        Picker(L("web_screener_listing"), selection: Binding(
            get: { model.filters.maxListingLevel },
            set: { value in model.update { $0.maxListingLevel = value } }
        )) {
            Text(L("web_screener_any")).tag(0)
            ForEach(1...3, id: \.self) { Text(String(format: L("web_screener_level"), $0)).tag($0) }
        }
    }

    private func triPicker(_ title: String, _ keyPath: WritableKeyPath<ScreenerFilters, TriState>) -> some View {
        Picker(title, selection: Binding(
            get: { model.filters[keyPath: keyPath] },
            set: { value in model.update { $0[keyPath: keyPath] = value } }
        )) {
            ForEach(TriState.allCases, id: \.self) { Text($0.title).tag($0) }
        }
    }

    private func range(_ title: String, _ min: WritableKeyPath<ScreenerFilters, String>, _ max: WritableKeyPath<ScreenerFilters, String>) -> some View {
        HStack {
            Text(title)
            Spacer()
            numberField(L("web_screener_from"), binding(min))
            numberField(L("web_screener_to"), binding(max))
        }
    }

    private func numberField(_ prompt: String, _ text: Binding<String>) -> some View {
        TextField(prompt, text: text)
            .multilineTextAlignment(.trailing)
            .frame(width: 64)
            #if os(iOS)
            .keyboardType(.decimalPad)
            #endif
    }

    @ViewBuilder
    private func results(quoted: Bool) -> some View {
        if model.isLoading && model.list.isEmpty {
            Section {
                HStack(spacing: 8) {
                    ProgressView()
                    Text(L("web_screener_loading")).foregroundStyle(.secondary)
                }
            }
        } else if model.isLoaded && model.results.isEmpty {
            Section { Text(L("web_screener_nothing")).foregroundStyle(.secondary) }
        } else if !model.results.isEmpty {
            Section {
                ForEach(model.results.prefix(screenerShownLimit), id: \.symbol) { bond in
                    row(bond, quoted: quoted)
                }
            } header: {
                Text(String(format: L("web_screener_found"), model.results.count))
            } footer: {
                VStack(alignment: .leading, spacing: 4) {
                    if model.results.count > screenerShownLimit {
                        Text(String(format: L("web_screener_shown"), screenerShownLimit))
                    }
                    Text(L(quoted ? "web_screener_footer" : "web_screener_footer_no_yields"))
                }
            }
        }
    }

    private func row(_ bond: BondSummary, quoted: Bool) -> some View {
        let isSelected = selected.contains(bond.symbol)
        let redemption = bond.offerDate.flatMap { $0 > .now ? $0 : nil } ?? bond.maturityDate
        var details: [String] = []
        if let date = redemption {
            details.append(formatDate(date) + (bond.offerDate.map { $0 > .now } == true ? " · " + L("web_screener_offer") : ""))
        }
        if let coupon = bond.couponPercent { details.append(L("web_screener_sort_coupon") + " " + decimalPercent(coupon)) }
        if quoted, let days = bond.durationDays { details.append(String(format: L("web_analytics_years"), analyticsYears(Double(days) / 365))) }
        if bond.isAmortizing == true { details.append(L("web_screener_amortizing")) }
        return HStack(spacing: 12) {
            Button {
                if isSelected {
                    selected.removeAll { $0 == bond.symbol }
                } else if selected.count < maxCompared {
                    selected.append(bond.symbol)
                }
            } label: {
                Image(systemName: isSelected ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(isSelected ? Color.accentColor : .secondary)
                    .imageScale(.large)
            }
            .buttonStyle(.borderless)
            .disabled(!isSelected && selected.count >= maxCompared)
            .accessibilityLabel(Text(String(format: L("web_screener_select_bond"), bond.displayName)))
            .accessibilityIdentifier("screener.select.\(bond.symbol)")
            Button { onOpen(bond) } label: {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(bond.displayName)
                        Text(details.joined(separator: " · ")).font(.footnote).foregroundStyle(.secondary)
                    }
                    Spacer()
                    if quoted {
                        VStack(alignment: .trailing, spacing: 2) {
                            Text(decimalPercent(bond.yieldPercent) + (bond.yieldToOffer == true ? "*" : ""))
                                .monospacedDigit()
                            if let spread = bond.spreadBp {
                                Text(String(format: L("web_analytics_spread"), "\(spread)")).font(.footnote).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
        .accessibilityIdentifier("screener.row.\(bond.symbol)")
    }
}

struct BondCompareView: View {
    @State var model: BondCompareViewModel
    let onOpen: (BondSummary) -> Void
    @State private var query = ""

    var body: some View {
        List {
            if let error = model.errorMessage {
                Section { Text(error).foregroundStyle(.red).font(.footnote) }
            }
            let unknown = model.symbols.filter { symbol in !model.list.isEmpty && !model.list.contains { $0.symbol == symbol } }
            if !unknown.isEmpty {
                Section { Text(String(format: L("web_compare_unknown"), unknown.joined(separator: ", "))).font(.footnote).foregroundStyle(.orange) }
            }
            if model.symbols.count < maxCompared {
                Section(L("web_compare_add")) {
                    TextField(L("web_screener_query"), text: $query)
                        .accessibilityIdentifier("compare.query")
                    ForEach(model.search(query).prefix(8), id: \.symbol) { bond in
                        Button {
                            query = ""
                            Task { await model.add(bond.symbol) }
                        } label: {
                            Label(bond.displayName, systemImage: "plus.circle")
                        }
                        .buttonStyle(.borderless)
                    }
                }
            }
            if model.columns.isEmpty && !model.isLoading {
                Section {
                    ContentUnavailableView {
                        Label(L("web_compare_empty_title"), systemImage: "rectangle.split.3x1")
                    } description: {
                        Text(L("web_compare_empty_description"))
                    }
                }
            } else if !model.columns.isEmpty {
                Section {
                    ScrollView(.horizontal) {
                        table
                    }
                } footer: {
                    Text(L("web_compare_footer"))
                }
            }
            if model.isLoading {
                Section { ProgressView().frame(maxWidth: .infinity) }
            }
        }
        .navigationTitle(Text(L("web_compare_title")))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .task { await model.load() }
    }

    private var rows: [(String, (CompareColumn) -> String)] {
        let yes = L("web_compare_yes"), no = L("web_compare_no")
        return [
            (L("web_compare_issuer"), { $0.issuer.map { shortIssuerName($0.name) } ?? "—" }),
            (L("web_analytics_by_category"), { $0.summary.category.map { analyticsCategoryLabel($0.rawValue) } ?? "—" }),
            (L("web_compare_price"), { $0.summary.lastPricePercent.map { formatDecimal($0) + " %" } ?? "—" }),
            (L("web_compare_market_yield"), { col in col.summary.yieldPercent.map { analyticsPercent(NSDecimalNumber(decimal: $0).doubleValue / 100) } ?? "—" }),
            (L("web_compare_model_yield"), { "≈ " + analyticsPercent($0.metrics?.yield) }),
            (L("web_compare_net_yield"), { "≈ " + analyticsPercent($0.netYield) }),
            (L("web_analytics_duration"), { String(format: L("web_analytics_years"), analyticsYears($0.metrics?.macaulayYears)) }),
            (L("web_compare_shock"), { analyticsPercent($0.shockUp) }),
            (L("web_screener_column_redemption"), { $0.summary.maturityDate.map(formatDate) ?? "—" }),
            (L("web_compare_offer"), { $0.summary.offerDate.map(formatDate) ?? no }),
            (L("web_compare_coupon_type"), { col in
                switch col.summary.couponType {
                case .fixed: return L("web_analytics_coupon_fixed")
                case .floating: return L("web_analytics_coupon_floating")
                case .indexed: return L("web_screener_coupon_indexed")
                case nil: return L("web_analytics_coupon_unknown")
                }
            }),
            (L("web_screener_sort_coupon"), { col in col.summary.couponPercent.map { analyticsPercent(NSDecimalNumber(decimal: $0).doubleValue / 100) } ?? "—" }),
            (L("web_compare_coupons_per_year"), { $0.couponsPerYear.map(String.init) ?? "—" }),
            (L("web_compare_next_coupon"), { $0.nextCoupon.map(formatDate) ?? "—" }),
            (L("web_compare_accrued"), { col in col.summary.accruedInterest.map { formatMoney($0, currencyCode: col.summary.currencyCode) } ?? "—" }),
            (L("web_compare_face"), { formatMoney($0.summary.faceValue, currencyCode: $0.summary.currencyCode) }),
            (L("web_screener_amortizing"), { $0.summary.isAmortizing == true ? yes : no }),
        ]
    }

    private var table: some View {
        Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 8) {
            GridRow {
                Text("")
                ForEach(model.columns) { column in
                    VStack(alignment: .leading, spacing: 4) {
                        Button { onOpen(column.summary) } label: {
                            Text(column.summary.displayName).font(.subheadline.weight(.semibold)).multilineTextAlignment(.leading)
                        }
                        .buttonStyle(.borderless)
                        .accessibilityLabel(Text(L("web_compare_open")))
                        Button(role: .destructive) { model.remove(column.summary.symbol) } label: {
                            Image(systemName: "xmark.circle")
                        }
                        .buttonStyle(.borderless)
                        .accessibilityLabel(Text(L("web_compare_remove")))
                    }
                    .frame(width: 140, alignment: .leading)
                }
            }
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                Divider()
                GridRow {
                    Text(row.0).font(.footnote).foregroundStyle(.secondary).frame(width: 120, alignment: .leading)
                    ForEach(model.columns) { column in
                        Text(row.1(column)).font(.footnote).monospacedDigit().frame(width: 140, alignment: .leading)
                    }
                }
            }
        }
        .padding(.vertical, 4)
    }
}
