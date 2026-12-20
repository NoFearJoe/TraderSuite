import SwiftUI
import ExchangeKit
import Persistence

/// Deposits management: the deposits of ONE exchange and ONE instrument class
/// (futures money and options money are separate). The host tab passes its
/// class and exchange; the toolbar's `ExchangeMenu` switches exchanges locally
/// without touching the tab's own selection.
struct DepositsListView: View {
    @Environment(AppEnvironment.self) private var env
    let assetClass: DepositAssetClass
    /// Exchanges offered in the switcher — the ones supporting the class.
    let exchanges: [ExchangeID]
    @State private var exchange: ExchangeID
    @State private var model: DepositsViewModel?

    init(assetClass: DepositAssetClass, exchanges: [ExchangeID], initialExchange: ExchangeID) {
        self.assetClass = assetClass
        self.exchanges = exchanges
        _exchange = State(initialValue: initialExchange)
    }

    var body: some View {
        Group {
            if let model {
                content(model)
            } else {
                ProgressView()
            }
        }
        .navigationTitle(Text("deposits_title"))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            if exchanges.count > 1 {
                ToolbarItem(placement: .principal) {
                    ExchangeMenu(selected: $exchange, options: exchanges)
                }
            }
            ToolbarItem(placement: .primaryAction) {
                NavigationLink {
                    DepositCreateView(initialExchange: exchange, exchanges: exchanges,
                                      showsRisk: assetClass == .futures) { name, exchange, balance, risk in
                        create(name: name, exchange: exchange, balance: balance, risk: risk)
                    }
                } label: {
                    Label(String(localized: "action_add_deposit"), systemImage: "plus")
                        .proTinted(isDepositLimitReached)
                }
                .proGated(isDepositLimitReached, feature: .deposits)
            }
        }
        .trackScreen(.deposits)
        .task {
            if model == nil {
                model = DepositsViewModel(
                    store: env.deposits,
                    exchangeFilter: exchange,
                    assetClass: assetClass
                )
            }
        }
        .onChange(of: exchange) { _, newValue in
            model?.exchangeFilter = newValue
        }
    }

    @ViewBuilder
    private func content(_ model: DepositsViewModel) -> some View {
        if model.deposits.isEmpty {
            ContentUnavailableView {
                Label(String(localized: "empty_deposits_title"), systemImage: "banknote")
            } description: {
                Text("empty_deposits_description")
            }
        } else {
            List {
                Section {
                    ForEach(model.deposits) { deposit in
                        NavigationLink {
                            DepositEditView(deposit: deposit) { name, balance, risk in
                                model.updateDeposit(deposit, name: name, balanceText: balance, riskText: risk)
                            }
                        } label: {
                            row(deposit)
                        }
                    }
                    .onDelete { offsets in
                        model.delete(at: offsets)
                        env.analytics.log(.depositDeleted, [.exchange: exchange.rawValue])
                        reconcileSelection(model)
                    }
                } footer: {
                    Text(String(
                        format: String(localized: "deposits_class_footer"),
                        String(localized: assetClass.displayNameKey)
                    ))
                }
            }
        }
    }

    private func row(_ deposit: DepositEntity) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(deposit.name)
            Text([formatMoney(deposit.balance, currencyCode: deposit.currencyCode),
                  deposit.defaultRiskPercent.map { String(format: L("web_deposit_risk_value"), "\(formatDecimal($0)) %") }]
                .compactMap { $0 }.joined(separator: " · "))
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
    }

    private var isDepositLimitReached: Bool {
        guard !env.subscriptions.isSubscribed else { return false }
        return (model?.deposits.count ?? 0) >= SubscriptionLimit.depositsPerExchange
    }

    private func create(name: String, exchange: ExchangeID, balance: String, risk: String) -> Bool {
        guard let model,
              model.addDeposit(name: name, exchange: exchange, balanceText: balance, riskText: risk) != nil
        else { return false }
        env.analytics.log(.depositCreated, [.exchange: exchange.rawValue])
        return true
    }

    /// Keep the calculators' active selection valid if their deposit was
    /// deleted here. That selection is futures-scoped.
    private func reconcileSelection(_ model: DepositsViewModel) {
        guard assetClass == .futures else { return }
        if let id = env.selectedDepositID, !model.deposits.contains(where: { $0.id == id }) {
            env.selectedDepositID = model.deposits.first?.id
        }
    }
}

extension DepositAssetClass {
    /// Localized name of the class, for scoping copy on the deposits screens.
    var displayNameKey: String.LocalizationValue {
        switch self {
        case .futures: "deposit_class_futures"
        case .options: "deposit_class_options"
        }
    }
}
