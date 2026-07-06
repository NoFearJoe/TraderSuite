import SwiftUI
import Core
import ExchangeKit
import Persistence

/// Root screen of the bonds tab, split into two segments:
/// - "Портфели" — the primary tool: build/analyze bond portfolios;
/// - "Избранное" — the watch list with live prices and search-to-add.
///
/// Bonds are pinned to the exchange whose adapter provides them (MOEX today).
public struct BondsView: View {
    @Environment(AppEnvironment.self) private var env
    @State private var model: BondsViewModel?
    @State private var portfolioModel: PortfolioListViewModel?
    @State private var query = ""
    @State private var path = NavigationPath()
    @State private var showCreatePortfolio = false
    @State private var newPortfolioName = ""
    /// The portfolio being duplicated (its copy is named BEFORE creation).
    @State private var duplicateSource: BondPortfolioEntity?
    @State private var duplicateName = ""
    @State private var showPaywall = false
    /// Persisted: the app positions itself as a portfolio builder, so
    /// portfolios open first.
    @AppStorage("bonds.segment") private var segmentRaw = BondsSegment.portfolios.rawValue

    /// The single bond-capable exchange for now.
    private let exchange: ExchangeID = .moex

    private var segment: BondsSegment {
        BondsSegment(rawValue: segmentRaw) ?? .portfolios
    }

    public init() {}

    public var body: some View {
        NavigationStack(path: $path) {
            Group {
                if let model, let portfolioModel {
                    BondsContent(
                        model: model,
                        portfolioModel: portfolioModel,
                        exchange: exchange,
                        query: query,
                        segmentRaw: $segmentRaw,
                        path: $path,
                        onCreatePortfolio: {
                            guard passesPortfolioLimit() else { return }
                            newPortfolioName = ""
                            showCreatePortfolio = true
                        },
                        onDuplicatePortfolio: { portfolio in
                            guard passesPortfolioLimit() else { return }
                            duplicateName = portfolioModel.suggestedCopyName(portfolio)
                            duplicateSource = portfolio
                        }
                    )
                    // Refresh on return from pushed screens.
                    .onAppear {
                        model.reload()
                        portfolioModel.reload()
                        Task { await model.loadPrices(for: exchange) }
                    }
                } else {
                    ProgressView()
                }
            }
            .navigationTitle(Text("tab_bonds"))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.large)
            #endif
            .toolbar {
                if segment == .portfolios {
                    ToolbarItem(placement: .primaryAction) {
                        Button {
                            guard passesPortfolioLimit() else { return }
                            newPortfolioName = ""
                            showCreatePortfolio = true
                        } label: {
                            Image(systemName: "plus")
                        }
                        .accessibilityLabel(Text("portfolios_create_title"))
                        .accessibilityIdentifier("portfolios.add")
                    }
                }
            }
            .alert(Text("portfolios_create_title"), isPresented: $showCreatePortfolio) {
                TextField(String(localized: "portfolios_name_placeholder"), text: $newPortfolioName)
                Button(String(localized: "ladder_setup_create")) {
                    if let created = portfolioModel?.create(name: newPortfolioName) {
                        path.append(created)
                    }
                }
                Button(String(localized: "portfolio_alert_cancel"), role: .cancel) {}
            }
            .alert(
                Text("portfolios_duplicate"),
                isPresented: Binding(
                    get: { duplicateSource != nil },
                    set: { if !$0 { duplicateSource = nil } }
                ),
                presenting: duplicateSource
            ) { source in
                TextField(String(localized: "portfolios_name_placeholder"), text: $duplicateName)
                Button(String(localized: "ladder_setup_create")) {
                    _ = portfolioModel?.duplicate(source, name: duplicateName)
                }
                Button(String(localized: "portfolio_alert_cancel"), role: .cancel) {}
            } message: { source in
                Text(String(
                    format: String(localized: "portfolios_duplicate_message"), source.name
                ))
            }
            .navigationDestination(for: BondDetail.self) { detail in
                BondDetailView(detail: detail)
            }
            .navigationDestination(for: BondPortfolioEntity.self) { portfolio in
                BondPortfolioDetailView(portfolio: portfolio)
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
        .sheet(isPresented: $showPaywall) {
            SubscriptionView()
                .onAppear {
                    env.analytics.log(.paywallShown, [.source: AnalyticsSource.proGate.rawValue])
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
            if portfolioModel == nil {
                portfolioModel = PortfolioListViewModel(store: env.portfolios)
            }
            await model?.loadPrices(for: exchange)
        }
    }

    /// The free tier holds ONE portfolio — creation and duplication both
    /// count. Toolbar buttons and swipe actions can't host the `proGated`
    /// overlay, so the check runs in the actions themselves.
    private func passesPortfolioLimit() -> Bool {
        let count = portfolioModel?.portfolios.count ?? 0
        guard !env.subscriptions.isSubscribed,
              count >= SubscriptionLimit.bondPortfolios else { return true }
        env.analytics.log(.paywallBlocked, [
            .feature: AnalyticsFeature.bondPortfolios.rawValue,
        ])
        showPaywall = true
        return false
    }
}

/// The two faces of the bonds tab.
enum BondsSegment: String {
    case portfolios
    case favorites
}

// MARK: - Content

/// Switches between search results and the selected segment.
private struct BondsContent: View {
    @Environment(\.isSearching) private var isSearchActive
    @Environment(AppEnvironment.self) private var env
    let model: BondsViewModel
    let portfolioModel: PortfolioListViewModel
    let exchange: ExchangeID
    let query: String
    @Binding var segmentRaw: String
    @Binding var path: NavigationPath
    let onCreatePortfolio: () -> Void
    let onDuplicatePortfolio: (BondPortfolioEntity) -> Void

    private var segment: BondsSegment {
        BondsSegment(rawValue: segmentRaw) ?? .portfolios
    }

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
            VStack(spacing: 0) {
                Picker(String(localized: "tab_bonds"), selection: $segmentRaw) {
                    Text("bonds_segment_portfolios").tag(BondsSegment.portfolios.rawValue)
                    Text("bonds_segment_favorites").tag(BondsSegment.favorites.rawValue)
                }
                .pickerStyle(.segmented)
                .padding(.horizontal)
                .padding(.vertical, 8)
                .accessibilityIdentifier("bonds.segment")

                switch segment {
                case .portfolios: portfoliosList
                case .favorites: favoritesList
                }
            }
        }
    }

    // MARK: Portfolios segment

    @ViewBuilder
    private var portfoliosList: some View {
        if portfolioModel.portfolios.isEmpty {
            ContentUnavailableView {
                Label(String(localized: "portfolios_empty_title"), systemImage: "briefcase")
            } description: {
                Text("portfolios_empty_description")
            } actions: {
                Button(String(localized: "portfolios_create_title"), action: onCreatePortfolio)
                    .buttonStyle(.borderedProminent)
                    .accessibilityIdentifier("portfolios.emptyCreate")
            }
        } else {
            List {
                if let error = portfolioModel.errorMessage {
                    Section { Text(error).foregroundStyle(.red).font(.footnote) }
                }
                ForEach(portfolioModel.portfolios, id: \.id) { portfolio in
                    Button {
                        path.append(portfolio)
                    } label: {
                        portfolioRow(portfolio)
                    }
                    .buttonStyle(.plain)
                    .swipeActions(edge: .leading) {
                        Button {
                            onDuplicatePortfolio(portfolio)
                        } label: {
                            Label("portfolios_duplicate", systemImage: "doc.on.doc")
                        }
                        .tint(.blue)
                    }
                    .contextMenu {
                        Button {
                            onDuplicatePortfolio(portfolio)
                        } label: {
                            Label("portfolios_duplicate", systemImage: "doc.on.doc")
                        }
                    }
                    .accessibilityIdentifier("portfolios.row.\(portfolio.id.uuidString)")
                }
                .onDelete { offsets in
                    let items = portfolioModel.portfolios
                    for index in offsets where items.indices.contains(index) {
                        portfolioModel.delete(items[index])
                    }
                }
            }
        }
    }

    private func portfolioRow(_ portfolio: BondPortfolioEntity) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(portfolio.name).font(.headline)
                Text(String(
                    format: String(localized: "portfolios_positions_format"),
                    portfolioModel.positionCount(portfolio)
                ))
                .font(.footnote)
                .foregroundStyle(.secondary)
            }
            Spacer()
            let cost = portfolioModel.totalCost(portfolio)
            if cost > 0 {
                Text(formatMoney(cost, currencyCode: exchange.currencyCode))
                    .foregroundStyle(.secondary)
            }
        }
        .contentShape(Rectangle())
    }

    // MARK: Favorites segment

    @ViewBuilder
    private var favoritesList: some View {
        let items = model.bonds(for: exchange)
        if items.isEmpty {
            ContentUnavailableView {
                Label(String(localized: "bonds_empty_title"), systemImage: AppTab.bonds.systemImage)
            } description: {
                Text("bonds_empty_description")
            }
        } else {
            List {
                if let error = model.errorMessage {
                    Section { Text(error).foregroundStyle(.red).font(.footnote) }
                }
                ForEach(items) { bond in
                    Button {
                        if let detail = BondDetail(entity: bond) {
                            path.append(detail)
                        }
                    } label: {
                        BondRow(bond: bond, price: model.prices[bond.symbol])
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
            .refreshable {
                model.reload()
                await model.loadPrices(for: exchange)
            }
        }
    }
}

// MARK: - Favorite row

/// A favorite cell: generated issuer icon, name + ISIN on the left; the
/// current market price with its day change (fallback: coupon rate) and the
/// maturity on the right.
private struct BondRow: View {
    let bond: BondEntity
    let price: BondPrice?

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
                if let price {
                    HStack(alignment: .firstTextBaseline, spacing: 4) {
                        Text("\(formatDecimal(price.percent)) %").font(.headline)
                        if let change = price.changePercent, change != 0 {
                            Text("(\(changeText(change)))")
                                .font(.footnote)
                                .foregroundStyle(change > 0 ? Color.green : Color.red)
                        }
                    }
                } else if let percent = bond.couponPercent {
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

    private func changeText(_ change: Decimal) -> String {
        let formatted = "\(formatDecimal(abs(change))) %"
        return change > 0 ? "+\(formatted)" : "−\(formatted)"
    }
}

// MARK: - Search results

/// Search hits: tapping a row OPENS the bond card (so the user can study the
/// bond before committing); the trailing star toggles the favorite — an empty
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
                Button {
                    remove(summary)
                } label: {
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
                .accessibilityIdentifier("bondSearchAdd.\(summary.symbol)")
            }
        }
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
