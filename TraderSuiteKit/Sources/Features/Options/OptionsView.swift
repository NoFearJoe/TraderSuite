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

/// Root screen of the options tab, split into two segments:
/// - "Доска" — every underlying family with listed options -> chain -> card;
/// - "Стратегии" — saved multi-leg constructions with payoff analytics.
///
/// Options are pinned to the exchange whose adapter provides them (MOEX today).
public struct OptionsView: View {
    @Environment(AppEnvironment.self) private var env
    @State private var model: OptionsViewModel?
    @State private var strategiesModel: OptionStrategyListViewModel?
    @State private var query = ""
    @State private var path = NavigationPath()
    @State private var showCreateStrategy = false
    @State private var showPaywall = false
    @AppStorage("options.segment") private var segmentRaw = OptionsSegment.board.rawValue

    /// The single option-capable exchange for now.
    private let exchange: ExchangeID = .moex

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
                    .onAppear { strategiesModel.reload() }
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
            .navigationDestination(for: OptionFamilySummary.self) { family in
                OptionChainView(
                    family: family.family,
                    exchange: exchange,
                    chain: model?.chain(family: family.family) ?? [],
                    path: $path
                )
            }
            .navigationDestination(for: OptionCardInput.self) { input in
                OptionCardView(input: input, exchange: exchange)
            }
            .navigationDestination(for: OptionStrategyEntity.self) { strategy in
                OptionStrategyEditorView(
                    entity: strategy,
                    exchange: exchange,
                    chain: model?.chain(family: strategy.underlyingFamily) ?? [],
                    store: env.optionStrategies
                )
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
                families: model?.families ?? [],
                isLoading: model?.isLoading ?? false
            ) { name, family in
                if let created = strategiesModel?.create(name: name, family: family, exchange: exchange) {
                    path.append(created)
                }
            }
        }
        .task {
            if model == nil {
                model = OptionsViewModel(registry: env.registry)
            }
            if strategiesModel == nil {
                strategiesModel = OptionStrategyListViewModel(store: env.optionStrategies)
            }
            await model?.load(exchange: exchange)
        }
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
            strategiesModel.reload()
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
        if model.isLoading && model.board.isEmpty {
            emptyStateSection {
                VStack(spacing: 12) {
                    ProgressView()
                    Text("options_loading")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
        } else if let error = model.errorMessage, model.board.isEmpty {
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
                ForEach(families) { family in
                    NavigationLink(value: family) {
                        OptionFamilyRow(family: family)
                    }
                    .accessibilityIdentifier("optionFamily.\(family.family)")
                }
            } footer: {
                Text("options_board_footer")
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
            InstrumentIcon(iconURLString: nil, family: strategy.underlyingFamily, size: 40)
            VStack(alignment: .leading, spacing: 2) {
                Text(strategy.name).font(.headline)
                Text(String(
                    format: String(localized: "option_strategy_row_subtitle"),
                    InstrumentArtwork.displayName(forFamily: strategy.underlyingFamily),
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

// MARK: - Family row

/// One underlying on the board: the family's icon and name, its code with the
/// series count, and the nearest expiration on the right.
private struct OptionFamilyRow: View {
    let family: OptionFamilySummary

    var body: some View {
        HStack(spacing: 12) {
            InstrumentIcon(iconURLString: nil, family: family.family, size: 40)
            VStack(alignment: .leading, spacing: 2) {
                Text(InstrumentArtwork.displayName(forFamily: family.family))
                    .font(.headline)
                Text(String(
                    format: String(localized: "option_family_subtitle"),
                    family.family,
                    family.expirationCount
                ))
                .font(.footnote)
                .foregroundStyle(.secondary)
            }
            Spacer()
            if let nearest = family.nearestExpiration {
                VStack(alignment: .trailing, spacing: 2) {
                    Text(formatDate(nearest))
                        .font(.subheadline)
                    Text("option_family_nearest")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
            }
        }
    }
}

// MARK: - Strategy creation

/// New strategy sheet: an optional name plus the underlying family picked
/// from the board (searchable). Creating opens the editor.
private struct StrategyCreateView: View {
    @Environment(\.dismiss) private var dismiss
    let families: [OptionFamilySummary]
    let isLoading: Bool
    let onCreate: (String, String) -> Void

    @State private var name = ""
    @State private var filter = ""

    private var filtered: [OptionFamilySummary] {
        let trimmed = filter.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty else { return families }
        return families.filter {
            $0.family.localizedCaseInsensitiveContains(trimmed)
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
                        ForEach(filtered) { family in
                            Button {
                                onCreate(name, family.family)
                                dismiss()
                            } label: {
                                HStack(spacing: 12) {
                                    InstrumentIcon(iconURLString: nil, family: family.family, size: 32)
                                    Text(InstrumentArtwork.displayName(forFamily: family.family))
                                    Spacer()
                                    Text(family.family)
                                        .font(.footnote)
                                        .foregroundStyle(.secondary)
                                }
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("strategyCreate.\(family.family)")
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
}

#Preview {
    OptionsView()
        .environment(AppEnvironment.inMemory())
}
