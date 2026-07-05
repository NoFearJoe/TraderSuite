import SwiftUI
import Core
import ExchangeKit
import Persistence

/// Root screen of the bonds tab: the tracked-bond list plus a native search
/// field to find and add bonds by name, symbol or ISIN. Mirrors the futures
/// `HomeView` structure.
///
/// Bonds are pinned to the exchange whose adapter provides them (MOEX today);
/// an exchange selector appears here once a second `BondProviding` adapter exists.
public struct BondsView: View {
    @Environment(AppEnvironment.self) private var env
    @State private var model: BondsViewModel?
    @State private var query = ""
    @State private var path = NavigationPath()

    /// The single bond-capable exchange for now.
    private let exchange: ExchangeID = .moex

    public init() {}

    public var body: some View {
        NavigationStack(path: $path) {
            Group {
                if let model {
                    BondsContent(
                        model: model,
                        exchange: exchange,
                        query: query,
                        path: $path
                    )
                    // Refresh on return from the card — its star button may
                    // have changed the tracked list.
                    .onAppear { model.reload() }
                } else {
                    ProgressView()
                }
            }
            .navigationTitle(Text("tab_bonds"))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.large)
            #endif
            .navigationDestination(for: BondDetail.self) { detail in
                BondDetailView(detail: detail)
            }
            .navigationDestination(for: BondsToolRoute.self) { route in
                switch route {
                case .portfolio: BondPortfolioView()
                case .ladder: BondLadderView()
                }
            }
            .searchable(
                text: $query,
                placement: .toolbar,
                prompt: Text("bonds_search_prompt")
            )
            .onChange(of: query) { _, newValue in
                Task { await model?.search(newValue, exchange: exchange) }
            }
        }
        .trackScreen(.bonds)
        .task {
            if model == nil {
                model = BondsViewModel(
                    store: env.bonds,
                    portfolioStore: env.portfolios,
                    registry: env.registry
                )
            }
        }
    }

}

/// Section tools of the bonds tab, pushed from the tool row under the search bar.
enum BondsToolRoute: Hashable {
    case portfolio
    case ladder
}

private extension View {
    /// Tightens the gap under a section. iOS-only API — a no-op on macOS,
    /// where `listSectionMargins` is unavailable.
    @ViewBuilder
    func compactBondsSectionBottom() -> some View {
        #if os(iOS)
        listSectionMargins(.bottom, 0)
        #else
        self
        #endif
    }
}

// MARK: - Content

/// Switches between the tracked list and search results based on the live
/// search state (same pattern as the futures `HomeContent`).
private struct BondsContent: View {
    @Environment(\.isSearching) private var isSearchActive
    @Environment(AppEnvironment.self) private var env
    let model: BondsViewModel
    let exchange: ExchangeID
    let query: String
    @Binding var path: NavigationPath

    var body: some View {
        if isSearchActive {
            if query.trimmingCharacters(in: .whitespaces).isEmpty {
                ContentUnavailableView(
                    String(localized: "bonds_search_empty_prompt"),
                    systemImage: "magnifyingglass"
                )
            } else {
                BondSearchResultsList(
                    model: model,
                    exchange: exchange,
                    onOpen: { path.append(BondDetail(summary: $0, exchange: exchange)) }
                )
            }
        } else {
            trackedList
        }
    }

    /// "Портфель" and "Лестница облигаций" — the first section of the list
    /// (a safe-area inset overlaps the collapsing search bar and glitches).
    private var toolsSection: some View {
        Section {
            HStack(spacing: 12) {
                toolButton(
                    "portfolios_title",
                    icon: "briefcase",
                    identifier: "bonds.portfolio"
                ) { path.append(BondsToolRoute.portfolio) }
                toolButton(
                    "portfolio_ladder_button",
                    icon: "square.stack.3d.up",
                    identifier: "bonds.ladder"
                ) { path.append(BondsToolRoute.ladder) }
            }
            .listRowInsets(EdgeInsets(top: 8, leading: 0, bottom: 8, trailing: 0))
            .listRowBackground(Color.clear)
        }
        .compactBondsSectionBottom()
    }

    private func toolButton(
        _ titleKey: LocalizedStringKey,
        icon: String,
        identifier: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Label(titleKey, systemImage: icon)
                .font(.subheadline)
                .foregroundStyle(.white)
                .lineLimit(1)
                .minimumScaleFactor(0.5)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 6)
        }
        .buttonStyle(.borderedProminent)
        .accessibilityIdentifier(identifier)
    }

    @ViewBuilder
    private var trackedList: some View {
        let items = model.bonds(for: exchange)
        List {
            toolsSection
            if let error = model.errorMessage {
                Section { Text(error).foregroundStyle(.red).font(.footnote) }
            }
            if items.isEmpty {
                Section {
                    ContentUnavailableView {
                        Label(String(localized: "bonds_empty_title"), systemImage: AppTab.bonds.systemImage)
                    } description: {
                        Text("bonds_empty_description")
                    }
                    .listRowBackground(Color.clear)
                }
            } else {
                ForEach(items) { bond in
                    Button {
                        if let detail = BondDetail(entity: bond) {
                            path.append(detail)
                        }
                    } label: {
                        BondRow(bond: bond)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("bondRow.\(bond.symbol)")
                }
                .onMove { source, destination in
                    model.move(items, from: source, to: destination)
                }
                .onDelete { offsets in
                    for index in offsets where items.indices.contains(index) {
                        let removed = items[index]
                        env.analytics.log(.instrumentRemoved, [
                            .exchange: exchange.rawValue, .symbol: removed.symbol,
                        ])
                        model.remove(removed)
                    }
                }
            }
        }
    }
}

// MARK: - Tracked row

/// A tracked-bond cell: generated issuer icon, name + ISIN on the left,
/// coupon rate and maturity on the right. Tapping opens the bond card.
private struct BondRow: View {
    let bond: BondEntity

    var body: some View {
        HStack(spacing: 12) {
            BondIcon(
                category: BondCategory(rawValue: bond.categoryRaw),
                displayName: bond.displayName,
                symbol: bond.symbol
            )
            VStack(alignment: .leading, spacing: 2) {
                Text(bond.displayName).font(.headline)
                Text(bond.isin.isEmpty ? bond.symbol : bond.isin)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            VStack(alignment: .trailing, spacing: 2) {
                if let percent = bond.couponPercent {
                    Text("\(formatDecimal(percent)) %").font(.headline)
                }
                if let maturity = bond.maturityDate {
                    Text(String(
                        format: String(localized: "bond_maturity_until"),
                        formatDate(maturity)
                    ))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                }
            }
        }
        .contentShape(Rectangle())
    }
}

// MARK: - Search results

/// Search hits: tapping a row OPENS the bond card (so the user can study the
/// bond before committing); the trailing star toggles tracking — an empty
/// star adds (pro-gated by the per-exchange free-tier cap), a filled one
/// removes.
private struct BondSearchResultsList: View {
    @Environment(AppEnvironment.self) private var env
    // NOTE: no dismiss-on-add — adding keeps the search session alive.
    let model: BondsViewModel
    let exchange: ExchangeID
    /// Called when a row is tapped — pushes the bond card.
    let onOpen: (BondSummary) -> Void

    var body: some View {
        Group {
            if model.isSearching {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if model.searchResults.isEmpty {
                ContentUnavailableView.search
            } else {
                List(model.searchResults, id: \.symbol) { summary in
                    row(summary)
                }
                // The sort control lives WITH the results it orders — the nav
                // bar (and any toolbar item) is collapsed while search is
                // active, so a pinned bar above the list is the visible spot.
                .safeAreaInset(edge: .top, spacing: 0) { sortBar }
            }
        }
    }

    /// Pinned bar above the results: the current ordering + a menu to change it.
    /// Picking a new criterion applies its natural direction; picking the
    /// active one again flips ascending/descending.
    private var sortBar: some View {
        HStack {
            Spacer()
            Menu {
                sortOption(.name, titleKey: "bonds_sort_name")
                sortOption(.coupon, titleKey: "bonds_sort_coupon")
                sortOption(.maturity, titleKey: "bonds_sort_maturity")
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: model.sortOrder.ascending ? "arrow.up" : "arrow.down")
                    Text(sortTitle(model.sortOrder.field))
                }
                .font(.subheadline)
            }
            .accessibilityLabel(Text("bonds_sort_title"))
            .accessibilityIdentifier("bonds.sort")
        }
        .padding(.horizontal)
        .padding(.vertical, 8)
        .background(.bar)
    }

    /// One criterion inside the sort menu; the active one shows its direction.
    private func sortOption(
        _ field: BondSortOrder.Field,
        titleKey: String.LocalizationValue
    ) -> some View {
        let isActive = model.sortOrder.field == field
        return Button {
            if isActive {
                model.sortOrder.ascending.toggle()
            } else {
                model.sortOrder = BondSortOrder(
                    field: field,
                    ascending: BondSortOrder.initialDirection(for: field)
                )
            }
        } label: {
            if isActive {
                Label(
                    String(localized: titleKey),
                    systemImage: model.sortOrder.ascending ? "chevron.up" : "chevron.down"
                )
            } else {
                Text(String(localized: titleKey))
            }
        }
    }

    private func sortTitle(_ field: BondSortOrder.Field) -> String {
        switch field {
        case .name:     return String(localized: "bonds_sort_name")
        case .coupon:   return String(localized: "bonds_sort_coupon")
        case .maturity: return String(localized: "bonds_sort_maturity")
        }
    }

    private func row(_ summary: BondSummary) -> some View {
        HStack(spacing: 12) {
            Button { onOpen(summary) } label: {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(summary.displayName).font(.body)
                        HStack(spacing: 8) {
                            if let isin = summary.isin {
                                Text(isin)
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                            }
                            if let stars = BondReliability.stars(forListingLevel: summary.listingLevel) {
                                ReliabilityStars(stars: stars, size: 9)
                            }
                        }
                    }
                    Spacer()
                    VStack(alignment: .trailing, spacing: 2) {
                        if let percent = summary.couponPercent {
                            Text("\(formatDecimal(percent)) %").font(.subheadline)
                        }
                        if let maturity = summary.maturityDate {
                            Text(String(
                                format: String(localized: "bond_maturity_until"),
                                formatDate(maturity)
                            ))
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("bondSearchResult.\(summary.symbol)")

            if model.isTracked(symbol: summary.symbol, exchange: exchange) {
                Button { remove(summary) } label: {
                    Image(systemName: "star.fill")
                        .resizable()
                        .frame(width: 24, height: 24)
                        .foregroundStyle(Color.accentColor)
                }
                .buttonStyle(.borderless)
                .accessibilityIdentifier("bondSearchRemove.\(summary.symbol)")
            } else {
                Button { add(summary) } label: {
                    Image(systemName: "star")
                        .resizable()
                        .frame(width: 24, height: 24)
                        .foregroundStyle(Color.accentColor)
                }
                .buttonStyle(.borderless)
                .proGated(isLimitReached, feature: .bonds)
                .accessibilityIdentifier("bondSearchAdd.\(summary.symbol)")
            }
        }
    }

    private var isLimitReached: Bool {
        !env.subscriptions.isSubscribed && model.count(for: exchange) >= SubscriptionLimit.watchlist
    }

    /// Adds in place — the search stays open so more bonds can be added; the
    /// row's star fills in.
    private func add(_ summary: BondSummary) {
        if model.add(summary, exchange: exchange) {
            env.analytics.log(.instrumentAdded, [
                .exchange: exchange.rawValue,
                .symbol: summary.symbol,
                .source: AnalyticsSource.bondSearch.rawValue,
            ])
        }
    }

    /// Tapping the filled star untracks the bond right from the results.
    private func remove(_ summary: BondSummary) {
        if model.removeTracked(symbol: summary.symbol, exchange: exchange) {
            env.analytics.log(.instrumentRemoved, [
                .exchange: exchange.rawValue,
                .symbol: summary.symbol,
            ])
        }
    }
}

#Preview {
    BondsView()
        .environment(AppEnvironment.inMemory())
}
