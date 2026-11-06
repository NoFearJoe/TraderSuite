import SwiftUI
import Core
import ExchangeKit
import Persistence

/// The two faces of the options tab. The board comes FIRST (product owner,
/// 2026-07-06): strategies start empty for a newcomer, the board never does.
enum OptionsSegment: String {
    case board
    case strategies
}

/// Pushed screens of the options tab that aren't value-driven by data models.
enum OptionsRoute: Hashable {
    case deposits
}

/// Persisted key of the tab's market — read directly (next to `@AppStorage`)
/// to tell "never visited" (no value) from "chose MOEX".
private let optionsExchangeKey = "options.exchange"

/// Root screen of the options tab, split into two segments:
/// - "Доска" — the market's underlyings -> chain -> card;
/// - "Стратегии" — saved multi-leg constructions with payoff analytics.
///
/// Markets: MOEX (FORTS futures options) and the US (Cboe index/equity
/// options on the CME context) — the leading menu switches, like bonds.
public struct OptionsView: View {
    @Environment(AppEnvironment.self) private var env
    @State private var model: OptionsViewModel?
    @State private var strategiesModel: OptionStrategyListViewModel?
    @State private var query = ""
    @State private var path = NavigationPath()
    @State private var showCreateStrategy = false
    @State private var showPaywall = false
    @AppStorage("options.segment") private var segmentRaw = OptionsSegment.board.rawValue
    /// Persisted: which option market the tab shows.
    @AppStorage(optionsExchangeKey) private var exchangeRaw = ExchangeID.moex.rawValue
    /// Exchanges whose adapters expose the option capability, resolved on appear.
    @State private var optionExchanges: [ExchangeID] = []
    /// One-time notice for regions with no home options market.
    @State private var showRegionNotice = false

    private var exchange: ExchangeID {
        ExchangeID(rawValue: exchangeRaw) ?? .moex
    }

    private var segment: OptionsSegment {
        OptionsSegment(rawValue: segmentRaw) ?? .board
    }

    public init() {}

    public var body: some View {
        NavigationStack(path: $path) {
            Group {
                if let model, let strategiesModel {
                    OptionsContent(
                        model: model,
                        strategiesModel: strategiesModel,
                        exchange: exchange,
                        query: query,
                        segmentRaw: $segmentRaw,
                        path: $path,
                        onCreateStrategy: requestCreateStrategy
                    )
                    // Refresh on return from pushed screens.
                    .onAppear { strategiesModel.reload(exchange: exchange) }
                } else {
                    ProgressView()
                }
            }
            .navigationTitle(Text("tab_options"))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.large)
            #endif
            .searchable(
                text: $query,
                placement: .toolbar,
                prompt: Text("options_search_prompt")
            )
            .toolbar {
                if optionExchanges.count > 1 {
                    ToolbarItem(placement: leadingPlacement) {
                        ExchangeMenu(
                            selected: Binding(
                                get: { exchange },
                                set: { exchangeRaw = $0.rawValue }
                            ),
                            options: optionExchanges
                        )
                    }
                }
                ToolbarItem(placement: .primaryAction) {
                    NavigationLink(value: OptionsRoute.deposits) {
                        HStack(spacing: 5) {
                            Image(systemName: "wallet.bifold.fill")
                            Text("deposits_title")
                        }
                    }
                    .accessibilityLabel(Text("deposits_title"))
                    .accessibilityIdentifier("options.deposits")
                }
                if segment == .strategies {
                    ToolbarItem(placement: .primaryAction) {
                        Button(action: requestCreateStrategy) {
                            Image(systemName: "plus")
                                .proTinted(!env.subscriptions.isSubscribed)
                        }
                        .accessibilityLabel(Text("option_strategy_create"))
                        .accessibilityIdentifier("strategies.add")
                    }
                }
            }
            .navigationDestination(for: OptionsRoute.self) { route in
                switch route {
                case .deposits:
                    DepositsListView(
                        assetClass: .options,
                        exchanges: optionExchanges.isEmpty ? [exchange] : optionExchanges,
                        initialExchange: exchange
                    )
                }
            }
            .navigationDestination(for: OptionUnderlying.self) { underlying in
                if let model {
                    OptionChainView(
                        underlying: underlying,
                        exchange: exchange,
                        optionsModel: model,
                        path: $path
                    )
                }
            }
            .navigationDestination(for: OptionCardInput.self) { input in
                OptionCardView(input: input, exchange: exchange)
            }
            .navigationDestination(for: OptionStrategyEntity.self) { strategy in
                if let model {
                    OptionStrategyEditorView(
                        entity: strategy,
                        exchange: exchange,
                        optionsModel: model
                    )
                }
            }
            .onChange(of: exchangeRaw) { _, _ in
                // A new market: underlyings re-query, strategies rescope.
                Task { await model?.load(exchange: exchange, force: true) }
                strategiesModel?.reload(exchange: exchange)
            }
        }
        .trackScreen(.options)
        .sheet(isPresented: $showPaywall) {
            SubscriptionView()
                .onAppear {
                    env.analytics.log(.paywallShown, [.source: AnalyticsSource.proGate.rawValue])
                }
        }
        .sheet(isPresented: $showCreateStrategy) {
            StrategyCreateView(
                families: model?.underlyings ?? [],
                isLoading: model?.isLoading ?? false
            ) { name, family in
                if let created = strategiesModel?.create(name: name, family: family, exchange: exchange) {
                    path.append(created)
                }
            }
        }
        .alert(Text("options_region_notice_title"), isPresented: $showRegionNotice) {
            Button(String(localized: "options_region_notice_ok"), role: .cancel) {}
        } message: {
            Text("options_region_notice_message")
        }
        .task {
            resolveFirstVisitMarket()
            if model == nil {
                model = OptionsViewModel(registry: env.registry)
            }
            if strategiesModel == nil {
                strategiesModel = OptionStrategyListViewModel(store: env.optionStrategies)
                strategiesModel?.reload(exchange: exchange)
            }
            if optionExchanges.isEmpty {
                var capable: [ExchangeID] = []
                for id in ExchangeID.allCases {
                    if await env.registry.optionChainProvider(for: id) != nil {
                        capable.append(id)
                    }
                }
                optionExchanges = capable
                // A persisted market this device no longer has (MOEX after a
                // region/language change — `ExchangeAvailabilityPolicy`)
                // moves to the region default, else the first capable one.
                if !capable.contains(exchange) {
                    let region = Locale.current.region?.identifier ?? ""
                    let preferred = OptionsRegionPolicy.defaultExchange(region: region)
                    if let fallback = capable.contains(preferred) ? preferred : capable.first {
                        exchangeRaw = fallback.rawValue
                    }
                }
            }
            await model?.load(exchange: exchange)
        }
    }

    /// First visit to the tab (no market saved yet): RU keeps MOEX, every
    /// other region starts on the US board (`OptionsRegionPolicy`). Regions
    /// with no home options market also get a one-time notice that support
    /// for theirs may come later. Assigning `exchangeRaw` persists the key,
    /// so this never runs twice.
    private func resolveFirstVisitMarket() {
        guard UserDefaults.standard.string(forKey: optionsExchangeKey) == nil else { return }
        let region = Locale.current.region?.identifier ?? ""
        exchangeRaw = OptionsRegionPolicy.defaultExchange(region: region).rawValue
        if OptionsRegionPolicy.showsUnsupportedRegionNotice(region: region) {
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

    /// Strategy creation is subscription-only. Toolbar buttons can't host the
    /// `proGated` overlay, so the check runs inside the action (log
    /// paywall_blocked + present the paywall) — the Phase 6 gating rule.
    private func requestCreateStrategy() {
        guard env.subscriptions.isSubscribed else {
            env.analytics.log(.paywallBlocked, [
                .feature: AnalyticsFeature.optionStrategies.rawValue,
            ])
            showPaywall = true
            return
        }
        showCreateStrategy = true
    }
}

// MARK: - Content

/// ONE stable List hosts every state (segments, loading, error, search) —
/// swapping the root container under `.searchable` breaks the large-title
/// state machine (see the identical fix in `BondsView`). While search is
/// active the board results show regardless of the segment.
private struct OptionsContent: View {
    @Environment(\.isSearching) private var isSearchActive
    @Environment(AppEnvironment.self) private var env
    let model: OptionsViewModel
    let strategiesModel: OptionStrategyListViewModel
    let exchange: ExchangeID
    let query: String
    @Binding var segmentRaw: String
    @Binding var path: NavigationPath
    let onCreateStrategy: () -> Void

    private var segment: OptionsSegment {
        OptionsSegment(rawValue: segmentRaw) ?? .board
    }

    var body: some View {
        List {
            if isSearchActive {
                boardSections
            } else {
                segmentSection
                switch segment {
                case .board: boardSections
                case .strategies: strategySections
                }
            }
        }
        .refreshable {
            await model.load(exchange: exchange, force: true)
            strategiesModel.reload(exchange: exchange)
        }
    }

    private var segmentSection: some View {
        Section {
            Picker(String(localized: "tab_options"), selection: $segmentRaw) {
                Text("options_segment_board").tag(OptionsSegment.board.rawValue)
                Text("options_segment_strategies").tag(OptionsSegment.strategies.rawValue)
            }
            .pickerStyle(.segmented)
            .listRowInsets(EdgeInsets())
            .listRowBackground(Color.clear)
            .accessibilityIdentifier("options.segment")
        }
    }

    // MARK: Board

    @ViewBuilder
    private var boardSections: some View {
        if model.isLoading && model.underlyings.isEmpty {
            emptyStateSection {
                VStack(spacing: 12) {
                    ProgressView()
                    Text("options_loading")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
        } else if let error = model.errorMessage, model.underlyings.isEmpty {
            emptyStateSection {
                ContentUnavailableView {
                    Label(String(localized: "options_error_title"), systemImage: "wifi.exclamationmark")
                } description: {
                    Text(error)
                } actions: {
                    Button(String(localized: "action_retry")) {
                        Task { await model.load(exchange: exchange, force: true) }
                    }
                    .fontWeight(.semibold)
                    .buttonStyle(.borderedProminent)
                    .accessibilityIdentifier("options.retry")
                }
            }
        } else {
            familySections
        }
    }

    @ViewBuilder
    private var familySections: some View {
        let families = model.families(matching: query)
        if families.isEmpty {
            emptyStateSection {
                if query.trimmingCharacters(in: .whitespaces).isEmpty {
                    ContentUnavailableView {
                        Label(String(localized: "options_empty_title"), systemImage: AppTab.options.systemImage)
                    } description: {
                        Text("options_empty_description")
                    }
                } else {
                    ContentUnavailableView.search
                }
            }
        } else {
            Section {
                ForEach(families, id: \.family) { underlying in
                    NavigationLink(value: underlying) {
                        OptionUnderlyingRow(underlying: underlying, exchange: exchange)
                    }
                    .accessibilityIdentifier("optionFamily.\(underlying.family)")
                }
            } footer: {
                Text(exchange == .moex
                    ? "options_board_footer"
                    : "options_board_footer_cboe")
            }
        }
    }

    // MARK: Strategies

    @ViewBuilder
    private var strategySections: some View {
        if let error = strategiesModel.errorMessage {
            Section { Text(error).foregroundStyle(.red).font(.footnote) }
        }
        if strategiesModel.strategies.isEmpty {
            emptyStateSection {
                ContentUnavailableView {
                    Label(String(localized: "option_strategies_empty_title"), systemImage: "square.stack.3d.up")
                } description: {
                    Text("option_strategies_empty_description")
                } actions: {
                    Button(action: onCreateStrategy) {
                        HStack(spacing: 6) {
                            Text("option_strategy_create")
                                .fontWeight(.semibold)
                            if !env.subscriptions.isSubscribed {
                                ProBadge()
                            }
                        }
                    }
                    .buttonStyle(.borderedProminent)
                    .accessibilityIdentifier("strategies.emptyCreate")
                }
            }
        } else {
            Section {
                ForEach(strategiesModel.strategies, id: \.id) { strategy in
                    Button {
                        path.append(strategy)
                    } label: {
                        strategyRow(strategy)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("strategyRow.\(strategy.id.uuidString)")
                }
                .onDelete { offsets in
                    let items = strategiesModel.strategies
                    for index in offsets where items.indices.contains(index) {
                        strategiesModel.delete(items[index])
                    }
                }
            }
        }
    }

    private func strategyRow(_ strategy: OptionStrategyEntity) -> some View {
        HStack(spacing: 12) {
            InstrumentIcon(iconURLString: nil, family: displayCode(strategy.underlyingFamily), size: 40)
            VStack(alignment: .leading, spacing: 2) {
                Text(strategy.name).font(.headline)
                Text(String(
                    format: String(localized: "option_strategy_row_subtitle"),
                    displayCode(strategy.underlyingFamily),
                    strategiesModel.legCount(strategy)
                ))
                .font(.footnote)
                .foregroundStyle(.secondary)
            }
            Spacer()
        }
        .contentShape(Rectangle())
    }

    private func emptyStateSection(@ViewBuilder _ content: () -> some View) -> some View {
        Section {
            content()
                .frame(maxWidth: .infinity, alignment: .center)
                .padding(.vertical, 48)
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
        }
    }
}

/// The feed's index symbols carry a "_" prefix ("_SPX") — strip it wherever
/// the code is user-visible.
func displayCode(_ family: String) -> String {
    family.hasPrefix("_") ? String(family.dropFirst()) : family
}

// MARK: - Underlying row

/// One underlying on the board: icon and name, the code (plus series count
/// when the exchange knows it), and the nearest expiration on the right.
private struct OptionUnderlyingRow: View {
    let underlying: OptionUnderlying
    let exchange: ExchangeID

    var body: some View {
        HStack(spacing: 12) {
            InstrumentIcon(iconURLString: nil, family: displayCode(underlying.family), size: 40)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.headline)
                Text(subtitle)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            if let nearest = underlying.nearestExpiration {
                VStack(alignment: .trailing, spacing: 2) {
                    Text(formatDate(nearest, in: exchange.timeZone))
                        .font(.subheadline)
                    Text("option_family_nearest")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
            }
        }
    }

    private var title: String {
        let artwork = InstrumentArtwork.forFamily(underlying.family)
        return artwork.isFallback ? underlying.displayName : (artwork.title ?? underlying.displayName)
    }

    private var subtitle: String {
        let code = displayCode(underlying.family)
        if let series = underlying.expirationCount {
            return String(format: String(localized: "option_family_subtitle"), code, series)
        }
        return code
    }
}

// MARK: - Strategy creation

/// New strategy sheet: an optional name plus the underlying picked from the
/// board (searchable). Creating opens the editor.
private struct StrategyCreateView: View {
    @Environment(\.dismiss) private var dismiss
    let families: [OptionUnderlying]
    let isLoading: Bool
    let onCreate: (String, String) -> Void

    @State private var name = ""
    @State private var filter = ""

    private var filtered: [OptionUnderlying] {
        let trimmed = filter.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty else { return families }
        return families.filter {
            $0.family.localizedCaseInsensitiveContains(trimmed)
                || $0.displayName.localizedCaseInsensitiveContains(trimmed)
                || InstrumentArtwork.displayName(forFamily: $0.family)
                    .localizedCaseInsensitiveContains(trimmed)
        }
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    TextField(String(localized: "option_strategy_name_placeholder"), text: $name)
                        .accessibilityIdentifier("strategyCreate.name")
                } footer: {
                    Text("option_strategy_name_footer")
                }

                Section(String(localized: "option_strategy_pick_family")) {
                    if families.isEmpty {
                        if isLoading {
                            HStack {
                                ProgressView()
                                Text("options_loading").font(.footnote).foregroundStyle(.secondary)
                            }
                        } else {
                            Text("options_error_load").font(.footnote).foregroundStyle(.secondary)
                        }
                    } else {
                        ForEach(filtered, id: \.family) { underlying in
                            Button {
                                onCreate(name, underlying.family)
                                dismiss()
                            } label: {
                                HStack(spacing: 12) {
                                    InstrumentIcon(iconURLString: nil, family: displayCode(underlying.family), size: 32)
                                    Text(rowTitle(underlying))
                                    Spacer()
                                    Text(displayCode(underlying.family))
                                        .font(.footnote)
                                        .foregroundStyle(.secondary)
                                }
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("strategyCreate.\(underlying.family)")
                        }
                    }
                }
            }
            .searchable(text: $filter, prompt: Text("options_search_prompt"))
            .navigationTitle(Text("option_strategy_create"))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(String(localized: "portfolio_alert_cancel")) { dismiss() }
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 420, minHeight: 520)
        #endif
    }

    private func rowTitle(_ underlying: OptionUnderlying) -> String {
        let artwork = InstrumentArtwork.forFamily(underlying.family)
        return artwork.isFallback ? underlying.displayName : (artwork.title ?? underlying.displayName)
    }
}

#Preview {
    OptionsView()
        .environment(AppEnvironment.inMemory())
}
