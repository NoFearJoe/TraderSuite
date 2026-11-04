import SwiftUI
import Core
import ExchangeKit
import Persistence

extension BondStrategyKind: Identifiable {
    var id: String { rawValue }
}

/// "Создать по стратегии": an optional name plus the strategy list (ladder /
/// bullet / barbell / income) with info buttons. Picking a strategy creates
/// the portfolio as STRATEGY-MANAGED together with its strategy draft (the
/// ladder asks for its term × step first) and hands the portfolio back to the
/// host, which pushes it. The subscription gate runs BEFORE this sheet opens
/// (strategies are sub-only).
struct StrategyPortfolioCreateView: View {
    @Environment(AppEnvironment.self) private var env
    @Environment(\.dismiss) private var dismiss
    let listModel: PortfolioListViewModel
    /// Called with the freshly created portfolio (after the sheet closes).
    let onCreated: (BondPortfolioEntity) -> Void

    @State private var name = ""
    @State private var showLadderInfo = false
    @State private var infoKind: BondStrategyKind?
    @State private var showLadderSetup = false
    @State private var errorMessage: String?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    TextField(String(localized: "portfolios_name_placeholder"), text: $name)
                        .accessibilityIdentifier("strategyPortfolio.name")
                }
                Section {
                    if let errorMessage {
                        Text(errorMessage).foregroundStyle(.red).font(.footnote)
                    }
                    strategyRow(
                        titleKey: "strategy_ladder_title",
                        subtitleKey: "strategy_ladder_subtitle",
                        identifier: "strategies.ladder",
                        onTap: { showLadderSetup = true },
                        onInfo: { showLadderInfo = true }
                    )
                    ForEach(BondStrategyKind.allCases, id: \.rawValue) { kind in
                        strategyRow(
                            titleKey: LocalizedStringKey(String(localized: kind.titleKey)),
                            subtitleKey: subtitleKey(for: kind),
                            identifier: "strategies.\(kind.rawValue)",
                            onTap: { createBucketPortfolio(kind) },
                            onInfo: { infoKind = kind }
                        )
                    }
                } header: {
                    Text("strategies_title")
                } footer: {
                    Text("portfolio_create_strategy_intro")
                }
            }
            .navigationTitle(Text("portfolios_create_by_strategy"))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(String(localized: "portfolio_alert_cancel")) { dismiss() }
                }
            }
            .sheet(isPresented: $showLadderInfo) {
                LadderStrategyInfoView()
            }
            .sheet(item: $infoKind) { kind in
                BondStrategyInfoView(kind: kind)
            }
            .navigationDestination(isPresented: $showLadderSetup) {
                LadderSetupView { termYears, stepMonths in
                    createLadderPortfolio(termYears: termYears, stepMonths: stepMonths)
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 420, minHeight: 360)
        #endif
    }

    /// One strategy: the identity area creates the portfolio, the trailing
    /// button shows its description (borderless, so both taps land — the
    /// row gotcha).
    private func strategyRow(
        titleKey: LocalizedStringKey,
        subtitleKey: LocalizedStringKey,
        identifier: String,
        onTap: @escaping () -> Void,
        onInfo: @escaping () -> Void
    ) -> some View {
        HStack(spacing: 12) {
            Button(action: onTap) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(titleKey).font(.body)
                    Text(subtitleKey)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier(identifier)

            Button(action: onInfo) {
                Image(systemName: "info.circle")
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(Text("ladder_info_title"))
            .accessibilityIdentifier("\(identifier)Info")
        }
    }

    private func subtitleKey(for kind: BondStrategyKind) -> LocalizedStringKey {
        switch kind {
        case .bullet:  "strategy_bullet_subtitle"
        case .barbell: "strategy_barbell_subtitle"
        case .income:  "strategy_income_subtitle"
        }
    }

    /// Blank name falls back to the picked strategy's title — better than a
    /// generic default when the strategy IS the portfolio's identity.
    private func finalName(fallback: String) -> String {
        let trimmed = name.trimmingCharacters(in: .whitespaces)
        return trimmed.isEmpty ? fallback : trimmed
    }

    private func createLadderPortfolio(termYears: Int, stepMonths: Int) {
        guard let portfolio = listModel.create(
            name: finalName(fallback: String(localized: "strategy_ladder_title")),
            isStrategyManaged: true
        ) else { return }
        if LadderStrategy.createLadder(
            for: portfolio,
            termYears: termYears,
            stepMonths: stepMonths,
            ladderStore: env.ladders,
            portfolioStore: env.portfolios,
            bondStore: env.bonds
        ) != nil {
            finish(portfolio)
        } else {
            rollBack(portfolio)
        }
    }

    private func createBucketPortfolio(_ kind: BondStrategyKind) {
        guard let portfolio = listModel.create(
            name: finalName(fallback: String(localized: kind.titleKey)),
            isStrategyManaged: true
        ) else { return }
        if BondBucketStrategyFactory.create(
            kind: kind,
            for: portfolio,
            strategyStore: env.bondStrategies,
            portfolioStore: env.portfolios,
            bondStore: env.bonds
        ) != nil {
            finish(portfolio)
        } else {
            rollBack(portfolio)
        }
    }

    private func finish(_ portfolio: BondPortfolioEntity) {
        dismiss()
        onCreated(portfolio)
    }

    /// The strategy failed to save — a managed portfolio without one is
    /// unusable, so drop the half-made portfolio and surface the error.
    private func rollBack(_ portfolio: BondPortfolioEntity) {
        listModel.delete(portfolio)
        errorMessage = String(localized: "error_save_strategy")
    }
}
