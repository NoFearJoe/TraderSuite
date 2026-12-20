import SwiftUI
import Core
import ExchangeKit
import Persistence

/// Persisted key of the tab's market — read directly (next to `@AppStorage`)
/// to tell "never visited" (no value) from "chose MOEX".
private let bondsExchangeKey = "bonds.exchange"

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
    /// Step 1 of creation: "вручную или по стратегии".
    @State private var showCreateChoice = false
    @State private var showCreatePortfolio = false
    @State private var newPortfolioName = ""
    /// The "по стратегии" sheet; the portfolio it makes is pushed AFTER the
    /// sheet closes (a push during dismissal gets dropped).
    @State private var showStrategyCreate = false
    @State private var pendingCreatedPortfolio: BondPortfolioEntity?
    /// The portfolio being duplicated (its copy is named BEFORE creation).
    @State private var duplicateSource: BondPortfolioEntity?
    @State private var duplicateName = ""
    @State private var showPaywall = false
    /// Persisted: the app positions itself as a portfolio builder, so
    /// portfolios open first.
    @AppStorage("bonds.segment") private var segmentRaw = BondsSegment.portfolios.rawValue

    /// Persisted: which bond market the tab shows (MOEX / US Treasuries…).
    @AppStorage(bondsExchangeKey) private var exchangeRaw = ExchangeID.moex.rawValue
    /// Exchanges whose adapters expose the bond capability, resolved on appear.
    @State private var bondExchanges: [ExchangeID] = []
    /// One-time notice for regions with no home bond market.
    @State private var showRegionNotice = false

    private var exchange: ExchangeID {
        ExchangeID(rawValue: exchangeRaw) ?? .moex
    }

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
                            showCreateChoice = true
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
                // The market switcher appears once a second bond-capable
                // exchange registers (US Treasuries on the CME context).
                if bondExchanges.count > 1 {
                    ToolbarItem(placement: leadingPlacement) {
                        ExchangeMenu(
                            selected: Binding(
                                get: { exchange },
                                set: { exchangeRaw = $0.rawValue }
                            ),
                            options: bondExchanges
                        )
                    }
                }
                // The screener (and compare behind it) is paid: gated INSIDE the action.
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        guard passesBondAnalyticsGate() else { return }
                        path.append(BondsToolDestination.screener)
                    } label: {
                        Image(systemName: "line.3.horizontal.decrease.circle")
                            .proTinted(!env.subscriptions.isSubscribed)
                    }
                    .accessibilityLabel(Text(L("web_screener_title")))
                    .accessibilityIdentifier("bonds.screener")
                }
                if segment == .portfolios {
                    ToolbarItem(placement: .primaryAction) {
                        Button {
                            guard passesPortfolioLimit() else { return }
                            showCreateChoice = true
                        } label: {
                            Image(systemName: "plus")
                                .proTinted(isPortfolioLimitLocked)
                        }
                        .accessibilityLabel(Text("portfolios_create_title"))
                        .accessibilityIdentifier("portfolios.add")
                        // Anchored HERE so the popover points at the create
                        // button (an unanchored dialog springs from the list).
                        .confirmationDialog(
                            Text("portfolios_create_title"),
                            isPresented: $showCreateChoice,
                            titleVisibility: .visible
                        ) {
                            Button(String(localized: "portfolios_create_manual")) {
                                newPortfolioName = ""
                                showCreatePortfolio = true
                            }
                            // Strategies are subscription-only — the gate runs
                            // INSIDE the action (the Phase 6 rule).
                            Button(String(localized: "portfolios_create_by_strategy")) {
                                guard passesStrategiesGate() else { return }
                                showStrategyCreate = true
                            }
                            Button(String(localized: "portfolio_alert_cancel"), role: .cancel) {}
                        }
                    }
                }
            }
            .sheet(isPresented: $showStrategyCreate, onDismiss: {
                if let created = pendingCreatedPortfolio {
                    pendingCreatedPortfolio = nil
                    path.append(created)
                }
            }) {
                if let portfolioModel {
                    StrategyPortfolioCreateView(listModel: portfolioModel) { created in
                        pendingCreatedPortfolio = created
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
            .navigationDestination(for: BondsToolDestination.self) { destination in
                switch destination {
                case .screener:
                    BondScreenerView(
                        model: BondScreenerViewModel(registry: env.registry, exchange: exchange),
                        onOpen: { path.append(BondDetail(summary: $0, exchange: exchange)) },
                        onCompare: { path.append(BondsToolDestination.compare($0)) }
                    )
                case .compare(let symbols):
                    BondCompareView(
                        model: BondCompareViewModel(registry: env.registry, exchange: exchange, symbols: symbols),
                        onOpen: { path.append(BondDetail(summary: $0, exchange: exchange)) }
                    )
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
            .onChange(of: exchangeRaw) { _, _ in
                // A new market: portfolios rescope (the list VM is bound to
                // one exchange), the favorites/search re-query.
                portfolioModel = PortfolioListViewModel(
                    store: env.portfolios, exchange: exchange,
                    ladderStore: env.ladders, strategyStore: env.bondStrategies
                )
                model?.reload()
                Task {
                    await model?.search(query, exchange: exchange)
                    await model?.loadPrices(for: exchange)
                }
            }
        }
        .sheet(isPresented: $showPaywall) {
            SubscriptionView()
                .onAppear {
                    env.analytics.log(.paywallShown, [.source: AnalyticsSource.proGate.rawValue])
                }
        }
        .trackScreen(.bonds)
        .alert(Text("bonds_region_notice_title"), isPresented: $showRegionNotice) {
            Button(String(localized: "options_region_notice_ok"), role: .cancel) {}
        } message: {
            Text("bonds_region_notice_message")
        }
        .task {
            resolveFirstVisitMarket()
            if model == nil {
                model = BondsViewModel(
                    store: env.bonds,
                    portfolioStore: env.portfolios,
                    registry: env.registry
                )
            }
            if portfolioModel == nil {
                portfolioModel = PortfolioListViewModel(
                    store: env.portfolios, exchange: exchange,
                    ladderStore: env.ladders, strategyStore: env.bondStrategies
                )
            }
            if bondExchanges.isEmpty {
                var capable: [ExchangeID] = []
                for id in ExchangeID.allCases {
                    if await env.registry.bondProvider(for: id) != nil {
                        capable.append(id)
                    }
                }
                bondExchanges = capable
                // A persisted market this device no longer has (MOEX after a
                // region/language change — `ExchangeAvailabilityPolicy`)
                // moves to the region default, else the first capable one.
                if !capable.contains(exchange) {
                    let region = Locale.current.region?.identifier ?? ""
                    let preferred = BondsRegionPolicy.defaultExchange(region: region)
                    if let fallback = capable.contains(preferred) ? preferred : capable.first {
                        exchangeRaw = fallback.rawValue
                    }
                }
            }
            await model?.loadPrices(for: exchange)
        }
    }

    /// First visit to the tab (no market saved yet): pick the region's home
    /// bond market (`BondsRegionPolicy`); regions with none get a one-time
    /// notice that support for theirs may come later. Assigning `exchangeRaw`
    /// persists the key, so this never runs twice.
    private func resolveFirstVisitMarket() {
        guard UserDefaults.standard.string(forKey: bondsExchangeKey) == nil else { return }
        let region = Locale.current.region?.identifier ?? ""
        exchangeRaw = BondsRegionPolicy.defaultExchange(region: region).rawValue
        if BondsRegionPolicy.showsUnsupportedRegionNotice(region: region) {
            showRegionNotice = true
        }
    }

    private var leadingPlacement: ToolbarItemPlacement {
        #if os(iOS)
        .topBarLeading
        #else
        .navigation
        #endif
    }

    /// The next portfolio would exceed the free tier — mark the entry points.
    private var isPortfolioLimitLocked: Bool {
        !env.subscriptions.isSubscribed
            && (portfolioModel?.portfolios.count ?? 0) >= SubscriptionLimit.bondPortfolios
    }

    /// Creating a portfolio "по стратегии" is subscription-only (bond
    /// strategies are a paid feature) — same in-action gate as the limit.
    private func passesStrategiesGate() -> Bool {
        guard !env.subscriptions.isSubscribed else { return true }
        env.analytics.log(.paywallBlocked, [
            .feature: AnalyticsFeature.strategies.rawValue,
        ])
        showPaywall = true
        return false
    }

    /// The screener, compare and portfolio analytics are paid (iOS 2026-12-20). iOS adds no analytics
    /// events while Android isn't touched, so `paywall_blocked` reuses the bond portfolios feature.
    private func passesBondAnalyticsGate() -> Bool {
        guard !env.subscriptions.isSubscribed else { return true }
        env.analytics.log(.paywallBlocked, [
            .feature: AnalyticsFeature.bondPortfolios.rawValue,
        ])
        showPaywall = true
        return false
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

    /// A copy counts against the one-portfolio free tier — the duplicate
    /// actions swap their icon to a crown while locked.
    private var isPortfolioLimitLocked: Bool {
        !env.subscriptions.isSubscribed
            && portfolioModel.portfolios.count >= SubscriptionLimit.bondPortfolios
    }

    private var trimmedQuery: String {
        query.trimmingCharacters(in: .whitespaces)
    }

    /// The sort control shows only when there are results to order.
    private var showsSearchResults: Bool {
        isSearchActive && !trimmedQuery.isEmpty
            && !model.isSearching && !model.searchResults.isEmpty
    }

    var body: some View {
        // ONE stable List hosts every state (search prompt/results, segments,
        // empty screens). Swapping the root container while search collapses
        // the large title breaks UIKit's title state machine — the nav bar
        // came back hidden or stuck inline after dismissing search mid-scroll.
        // Sections may change; the scroll view must not.
        List {
            if isSearchActive {
                searchSections
            } else {
                segmentSection
                switch segment {
                case .portfolios: portfolioSections
                case .favorites: favoriteSections
                }
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            // The sort control lives WITH the results it orders — the nav bar
            // is collapsed while search is active, so a pinned bar above the
            // list is the visible spot. The inset stays attached in every
            // state (only its content is conditional) so the List itself is
            // never re-identified.
            if showsSearchResults { sortBar }
        }
        .refreshable {
            model.reload()
            portfolioModel.reload()
            await model.loadPrices(for: exchange)
        }
    }

    /// A full-width chrome-less row hosting an empty-state placeholder, so
    /// empty screens render inside the same List as everything else.
    private func emptyStateSection(@ViewBuilder _ content: () -> some View) -> some View {
        Section {
            content()
                .frame(maxWidth: .infinity, alignment: .center)
                .padding(.vertical, 48)
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
        }
    }

    // MARK: Segment picker

    private var segmentSection: some View {
        Section {
            Picker(String(localized: "tab_bonds"), selection: $segmentRaw) {
                Text("bonds_segment_portfolios").tag(BondsSegment.portfolios.rawValue)
                Text("bonds_segment_favorites").tag(BondsSegment.favorites.rawValue)
            }
            .pickerStyle(.segmented)
            .listRowInsets(EdgeInsets())
            .listRowBackground(Color.clear)
            .accessibilityIdentifier("bonds.segment")
        }
        .compactBondsSectionBottom()
    }

    // MARK: Search

    /// Search hits: tapping a row OPENS the bond card (so the user can study
    /// the bond before committing); the trailing star toggles the favorite —
    /// an empty star adds, a filled one removes. No dismiss-on-add: the
    /// search session stays alive so more bonds can be added.
    @ViewBuilder
    private var searchSections: some View {
        if trimmedQuery.isEmpty {
            emptyStateSection {
                ContentUnavailableView(
                    String(localized: "bonds_search_empty_prompt"),
                    systemImage: "magnifyingglass"
                )
            }
        } else if model.isSearching {
            emptyStateSection { ProgressView() }
        } else if model.searchResults.isEmpty {
            emptyStateSection { ContentUnavailableView.search }
        } else {
            Section {
                ForEach(model.searchResults, id: \.symbol) { summary in
                    searchRow(summary)
                }
            }
        }
    }

    /// Pinned bar above the results: the current ordering + a menu to change
    /// it. Picking a new criterion applies its natural direction; picking the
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

    private func searchRow(_ summary: BondSummary) -> some View {
        HStack(spacing: 12) {
            Button {
                path.append(BondDetail(summary: summary, exchange: exchange))
            } label: {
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
                    removeSearchHit(summary)
                } label: {
                    Image(systemName: "star.fill")
                        .resizable()
                        .frame(width: 24, height: 24)
                        .foregroundStyle(Color.accentColor)
                }
                .buttonStyle(.borderless)
                .accessibilityIdentifier("bondSearchRemove.\(summary.symbol)")
            } else {
                Button {
                    addSearchHit(summary)
                } label: {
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
    private func addSearchHit(_ summary: BondSummary) {
        if model.add(summary, exchange: exchange) {
            env.analytics.log(.instrumentAdded, [
                .exchange: exchange.rawValue,
                .symbol: summary.symbol,
                .source: AnalyticsSource.bondSearch.rawValue,
            ])
        }
    }

    /// Tapping the filled star untracks the bond right from the results.
    private func removeSearchHit(_ summary: BondSummary) {
        if model.removeTracked(symbol: summary.symbol, exchange: exchange) {
            env.analytics.log(.instrumentRemoved, [
                .exchange: exchange.rawValue,
                .symbol: summary.symbol,
            ])
        }
    }

    // MARK: Portfolios segment

    @ViewBuilder
    private var portfolioSections: some View {
        if let error = portfolioModel.errorMessage {
            Section { Text(error).foregroundStyle(.red).font(.footnote) }
        }
        if portfolioModel.portfolios.isEmpty {
            emptyStateSection {
                ContentUnavailableView {
                    Label(String(localized: "portfolios_empty_title"), systemImage: "briefcase")
                } description: {
                    Text("portfolios_empty_description")
                } actions: {
                    Button(String(localized: "portfolios_create_title"), action: onCreatePortfolio)
                        .fontWeight(.semibold)
                        .buttonStyle(.borderedProminent)
                        .accessibilityIdentifier("portfolios.emptyCreate")
                }
            }
        } else {
            Section {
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
                            Label(
                                "portfolios_duplicate",
                                systemImage: isPortfolioLimitLocked ? "crown.fill" : "doc.on.doc"
                            )
                        }
                        .tint(isPortfolioLimitLocked ? .orange : .blue)
                    }
                    .contextMenu {
                        Button {
                            onDuplicatePortfolio(portfolio)
                        } label: {
                            Label(
                                "portfolios_duplicate",
                                systemImage: isPortfolioLimitLocked ? "crown.fill" : "doc.on.doc"
                            )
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
                HStack(spacing: 6) {
                    // Strategy-created portfolios are marked — they behave
                    // differently (managed only through the strategy).
                    if portfolio.isStrategyManaged {
                        Image(systemName: "square.stack.3d.up")
                            .font(.subheadline)
                            .foregroundStyle(Color.accentColor)
                    }
                    Text(portfolio.name).font(.headline)
                }
                if let strategyName = portfolioModel.strategyName(portfolio) {
                    Text(strategyName)
                        .font(.footnote)
                        .foregroundStyle(Color.accentColor)
                }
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
    private var favoriteSections: some View {
        let items = model.bonds(for: exchange)
        if let error = model.errorMessage {
            Section { Text(error).foregroundStyle(.red).font(.footnote) }
        }
        if items.isEmpty {
            emptyStateSection {
                ContentUnavailableView {
                    Label(String(localized: "bonds_empty_title"), systemImage: AppTab.bonds.systemImage)
                } description: {
                    Text("bonds_empty_description")
                }
            }
        } else {
            Section {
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
        }
    }
}

/// `listSectionSpacing` is iOS-only; macOS keeps default spacing.
private extension View {
    @ViewBuilder
    func compactBondsSectionBottom() -> some View {
        #if os(iOS)
        self.listSectionSpacing(.compact)
        #else
        self
        #endif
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

#Preview {
    BondsView()
        .environment(AppEnvironment.inMemory())
}
