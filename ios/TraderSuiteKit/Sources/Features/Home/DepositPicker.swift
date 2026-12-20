import SwiftUI
import ExchangeKit
import Persistence

/// Deposit selection screen: lists deposits to switch the active one and offers a
/// navbar button to add a new deposit. Presented as a popup over the calculators.
struct DepositPickerSheet: View {
    @Environment(AppEnvironment.self) private var env
    @Environment(\.dismiss) private var dismiss
    let selectedID: UUID?
    let onSelect: (UUID) -> Void

    @State private var model: DepositsViewModel?

    var body: some View {
        NavigationStack {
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
                ToolbarItem(placement: .cancellationAction) {
                    Button(String(localized: "action_done")) { dismiss() }
                }
                ToolbarItem(placement: .primaryAction) {
                    NavigationLink {
                        DepositCreateView(initialExchange: env.selectedExchange, showsRisk: true) { name, exchange, balance, risk in
                            create(name: name, exchange: exchange, balance: balance, risk: risk)
                        }
                    } label: {
                        Label(String(localized: "action_add_deposit"), systemImage: "plus")
                            .proTinted(isDepositLimitReached)
                    }
                    .proGated(isDepositLimitReached, feature: .deposits)
                }
            }
        }
        .presentationDetents([.medium, .large])
        // The picker serves the futures calculators — futures money only.
        .task {
            if model == nil {
                model = DepositsViewModel(
                    store: env.deposits,
                    exchangeFilter: env.selectedExchange,
                    assetClass: .futures
                )
            }
        }
    }

    private var isDepositLimitReached: Bool {
        !env.subscriptions.isSubscribed &&
        (model?.deposits.count ?? 0) >= SubscriptionLimit.depositsPerExchange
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
            List(model.deposits) { deposit in
                Button {
                    env.analytics.log(.depositSelected, [.exchange: env.selectedExchange.rawValue])
                    onSelect(deposit.id)
                    dismiss()
                } label: {
                    row(deposit)
                }
                .buttonStyle(.plain)
            }
        }
    }

    private func row(_ deposit: DepositEntity) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(deposit.name).foregroundStyle(.primary)
                Text("\(formatMoney(deposit.balance, currencyCode: deposit.currencyCode))")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            if deposit.id == selectedID {
                Image(systemName: "checkmark").foregroundStyle(.tint)
            }
        }
        .contentShape(Rectangle())
    }

    /// Persist a new deposit and select it. Returns success.
    private func create(name: String, exchange: ExchangeID, balance: String, risk: String) -> Bool {
        guard let model,
              let created = model.addDeposit(
                name: name,
                exchange: exchange,
                balanceText: balance,
                riskText: risk
              )
        else { return false }
        env.analytics.log(.depositCreated, [.exchange: exchange.rawValue])
        onSelect(created.id)
        return true
    }
}

/// Create a deposit: name, balance and the exchange it belongs to. The currency
/// is derived from the exchange (not chosen separately). The instrument class
/// comes from the hosting screen's `DepositsViewModel`.
struct DepositCreateView: View {
    /// Persist the deposit; returns true on success so the screen can dismiss.
    let onCreate: (_ name: String, _ exchange: ExchangeID, _ balance: String, _ risk: String) -> Bool
    /// Exchanges offered — the ones supporting the host screen's class.
    let exchanges: [ExchangeID]
    /// Futures deposits carry an optional default risk the calculators apply.
    let showsRisk: Bool

    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var exchange: ExchangeID
    @State private var balance = ""
    @State private var risk = ""
    @State private var error: String?

    init(
        initialExchange: ExchangeID = .moex,
        exchanges: [ExchangeID] = ExchangeID.allCases,
        showsRisk: Bool = false,
        onCreate: @escaping (String, ExchangeID, String, String) -> Bool
    ) {
        self.onCreate = onCreate
        self.exchanges = exchanges
        self.showsRisk = showsRisk
        _exchange = State(initialValue: initialExchange)
    }

    var body: some View {
        Form {
            Section {
                TextField(String(localized: "field_name"), text: $name)

                Picker(String(localized: "field_exchange"), selection: $exchange) {
                    ForEach(exchanges, id: \.self) { exchange in
                        Label {
                            Text(exchange.displayName)
                        } icon: {
                            Text(exchange.flag)
                        }
                        .tag(exchange)
                    }
                }

                HStack {
                    Text("field_deposit_size")
                    Spacer()
                    TextField("0", text: $balance)
                        .multilineTextAlignment(.trailing)
                        #if os(iOS)
                        .keyboardType(.decimalPad)
                        #endif
                    Text(exchange.currencyCode).foregroundStyle(.secondary)
                }
            } footer: {
                Text(String(format: String(localized: "deposit_currency_note"), exchange.currencyCode))
            }

            if showsRisk {
                DepositRiskSection(text: $risk)
            }

            if let error {
                Section { Text(error).foregroundStyle(.red) }
            }
        }
        .navigationTitle(Text("new_deposit_title"))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(String(localized: "action_save"), action: save)
            }
        }
    }

    private func save() {
        guard let amount = parseDecimal(balance), amount > 0 else {
            error = L("error_deposit_balance_invalid")
            return
        }
        if showsRisk, case .failure = DepositsViewModel.parseRisk(risk) {
            error = L("web_deposit_risk_error")
            return
        }
        if onCreate(name, exchange, balance, risk) {
            dismiss()
        } else {
            error = L("error_save_deposit_inline")
        }
    }
}

/// Edit an existing deposit: name and balance. The exchange (and thus the
/// currency) is fixed once created and shown read-only.
struct DepositEditView: View {
    let deposit: DepositEntity
    /// Persist the edits; returns true on success so the screen can dismiss.
    /// `risk` is nil when the deposit has no default risk to edit (options money).
    let onSave: (_ name: String, _ balance: String, _ risk: String?) -> Bool

    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @State private var balance: String
    @State private var risk: String
    @State private var error: String?

    private var showsRisk: Bool { deposit.assetClassRaw == DepositAssetClass.futures.rawValue }

    init(deposit: DepositEntity, onSave: @escaping (String, String, String?) -> Bool) {
        self.deposit = deposit
        self.onSave = onSave
        _name = State(initialValue: deposit.name)
        _balance = State(initialValue: NSDecimalNumber(decimal: deposit.balance).stringValue)
        _risk = State(initialValue: deposit.defaultRiskPercent.map { NSDecimalNumber(decimal: $0).stringValue } ?? "")
    }

    private var exchange: ExchangeID? { ExchangeID(rawValue: deposit.exchangeIDRaw) }

    var body: some View {
        Form {
            Section {
                TextField(String(localized: "field_name"), text: $name)

                HStack {
                    Text("field_deposit_size")
                    Spacer()
                    TextField("0", text: $balance)
                        .multilineTextAlignment(.trailing)
                        #if os(iOS)
                        .keyboardType(.decimalPad)
                        #endif
                    Text(deposit.currencyCode).foregroundStyle(.secondary)
                }
            } footer: {
                if let exchange {
                    Text("\(String(localized: "field_exchange")): \(exchange.flag) \(exchange.displayName)")
                }
            }

            if showsRisk {
                DepositRiskSection(text: $risk)
            }

            if let error {
                Section { Text(error).foregroundStyle(.red) }
            }
        }
        .navigationTitle(Text("section_deposit"))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(String(localized: "action_save"), action: save)
            }
        }
    }

    private func save() {
        if showsRisk, case .failure = DepositsViewModel.parseRisk(risk) {
            error = L("web_deposit_risk_error")
            return
        }
        if onSave(name, balance, showsRisk ? risk : nil) {
            dismiss()
        } else {
            error = L("error_deposit_invalid")
        }
    }
}

/// A futures deposit's optional default risk per trade: the calculators apply it when the deposit is
/// picked or a calculator opens with no draft (web 2026-11-22, iOS 2026-12-20).
struct DepositRiskSection: View {
    @Binding var text: String

    var body: some View {
        Section {
            HStack {
                Text(L("web_deposit_risk"))
                Spacer()
                TextField("—", text: $text)
                    .multilineTextAlignment(.trailing)
                    .frame(maxWidth: 80)
                    #if os(iOS)
                    .keyboardType(.decimalPad)
                    #endif
                    .accessibilityIdentifier("deposit.risk")
                Text("%").foregroundStyle(.secondary)
            }
        } footer: {
            Text(L("web_deposit_risk_hint"))
        }
    }
}
