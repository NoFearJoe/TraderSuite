import SwiftUI
import Core
import ExchangeKit
import Persistence

/// The option card: exchange reference data, manual futures price + premium
/// input, Black-76 model estimates (IV, greeks, breakeven), a "what if"
/// scenario before expiration, and risk-based position sizing against a MOEX
/// deposit. Inputs are drafted per symbol (`CalcKind.option`).
struct OptionCardView: View {
    @Environment(AppEnvironment.self) private var env
    let input: OptionCardInput
    let exchange: ExchangeID

    @State private var model: OptionCardViewModel
    @State private var depositsModel: DepositsViewModel?
    @State private var selectedDepositID: UUID?
    @State private var showCreateDeposit = false
    @State private var showInfo = false
    @State private var showPaywall = false

    init(input: OptionCardInput, exchange: ExchangeID) {
        self.input = input
        self.exchange = exchange
        self._model = State(initialValue: OptionCardViewModel(
            option: input.option, exchange: exchange
        ))
    }

    private var option: OptionSummary { input.option }
    private var currency: String { exchange.currencyCode }

    var body: some View {
        Form {
            aboutSection
            inputsSection
            modelSection
            whatIfSection
            sizingSection
        }
        .navigationTitle(Text(option.displayName))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .dismissKeyboardOnTap()
        .trackScreen(.optionCard)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button {
                    showInfo = true
                } label: {
                    Image(systemName: "questionmark.circle")
                }
                .accessibilityLabel(Text("option_info_title"))
                .accessibilityIdentifier("optionCard.info")
            }
        }
        .task {
            setUp()
            // Prefill the futures price from the exchange; manual input wins.
            if let provider = await env.registry.optionChainProvider(for: exchange) {
                await model.autoFillFuturesPrice(using: provider)
            }
        }
        .onDisappear { persistDraft() }
        .sheet(isPresented: $showCreateDeposit) {
            NavigationStack {
                // The card's market is fixed — a deposit for another exchange
                // would not show up here, so the picker offers only this one.
                DepositCreateView(initialExchange: exchange, exchanges: [exchange]) { name, exchange, balance, _ in
                    createDeposit(name: name, exchange: exchange, balance: balance)
                }
            }
        }
        .sheet(isPresented: $showInfo) {
            OptionCardInfoView()
        }
        .sheet(isPresented: $showPaywall) {
            SubscriptionView()
                .onAppear {
                    env.analytics.log(.paywallShown, [.source: AnalyticsSource.proGate.rawValue])
                }
        }
    }

    // MARK: About

    private var aboutSection: some View {
        Section(String(localized: "section_about_contract")) {
            ResultRow(
                String(localized: "field_option_type"),
                option.type == .call
                    ? String(localized: "option_type_call")
                    : String(localized: "option_type_put")
            )
            ResultRow(String(localized: "field_strike"), formatStrike(option.strike))
            ResultRow(String(localized: "field_underlying_futures"), option.underlyingSymbol)
            if let expiration = option.expiration {
                ResultRow(String(localized: "field_expiration"), formatDate(expiration, in: exchange.timeZone))
                if let days = model.daysToExpiry, days >= 0 {
                    ResultRow(String(localized: "option_days_left"), "\(days)")
                } else {
                    Text("option_error_expired").foregroundStyle(.red)
                }
            }
            ResultRow(String(localized: "field_price_step"), formatPrice(option.minStep, tick: option.minStep))
            ResultRow(String(localized: "field_step_value"), formatMoney(option.stepPrice, currencyCode: currency))
            if let marginBuy = option.marginBuy {
                ResultRow(String(localized: "field_margin_buy"), formatMoney(marginBuy, currencyCode: currency))
            }
            if let marginSell = option.marginSell {
                ResultRow(String(localized: "field_margin_sell"), formatMoney(marginSell, currencyCode: currency))
            }
            ResultRow(String(localized: "field_exchange_fee"), formatMoney(option.exchangeFeePerSide, currencyCode: currency))
        }
    }

    // MARK: Inputs

    private var inputsSection: some View {
        Section {
            Picker(String(localized: "field_trade_type"), selection: Bindable(model).direction) {
                Text("trade_direction_buy").tag(TradeDirection.long)
                Text("trade_direction_sell").tag(TradeDirection.short)
            }
            .pickerStyle(.segmented)
            DecimalField(
                String(localized: "option_chain_futures_price"),
                text: Bindable(model).futuresPriceText,
                prompt: String(localized: "option_placeholder_points"),
                accessibilityID: "optionCard.futures"
            )
            DecimalField(
                String(localized: "field_premium_points"),
                text: Bindable(model).premiumText,
                prompt: String(localized: "option_placeholder_points"),
                accessibilityID: "optionCard.premium"
            )
        } header: {
            Text("section_option_inputs")
        } footer: {
            VStack(alignment: .leading, spacing: 4) {
                if let pointValue = model.pointValue,
                   let premium = parseDecimal(model.premiumText), premium > 0 {
                    Text(String(
                        format: String(localized: "option_premium_money_format"),
                        formatMoney(premium * pointValue, currencyCode: currency)
                    ))
                }
                Text("option_inputs_footer")
            }
        }
    }

    // MARK: Model estimates

    @ViewBuilder
    private var modelSection: some View {
        switch model.analysis {
        case .empty:
            EmptyView()
        case .invalid(let message):
            Section(String(localized: "section_option_model")) {
                Text(message).font(.footnote).foregroundStyle(.red)
            }
        case .value(let output):
            Section {
                ResultRow(
                    String(localized: "field_implied_vol"),
                    "\(formatDecimal(output.impliedVol * 100)) %"
                )
                // Scroll anchor for the screenshot automation.
                .accessibilityIdentifier("optionCard.model")
                ResultRow(String(localized: "field_delta"), formatDecimal(output.greeks.delta))
                ResultRow(
                    String(localized: "field_theta_day"),
                    formatMoney(pointsToMoney(output.greeks.thetaPerDay), currencyCode: currency)
                )
                ResultRow(
                    String(localized: "field_vega_point"),
                    formatMoney(pointsToMoney(output.greeks.vega / 100), currencyCode: currency)
                )
                ResultRow(String(localized: "field_breakeven_expiry"), formatStrike(output.breakeven))
            } header: {
                Text("section_option_model")
            } footer: {
                // Margined (MOEX) vs premium-style (Cboe) options settle
                // differently — the disclaimer must match.
                Text(option.marginBuy == nil
                    ? "option_model_footer_premium"
                    : "option_model_footer")
            }
        }
    }

    // MARK: What if

    @ViewBuilder
    private var whatIfSection: some View {
        if case .value = model.analysis {
            Section {
                DecimalField(
                    String(localized: "field_whatif_futures"),
                    text: Bindable(model).whatIfFuturesText,
                    prompt: String(localized: "option_placeholder_points"),
                    accessibilityID: "optionCard.whatIfFutures"
                )
                DecimalField(
                    String(localized: "field_whatif_vol"),
                    text: Bindable(model).whatIfVolText,
                    // The solved IV is what a blank field falls back to —
                    // show it, so the default is visible before typing.
                    prompt: impliedVolPlaceholder,
                    accessibilityID: "optionCard.whatIfVol"
                )
                DecimalField(
                    String(localized: "field_whatif_days"),
                    text: Bindable(model).whatIfDaysText,
                    prompt: "0",
                    accessibilityID: "optionCard.whatIfDays"
                )
                whatIfResult
            } header: {
                Text("section_what_if")
            } footer: {
                Text("option_whatif_footer")
            }
        }
    }

    @ViewBuilder
    private var whatIfResult: some View {
        switch model.whatIf {
        case .empty:
            EmptyView()
        case .invalid(let message):
            Text(message).font(.footnote).foregroundStyle(.red)
        case .value(let output):
            HStack {
                Text(output.remainingDays == 0
                    ? String(localized: "option_whatif_result_expiry")
                    : String(
                        format: String(localized: "option_whatif_result_days"),
                        output.remainingDays
                    ))
                Spacer()
                Text(formatSignedMoney(output.profitMoney))
                    .fontWeight(.semibold)
                    .foregroundStyle(output.profitMoney >= 0 ? Color.green : Color.red)
            }
        }
    }

    // MARK: Sizing

    private var sizingSection: some View {
        Section {
            depositRow
            RiskSelector(
                presets: LotCalcViewModel.presetRiskPercents,
                choice: Bindable(model).riskChoice,
                customText: Bindable(model).customRiskText
            )
            if model.direction == .short {
                DecimalField(
                    String(localized: "field_stop_premium"),
                    text: Bindable(model).stopPremiumText,
                    prompt: String(localized: "option_placeholder_points"),
                    accessibilityID: "optionCard.stopPremium"
                )
            }
            sizingResult
        } header: {
            Text("section_position_sizing")
        } footer: {
            Text("option_sizing_footer")
        }
    }

    @ViewBuilder
    private var depositRow: some View {
        let deposits = depositsModel?.deposits ?? []
        if deposits.isEmpty {
            Button {
                requestCreateDeposit()
            } label: {
                Label(String(localized: "action_add_deposit"), systemImage: "plus")
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityIdentifier("optionCard.addDeposit")
        } else {
            HStack {
                Text("section_deposit")
                Spacer()
                Menu {
                    ForEach(deposits) { deposit in
                        Button {
                            select(deposit)
                        } label: {
                            if deposit.id == selectedDepositID {
                                Label(depositLabel(deposit), systemImage: "checkmark")
                            } else {
                                Text(depositLabel(deposit))
                            }
                        }
                    }
                    Button {
                        requestCreateDeposit()
                    } label: {
                        Label(String(localized: "action_add_deposit"), systemImage: "plus")
                    }
                } label: {
                    HStack(spacing: 4) {
                        Text(selectedDeposit.map(depositLabel) ?? String(localized: "select_deposit_prompt"))
                            .lineLimit(1)
                        Image(systemName: "chevron.up.chevron.down")
                            .font(.caption2)
                    }
                }
                .accessibilityIdentifier("optionCard.deposit")
            }
        }
    }

    @ViewBuilder
    private var sizingResult: some View {
        switch model.sizing(depositBalance: selectedDeposit?.balance) {
        case .empty:
            EmptyView()
        case .invalid(let message):
            Text(message).font(.footnote).foregroundStyle(.red)
        case .value(let output):
            ResultRow(String(localized: "field_lots_count"), "\(output.result.recommendedLots)")
            ResultRow(
                String(localized: "field_total_risk"),
                formatMoney(output.result.totalRisk, currencyCode: currency)
            )
            ResultRow(
                String(localized: "field_initial_margin"),
                formatMoney(output.totalMargin, currencyCode: currency)
            )
            if output.result.limitedByMargin {
                Text("option_limited_by_margin")
                    .font(.footnote)
                    .foregroundStyle(.orange)
            }
        }
    }

    // MARK: Helpers

    /// The what-if volatility placeholder: the solved IV a blank field uses.
    private var impliedVolPlaceholder: String {
        guard case .value(let output) = model.analysis else { return "0" }
        return formatDecimal(output.impliedVol * 100)
    }

    private var isDepositLimitReached: Bool {
        !env.subscriptions.isSubscribed &&
        (depositsModel?.deposits.count ?? 0) >= SubscriptionLimit.depositsPerExchange
    }

    /// A Menu item can't host the `proGated` overlay, so the check runs in the action.
    private func requestCreateDeposit() {
        guard !isDepositLimitReached else {
            env.analytics.log(.paywallBlocked, [.feature: AnalyticsFeature.deposits.rawValue])
            showPaywall = true
            return
        }
        showCreateDeposit = true
    }

    private var selectedDeposit: DepositEntity? {
        let deposits = depositsModel?.deposits ?? []
        return deposits.first { $0.id == selectedDepositID } ?? deposits.first
    }

    private func depositLabel(_ deposit: DepositEntity) -> String {
        "\(deposit.name) · \(formatMoney(deposit.balance, currencyCode: deposit.currencyCode))"
    }

    private func select(_ deposit: DepositEntity) {
        selectedDepositID = deposit.id
    }

    private func pointsToMoney(_ points: Decimal) -> Decimal {
        points * (model.pointValue ?? 0)
    }

    private func formatSignedMoney(_ amount: Decimal) -> String {
        let formatted = formatMoney(abs(amount), currencyCode: currency)
        return amount < 0 ? "−\(formatted)" : "+\(formatted)"
    }

    private func createDeposit(name: String, exchange: ExchangeID, balance: String) -> Bool {
        guard let depositsModel,
              let created = depositsModel.addDeposit(
                name: name,
                exchange: exchange,
                balanceText: balance
              )
        else { return false }
        env.analytics.log(.depositCreated, [.exchange: exchange.rawValue])
        select(created)
        return true
    }

    // MARK: Setup & drafts

    private func setUp() {
        if depositsModel == nil {
            depositsModel = DepositsViewModel(
                store: env.deposits,
                exchangeFilter: exchange,
                assetClass: .options
            )
        }
        depositsModel?.reload()
        restoreDraft()
        // A futures price typed on the chain wins over the drafted one.
        let prefill = input.futuresPriceText.trimmingCharacters(in: .whitespaces)
        if !prefill.isEmpty {
            model.futuresPriceText = prefill
        }
        if selectedDepositID == nil {
            selectedDepositID = depositsModel?.deposits.first?.id
        }
    }

    @discardableResult
    private func restoreDraft() -> Bool {
        guard let entity = try? env.calcDrafts.draft(
            exchangeIDRaw: exchange.rawValue,
            symbol: option.symbol,
            kindRaw: CalcKind.option.rawValue
        ), let draft = try? JSONDecoder().decode(OptionCalcDraft.self, from: entity.payload)
        else { return false }
        model.apply(draft, keepingFuturesPrice: false)
        return true
    }

    private func persistDraft() {
        let draft = model.draft
        if draft.isEmpty {
            try? env.calcDrafts.delete(
                exchangeIDRaw: exchange.rawValue,
                symbol: option.symbol,
                kindRaw: CalcKind.option.rawValue
            )
        } else if let data = try? JSONEncoder().encode(draft) {
            try? env.calcDrafts.save(
                exchangeIDRaw: exchange.rawValue,
                symbol: option.symbol,
                kindRaw: CalcKind.option.rawValue,
                payload: data
            )
        }
    }
}
