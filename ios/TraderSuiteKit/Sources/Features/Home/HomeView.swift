import SwiftUI
import ExchangeKit
import Persistence

/// The faces of the futures tab: the watchlist, its trade journal and the trade planning
/// (iOS 2026-12-20, the web's "Планирование").
enum FuturesSegment: String {
    case watchlist
    case journal
    case planning
}

/// The futures tab, split into two segments (watchlist | trade journal):
/// - a deposits button (top-left) and an exchange selector (top-right);
/// - the watchlist for the selected exchange with a native search to add
///   instruments, or the journal (stats, open/closed trades);
/// - the P&L chart toolbar entry appears with the journal segment.
///
/// Destinations it pushes (deposits, instrument info, lot/averaging
/// calculators, P&L chart) are resolved in `destination(_:model:)` below.
struct HomeView: View {
    @Environment(AppEnvironment.self) private var env
    @State private var model: WatchlistViewModel?
    @State private var journalModel: TradeJournalViewModel?
    @State private var query = ""
    @State private var path = NavigationPath()
    @State private var journalPeriod: JournalPeriod = .all
    @State private var tradeAction: TradeAction?
    /// The planning's "+" on a contract: the trade dialog for a new trade.
    @State private var addingTrade: InstrumentDetail?
    @State private var showPaywall = false
    /// Exchanges offered in the switcher and the deposits screen — the ones
    /// registered on this device (`ExchangeAvailabilityPolicy` keeps MOEX out
    /// of the registry outside Russia). Empty until `start()` reads the
    /// registry; the menu then shows just the selected exchange.
    @State private var futuresExchanges: [ExchangeID] = []
    @AppStorage("futures.segment") private var segmentRaw = FuturesSegment.watchlist.rawValue

    private var segment: FuturesSegment {
        FuturesSegment(rawValue: segmentRaw) ?? .watchlist
    }

    var body: some View {
        @Bindable var env = env
        NavigationStack(path: $path) {
            Group {
                if let model, let journalModel {
                    HomeContent(
                        model: model,
                        journalModel: journalModel,
                        query: query,
                        exchange: env.selectedExchange,
                        segmentRaw: $segmentRaw,
                        journalPeriod: $journalPeriod,
                        path: $path,
                        onClearSearch: { query = "" },
                        onTradeAction: { tradeAction = $0 },
                        onAddTrade: { addingTrade = $0 },
                        onOpenChart: openChart,
                        onOpenInCalculator: openInCalculator,
                        onPaywall: { feature in
                            env.analytics.log(.paywallBlocked, [.feature: feature.rawValue])
                            showPaywall = true
                        }
                    )
                    // Fresh trades on return from the calculators.
                    .onAppear { journalModel.reload() }
                } else {
                    ProgressView()
                }
            }
            .navigationTitle(Text("watchlist_title"))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.large)
            #endif
            .toolbar {
                ToolbarItem(placement: leadingPlacement) {
                    ExchangeMenu(
                        selected: $env.selectedExchange,
                        options: futuresExchanges.isEmpty ? [env.selectedExchange] : futuresExchanges
                    )
                }
                ToolbarItem(placement: .primaryAction) {
                    NavigationLink(value: HomeRoute.deposits) {
                        HStack(spacing: 5) {
                            Image(systemName: "wallet.bifold.fill")
                            Text("deposits_title")
                        }
                    }
                    .accessibilityLabel(Text("deposits_title"))
                    .accessibilityIdentifier("home.deposits")
                }
            }
            .navigationDestination(for: HomeRoute.self) { route in
                destination(route, model: model)
            }
            .searchable(
                text: $query,
                placement: .toolbar,
                prompt: Text("search_futures_prompt")
            )
            .onChange(of: query) { _, newValue in
                Task { await model?.search(newValue, exchange: env.selectedExchange) }
            }
            .onChange(of: env.selectedExchange) { _, newValue in
                env.analytics.log(.exchangeSelected, [.exchange: newValue.rawValue])
                Task { await model?.search(query, exchange: env.selectedExchange) }
            }
            .onChange(of: segmentRaw) { _, raw in
                if raw == FuturesSegment.journal.rawValue {
                    env.analytics.screen(.journal)
                }
            }
        }
        .sheet(item: $tradeAction, onDismiss: { journalModel?.reload() }) { action in
            if let journalModel {
                switch action {
                case .complete(let trade):
                    TradeCompleteSheet(model: journalModel, trade: trade, partial: false)
                case .closePart(let trade):
                    TradeCompleteSheet(model: journalModel, trade: trade, partial: true)
                case .edit(let trade):
                    TradeEditorSheet(
                        detail: InstrumentDetail(exchange: ExchangeID(rawValue: trade.exchangeIDRaw) ?? env.selectedExchange,
                                                 family: trade.family, symbol: trade.symbol, expiration: nil, iconURLString: nil),
                        editing: trade, depositRisk: nil, onSaved: { journalModel.reload() })
                }
            }
        }
        .sheet(item: $addingTrade, onDismiss: { journalModel?.reload() }) { detail in
            TradeEditorSheet(detail: detail, editing: nil, depositRisk: env.selectedDeposit()?.defaultRiskPercent,
                             onSaved: { journalModel?.reload() })
        }
        .sheet(isPresented: $showPaywall) {
            SubscriptionView()
                .onAppear {
                    env.analytics.log(.paywallShown, [.source: AnalyticsSource.proGate.rawValue])
                }
        }
        .trackScreen(.home)
        .task { await start() }
        .onAppear { UITestMode.writeMarker("start") } // video: recording begins here
    }

    /// The P&L chart (trade analytics) is FREE since 2026-12-20 (product owner).
    private func openChart() {
        path.append(HomeRoute.pnlChart(journalPeriod))
    }

    /// Load a journal trade into the lot calculator's draft for its contract and open it there.
    private func openInCalculator(_ trade: TradeEntity) {
        let calc = LotCalcViewModel()
        calc.load(trade)
        guard let exchange = ExchangeID(rawValue: trade.exchangeIDRaw),
              let data = try? JSONEncoder().encode(calc.draft) else { return }
        try? env.calcDrafts.save(exchangeIDRaw: trade.exchangeIDRaw, symbol: trade.symbol,
                                 kindRaw: CalcKind.lot.rawValue, payload: data)
        env.selectedExchange = exchange
        path.append(HomeRoute.calc(InstrumentDetail(exchange: exchange, family: trade.family, symbol: trade.symbol,
                                                    expiration: nil, iconURLString: nil)))
    }

    // MARK: Lifecycle

    private func start() async {
        if futuresExchanges.isEmpty {
            let registered = await env.registry.registeredExchanges
            let available = ExchangeID.allCases.filter(registered.contains)
            futuresExchanges = available
            // A persisted selection the registry no longer has (MOEX after a
            // region/language change) silently moves to the first available.
            if !available.contains(env.selectedExchange), let first = available.first {
                env.selectedExchange = first
            }
        }
        if model == nil {
            model = WatchlistViewModel(
                store: env.watchlist,
                registry: env.registry,
                scheduler: env.notificationScheduler
            )
        }
        if journalModel == nil {
            journalModel = TradeJournalViewModel(store: env.trades)
        }
        guard let model else { return }
        // Notification permission is requested lazily when the user opens the
        // expiration-reminder setup screen, not at launch.
        let rolled = await model.rolloverExpired()
        if rolled > 0 {
            env.analytics.log(.contractRolledOver, [.count: String(rolled)])
        }
        await model.syncReminders()
    }

    // MARK: Destinations

    @ViewBuilder
    private func destination(_ route: HomeRoute, model: WatchlistViewModel?) -> some View {
        switch route {
        case .deposits:
            DepositsListView(
                assetClass: .futures,
                exchanges: futuresExchanges.isEmpty ? [env.selectedExchange] : futuresExchanges,
                initialExchange: env.selectedExchange
            )
        case .pnlChart(let period):
            PnLChartView(initialPeriod: period)
        case .info(let detail):
            if let model {
                InstrumentInfoView(detail: detail, model: model)
            } else {
                ProgressView()
            }
        case .calc(let detail):
            // The 2026-07-27 redesign; the old `LotCalcView` stays in the
            // codebase but is no longer routed to.
            LotCalcV2View(detail: detail)
        case .averaging(let detail):
            // The 2026-07-29 redesign; the old `AveragingCalcView` stays in
            // the codebase but is no longer routed to.
            AveragingCalcV2View(detail: detail)
        case .planningSummary:
            if let model, let journalModel {
                PlanningSummaryView(model: journalModel, watchlist: model.watchlist)
            } else {
                ProgressView()
            }
        case .planningInsights:
            if let model, let journalModel {
                PlanningInsightsView(model: journalModel, watchlist: model.watchlist)
            } else {
                ProgressView()
            }
        }
    }

    private var leadingPlacement: ToolbarItemPlacement {
        #if os(iOS)
        .topBarLeading
        #else
        .navigation
        #endif
    }
}

/// Navigation targets reachable from the futures tab.
/// (Settings is pushed from the dashboard tab, not from here.)
enum HomeRoute: Hashable {
    case deposits
    case pnlChart(JournalPeriod)
    case info(InstrumentDetail)
    case calc(InstrumentDetail)
    case averaging(InstrumentDetail)
    /// The planning's totals and insights, opened from its bottom bar.
    case planningSummary
    case planningInsights
}

// MARK: - Content

/// ONE stable List hosts every state (segments, watchlist, journal, search) —
/// swapping the root container under `.searchable` breaks the large-title
/// state machine (see the identical fix in `BondsView`/`OptionsView`). While
/// search is active the results show regardless of the segment. Lives in its
/// own view so it can read `\.isSearching`, which is only published to
/// descendants of the `.searchable` container.
private struct HomeContent: View {
    @Environment(\.isSearching) private var isSearchActive
    @Environment(AppEnvironment.self) private var env
    let model: WatchlistViewModel
    let journalModel: TradeJournalViewModel
    let query: String
    let exchange: ExchangeID
    @Binding var segmentRaw: String
    @Binding var journalPeriod: JournalPeriod
    @Binding var path: NavigationPath
    let onClearSearch: () -> Void
    let onTradeAction: (TradeAction) -> Void
    let onAddTrade: (InstrumentDetail) -> Void
    let onOpenChart: () -> Void
    let onOpenInCalculator: (TradeEntity) -> Void
    let onPaywall: (AnalyticsFeature) -> Void

    private var segment: FuturesSegment {
        FuturesSegment(rawValue: segmentRaw) ?? .watchlist
    }

    var body: some View {
        List {
            if isSearchActive {
                searchSections
            } else {
                segmentSection
                switch segment {
                case .watchlist:
                    watchlistSections
                case .journal:
                    TradeJournalSections(
                        model: journalModel,
                        period: $journalPeriod,
                        onAction: onTradeAction,
                        onOpenChart: onOpenChart,
                        onOpenInCalculator: onOpenInCalculator
                    )
                case .planning:
                    PlanningSections(
                        model: journalModel,
                        watchlist: model.watchlist,
                        onAction: onTradeAction,
                        onAdd: onAddTrade,
                        onOpenInCalculator: onOpenInCalculator,
                        onPaywall: onPaywall
                    )
                }
            }
        }
        // Pinned, so the totals and the insights stay one tap away however long the board is.
        .safeAreaBar(edge: .bottom) {
            if segment == .planning, !isSearchActive, env.subscriptions.isSubscribed {
                PlanningBottomBar(model: journalModel, watchlist: model.watchlist)
            }
        }
    }

    private var segmentSection: some View {
        Section {
            Picker(String(localized: "watchlist_title"), selection: $segmentRaw) {
                Text("futures_segment_watchlist").tag(FuturesSegment.watchlist.rawValue)
                Text("futures_segment_journal").tag(FuturesSegment.journal.rawValue)
                Text(L("web_tool_planning")).tag(FuturesSegment.planning.rawValue)
            }
            .pickerStyle(.segmented)
            .listRowInsets(EdgeInsets())
            .listRowBackground(Color.clear)
            .accessibilityIdentifier("futures.segment")
        }
    }

    // MARK: Search

    @ViewBuilder
    private var searchSections: some View {
        if query.trimmingCharacters(in: .whitespaces).isEmpty {
            emptyStateSection {
                ContentUnavailableView(
                    String(localized: "search_empty_prompt"),
                    systemImage: "magnifyingglass"
                )
            }
        } else {
            SearchResultsSections(model: model, exchange: exchange, onAdded: onClearSearch)
        }
    }

    // MARK: Watchlist

    private var exchangeWatchlist: [WatchlistEntity] {
        model.watchlist.filter { $0.exchangeIDRaw == exchange.rawValue }
    }

    @ViewBuilder
    private var watchlistSections: some View {
        let items = exchangeWatchlist
        if let error = model.errorMessage {
            Section { Text(error).foregroundStyle(.red).font(.footnote) }
        }
        if items.isEmpty {
            emptyStateSection {
                ContentUnavailableView {
                    Label(String(localized: "empty_watchlist_title"), systemImage: "function")
                } description: {
                    Text("empty_watchlist_description")
                }
            }
        } else {
            Section {
                ForEach(items) { watchlist in
                    WatchlistRow(
                        watchlist: watchlist,
                        onOpen: { navigate(to: watchlist) { .info($0) } },
                        onCalc: { navigate(to: watchlist) { .calc($0) } },
                        onAveraging: { navigate(to: watchlist) { .averaging($0) } }
                    )
                }
                .onMove { source, destination in
                    model.move(items, from: source, to: destination)
                    env.analytics.log(.watchlistReordered, [.exchange: exchange.rawValue])
                }
                .onDelete { offsets in
                    for index in offsets where items.indices.contains(index) {
                        let removed = items[index]
                        env.analytics.log(.instrumentRemoved, [
                            .exchange: exchange.rawValue, .symbol: removed.activeSymbol,
                        ])
                        model.remove(removed)
                    }
                }
            }
        }
    }

    /// Snapshot a watchlist into an `InstrumentDetail` and push the chosen route.
    private func navigate(to watchlist: WatchlistEntity, route: (InstrumentDetail) -> HomeRoute) {
        if let detail = InstrumentDetail(watchlist: watchlist) {
            path.append(route(detail))
        }
    }
}

/// A full-width chrome-less row hosting an empty-state placeholder inside the
/// tab's single List.
private func emptyStateSection(@ViewBuilder _ content: () -> some View) -> some View {
    Section {
        content()
            .frame(maxWidth: .infinity, alignment: .center)
            .padding(.vertical, 48)
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
    }
}

// MARK: - Exchange selector

/// Top-right control: the current exchange's flag + name, tappable to switch.
/// `options` narrows the list to the exchanges that support the host screen's
/// asset class (the bonds tab passes only bond-capable ones).
struct ExchangeMenu: View {
    @Binding var selected: ExchangeID
    var options: [ExchangeID] = ExchangeID.allCases

    var body: some View {
        Menu {
            Picker(String(localized: "field_exchange"), selection: $selected) {
                ForEach(options, id: \.self) { exchange in
                    Label {
                        Text(exchange.displayName)
                    } icon: {
                        Text(exchange.flag)
                    }
                    .tag(exchange)
                }
            }
        } label: {
            HStack(spacing: 6) {
                Text(selected.flag)
                Text(selected.displayName).fontWeight(.semibold)
                Image(systemName: "chevron.up.chevron.down")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
        .accessibilityLabel("Выбор биржи, текущая \(selected.displayName)")
    }
}

// MARK: - Watchlist row

/// The instrument's icon: the exchange's own artwork when available, otherwise a
/// locally-generated icon based on the instrument family (see `InstrumentArtwork`).
struct InstrumentIcon: View {
    @Environment(\.colorScheme) private var colorScheme
    let iconURLString: String?
    let family: String
    var size: CGFloat = 40

    /// The glyph reads white in light mode and black in dark mode, so it stays
    /// legible against the tinted glass surface in either theme.
    private var glyphColor: Color { colorScheme == .dark ? .black : .white }

    var body: some View {
        if let iconURLString, let url = URL(string: iconURLString) {
            AsyncImage(url: url) { image in
                image.resizable().scaledToFit()
            } placeholder: {
                generated
            }
            .frame(width: size, height: size)
            .clipShape(RoundedRectangle(cornerRadius: size * 0.25, style: .continuous))
        } else {
            generated
        }
    }

    private var generated: some View {
        let artwork = InstrumentArtwork.forFamily(family)
        let shape = RoundedRectangle(cornerRadius: size * 0.25, style: .continuous)
        if artwork.isFallback {
            let letter = String(family.prefix(1)).uppercased()
            return AnyView(
                Text(letter)
                    .font(.system(size: size * 0.42, weight: .semibold))
                    .foregroundStyle(glyphColor)
                    .frame(width: size, height: size)
                    .instrumentIconSurface(tint: .secondary, in: shape)
            )
        } else {
            return AnyView(
                Image(systemName: artwork.systemName)
                    .font(.system(size: size * 0.42, weight: .semibold))
                    .foregroundStyle(glyphColor)
                    .frame(width: size, height: size)
                    .instrumentIconSurface(tint: artwork.tint, in: shape)
            )
        }
    }
}

extension View {
    /// Surface behind a locally-generated instrument icon: Liquid Glass, tinted to
    /// the instrument's colour, on iOS/macOS 26+; a flat translucent fill before.
    /// Internal — the bonds tab reuses it for its generated icons (`BondIcon`).
    @ViewBuilder
    func instrumentIconSurface(tint: Color, in shape: some Shape) -> some View {
        if #available(iOS 26.0, macOS 26.0, *) {
            glassEffect(.regular.tint(tint), in: shape)
        } else {
            background(tint, in: shape)
        }
    }
}

/// A watchlist cell: a futures icon, the instrument name + identifier, and two
/// round action buttons (lot calc, averaging). Tapping the row opens the
/// instrument detail. Navigation is programmatic (plain `Button`s, not
/// `NavigationLink`s) so the row shows no disclosure indicator and a row tap
/// pushes exactly one screen.
private struct WatchlistRow: View {
    let watchlist: WatchlistEntity
    let onOpen: () -> Void
    let onCalc: () -> Void
    let onAveraging: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            Button(action: onOpen) {
                HStack(spacing: 12) {
                    InstrumentIcon(iconURLString: watchlist.iconURLString, family: watchlist.family)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(watchlist.displayName).font(.headline)
                        Text(watchlist.activeSymbol)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("watchlistRow.open")

            // Fixed per-line frames: the two SF glyphs have different
            // intrinsic heights, and the shrink-to-fit titles scale
            // differently — without the frames the captions of the paired
            // buttons land on different baselines.
            Button(action: onAveraging) {
                VStack(spacing: 3) {
                    Image(systemName: "arrow.triangle.merge")
                        .font(.system(size: 14, weight: .semibold))
                        .frame(height: 16)
                    Text("averaging_title")
                        .font(.system(size: 9, weight: .semibold))
                        .lineLimit(1)
                        .minimumScaleFactor(0.5)
                        .frame(height: 11)
                }
                .frame(height: 32)
            }
            .buttonStyle(.bordered)
            .buttonBorderShape(.roundedRectangle(radius: 10))
            .accessibilityIdentifier("watchlistRow.averaging")

            Button(action: onCalc) {
                VStack(spacing: 3) {
                    Image(systemName: "function")
                        .font(.system(size: 14, weight: .semibold))
                        .frame(height: 16)
                    Text("action_position_sizing_short")
                        .font(.system(size: 9, weight: .semibold))
                        .lineLimit(1)
                        .minimumScaleFactor(0.5)
                        .frame(height: 11)
                }
                .frame(height: 32)
            }
            .buttonStyle(.borderedProminent)
            .buttonBorderShape(.roundedRectangle(radius: 10))
            .accessibilityIdentifier("watchlistRow.calc")
        }
    }
}

// MARK: - Search results

/// Search hits for one instrument family: a group header plus its contracts,
/// ordered by expiration (the order they already arrive in from the view model).
private struct InstrumentGroup: Identifiable {
    let family: String
    let contracts: [InstrumentSummary]
    var id: String { family }

    /// Group instruments by family, preserving the incoming order both for the
    /// groups (by nearest expiration) and the contracts within each group.
    static func group(_ instruments: [InstrumentSummary]) -> [InstrumentGroup] {
        var order: [String] = []
        var byFamily: [String: [InstrumentSummary]] = [:]
        for instrument in instruments {
            if byFamily[instrument.family] == nil { order.append(instrument.family) }
            byFamily[instrument.family, default: []].append(instrument)
        }
        return order.map { InstrumentGroup(family: $0, contracts: byFamily[$0] ?? []) }
    }
}

/// Search results grouped by instrument, rendered as SECTIONS of the tab's
/// single List. Each group is one section: a header naming the instrument
/// (does nothing when tapped) and a row per contract, sorted by expiration.
/// Tapping a contract adds it to watchlist.
private struct SearchResultsSections: View {
    /// How many contracts a group shows before the user expands it.
    private static let collapsedLimit = 2

    @Environment(AppEnvironment.self) private var env
    @Environment(\.dismissSearch) private var dismissSearch
    @State private var expandedFamilies: Set<String> = []
    let model: WatchlistViewModel
    let exchange: ExchangeID
    /// Called after a successful add so the search field can be cleared.
    let onAdded: () -> Void

    /// Search hits grouped by instrument, excluding only the specific contract
    /// that is already the active symbol in watchlist (other contracts in the
    /// same family remain visible so the user can roll over to them).
    private var groups: [InstrumentGroup] {
        let visible = model.searchResults.filter { contract in
            !model.watchlist.contains {
                $0.exchangeIDRaw == exchange.rawValue &&
                $0.family == contract.family &&
                $0.activeSymbol == contract.symbol
            }
        }
        return InstrumentGroup.group(visible)
    }

    var body: some View {
        if model.isSearching {
            emptyStateSection { ProgressView() }
        } else if groups.isEmpty {
            emptyStateSection { ContentUnavailableView.search }
        } else {
            ForEach(groups) { group in
                Section {
                    ForEach(visibleContracts(group), id: \.symbol) { contract in
                        Button { add(contract) } label: { contractRow(contract) }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("searchResult.\(contract.symbol)")
                    }
                } header: {
                    header(group)
                }
            }
        }
    }

    /// Contracts to show for a group: capped at `collapsedLimit` unless expanded.
    private func visibleContracts(_ group: InstrumentGroup) -> [InstrumentSummary] {
        if expandedFamilies.contains(group.family) { return group.contracts }
        return Array(group.contracts.prefix(Self.collapsedLimit))
    }

    private func header(_ group: InstrumentGroup) -> some View {
        let isExpanded = expandedFamilies.contains(group.family)
        let hidden = group.contracts.count - Self.collapsedLimit
        return HStack(spacing: 12) {
            InstrumentIcon(iconURLString: group.contracts.first?.iconURL?.absoluteString, family: group.family)
            Text(InstrumentArtwork.displayName(forFamily: group.family))
                .font(.headline)
                .foregroundStyle(.primary)
            Spacer()
            if hidden > 0 {
                Button {
                    toggle(group.family)
                } label: {
                    HStack(spacing: 4) {
                        Text(isExpanded
                            ? String(localized: "action_collapse")
                            : String(format: String(localized: "action_show_more"), hidden))
                        Image(systemName: "chevron.down")
                            .rotationEffect(.degrees(isExpanded ? 180 : 0))
                    }
                    .font(.subheadline)
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(isExpanded
                    ? String(localized: "accessibility_collapse_contracts")
                    : String(format: String(localized: "accessibility_show_more_contracts"), hidden))
            }
        }
        .textCase(nil)
        .padding(.vertical, 4)
    }

    private func toggle(_ family: String) {
        withAnimation(.snappy) {
            if expandedFamilies.contains(family) {
                expandedFamilies.remove(family)
            } else {
                expandedFamilies.insert(family)
        }
        }
    }

    private func contractRow(_ contract: InstrumentSummary) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(contract.displayName).font(.body)
                if let expiration = contract.expiration {
                    Text(formatDate(expiration, in: exchange.timeZone))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            Spacer()
            Image(systemName: "plus.circle.fill")
                .resizable()
                .frame(width: 24, height: 24)
                .foregroundStyle(Color.accentColor)
        }
        .contentShape(Rectangle())
    }


    private func add(_ contract: InstrumentSummary) {
        Task {
            if await model.addWatchlist(contract: contract, exchange: exchange) {
                env.analytics.log(.instrumentAdded, [
                    .exchange: exchange.rawValue,
                    .family: contract.family,
                    .symbol: contract.symbol,
                    .source: AnalyticsSource.search.rawValue,
                ])
                onAdded()
                dismissSearch()
            }
        }
    }
}

#Preview {
    HomeView()
        .environment(AppEnvironment.inMemory())
}
