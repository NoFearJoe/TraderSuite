import SwiftUI
import Core
import ExchangeKit

/// Root screen of the options tab: the board — every underlying family with
/// listed options, searchable by code or name. Tapping a family opens its
/// chain. The strategies segment (constructor) arrives in a later phase and
/// will slot in as a second segment here.
///
/// Options are pinned to the exchange whose adapter provides them (MOEX today).
public struct OptionsView: View {
    @Environment(AppEnvironment.self) private var env
    @State private var model: OptionsViewModel?
    @State private var query = ""
    @State private var path = NavigationPath()

    /// The single option-capable exchange for now.
    private let exchange: ExchangeID = .moex

    public init() {}

    public var body: some View {
        NavigationStack(path: $path) {
            Group {
                if let model {
                    OptionsBoardContent(
                        model: model,
                        exchange: exchange,
                        query: query
                    )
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
        }
        .trackScreen(.options)
        .task {
            if model == nil {
                model = OptionsViewModel(registry: env.registry)
            }
            await model?.load(exchange: exchange)
        }
    }
}

// MARK: - Board content

/// ONE stable List hosts every state (loading, error, families, search) —
/// swapping the root container under `.searchable` breaks the large-title
/// state machine (see the identical fix in `BondsView`).
private struct OptionsBoardContent: View {
    let model: OptionsViewModel
    let exchange: ExchangeID
    let query: String

    var body: some View {
        List {
            if model.isLoading && model.board.isEmpty {
                loadingSection
            } else if let error = model.errorMessage, model.board.isEmpty {
                errorSection(error)
            } else {
                familySections
            }
        }
        .refreshable {
            await model.load(exchange: exchange, force: true)
        }
    }

    /// The full board is one heavy request — say so while it loads.
    private var loadingSection: some View {
        emptyStateSection {
            VStack(spacing: 12) {
                ProgressView()
                Text("options_loading")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private func errorSection(_ message: String) -> some View {
        emptyStateSection {
            ContentUnavailableView {
                Label(String(localized: "options_error_title"), systemImage: "wifi.exclamationmark")
            } description: {
                Text(message)
            } actions: {
                Button(String(localized: "action_retry")) {
                    Task { await model.load(exchange: exchange, force: true) }
                }
                .buttonStyle(.borderedProminent)
                .accessibilityIdentifier("options.retry")
            }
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

#Preview {
    OptionsView()
        .environment(AppEnvironment.inMemory())
}
