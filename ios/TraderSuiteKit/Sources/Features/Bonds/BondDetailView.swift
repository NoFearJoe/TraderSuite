import SwiftUI
import Core
import ExchangeKit

/// The bond card: issue reference data on top, then the user types the quoted
/// price (percent of face) and the card computes everything offline from the
/// cached payment schedule — YTM, yield to offer, duration, after-tax result
/// vs a bank deposit, and how many bonds a budget buys.
struct BondDetailView: View {
    @Environment(AppEnvironment.self) private var env
    let detail: BondDetail
    @State private var model: BondDetailViewModel?

    var body: some View {
        Group {
            if let model {
                BondDetailForm(model: model)
            } else {
                ProgressView()
            }
        }
        .navigationTitle(detail.displayName)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            if let model {
                ToolbarItem(placement: .primaryAction) {
                    trackButton(model)
                }
            }
        }
        .trackScreen(.bondDetail)
        .task {
            if model == nil {
                let created = BondDetailViewModel(
                    detail: detail,
                    store: env.bonds,
                    portfolioStore: env.portfolios,
                    registry: env.registry
                )
                loadDraft(into: created)
                model = created
                await created.loadFlows()
            }
        }
        .onDisappear {
            if let model { saveDraft(model) }
        }
    }

    // MARK: Draft persistence (same mechanism as the futures calculators)

    private func loadDraft(into model: BondDetailViewModel) {
        guard let entity = try? env.calcDrafts.draft(
                exchangeIDRaw: detail.exchange.rawValue,
                symbol: detail.symbol,
                kindRaw: CalcKind.bond.rawValue),
              let draft = try? JSONDecoder().decode(BondCalcDraft.self, from: entity.payload)
        else { return }
        model.apply(draft)
    }

    private func saveDraft(_ model: BondDetailViewModel) {
        let draft = model.draft
        if draft.isEmpty {
            try? env.calcDrafts.delete(
                exchangeIDRaw: detail.exchange.rawValue,
                symbol: detail.symbol,
                kindRaw: CalcKind.bond.rawValue
            )
        } else if let data = try? JSONEncoder().encode(draft) {
            try? env.calcDrafts.save(
                exchangeIDRaw: detail.exchange.rawValue,
                symbol: detail.symbol,
                kindRaw: CalcKind.bond.rawValue,
                payload: data
            )
        }
    }

    /// Star toggle: track/untrack the bond right from the card. Adding past
    /// the free-tier cap is intercepted by the paywall.
    private func trackButton(_ model: BondDetailViewModel) -> some View {
        Button {
            let tracked = model.toggleTracked()
            env.analytics.log(tracked ? .instrumentAdded : .instrumentRemoved, [
                .exchange: detail.exchange.rawValue,
                .symbol: detail.symbol,
                .source: AnalyticsSource.bondCard.rawValue,
            ])
        } label: {
            Image(systemName: model.isTracked ? "star.fill" : "star")
        }
        .accessibilityLabel(Text(model.isTracked ? "bond_untrack" : "bond_track"))
        .accessibilityIdentifier("bond.track")
    }

}

private struct BondDetailForm: View {
    @Bindable var model: BondDetailViewModel

    var body: some View {
        let output = model.output()
        Form {
            if let error = model.errorMessage {
                Section { Text(error).foregroundStyle(.red).font(.footnote) }
            }

            referenceSection
            inputSection

            yieldSection(output)
            depositSection(output)
            reinvestSection(output)
            portfolioSection
        }
        .refreshable { await model.refresh() }
        .dismissKeyboardOnTap()
        #if os(macOS)
        .formStyle(.grouped)
        #endif
    }

    // MARK: Sections

    private var detail: BondDetail { model.detail }

    private var referenceSection: some View {
        Section("bond_section_reference") {
            ResultRow(
                String(localized: "bond_face_value"),
                formatMoney(detail.faceValue, currencyCode: detail.currencyCode)
            )
            if let coupon = detail.couponValue {
                ResultRow(
                    String(localized: "bond_coupon"),
                    couponText(coupon)
                )
            }
            if let period = detail.couponPeriodDays {
                ResultRow(
                    String(localized: "bond_coupon_period"),
                    String(format: String(localized: "bond_days_format"), period)
                )
            }
            if let next = detail.nextCouponDate {
                ResultRow(String(localized: "bond_next_coupon"), formatDate(next))
            }
            if let maturity = detail.maturityDate {
                ResultRow(String(localized: "bond_maturity"), formatDate(maturity))
            }
            if let offer = detail.offerDate {
                ResultRow(String(localized: "bond_offer"), formatDate(offer))
            }
            if let stars = BondReliability.stars(forListingLevel: detail.listingLevel) {
                HStack {
                    Text("bond_reliability")
                    Spacer()
                    ReliabilityStars(stars: stars)
                }
            }
        }
    }

    private var inputSection: some View {
        Section("bond_section_inputs") {
            Picker(String(localized: "bond_price_mode"), selection: $model.priceMode) {
                Text("bond_price_mode_money").tag(BondDetailViewModel.PriceInputMode.money)
                Text("bond_price_mode_percent").tag(BondDetailViewModel.PriceInputMode.percent)
            }
            .pickerStyle(.segmented)
            DecimalField(
                priceFieldTitle,
                text: $model.priceText,
                accessibilityID: "bond.price"
            )
            DecimalField(
                String(localized: "bond_commission_percent"),
                text: $model.commissionText,
                accessibilityID: "bond.commission"
            )
            DecimalField(
                String(localized: "bond_tax_percent"),
                text: $model.taxRateText,
                accessibilityID: "bond.tax"
            )
        }
    }

    private var priceFieldTitle: String {
        switch model.priceMode {
        case .money:
            return String(
                format: String(localized: "bond_price_money"),
                detail.currencyCode
            )
        case .percent:
            return String(localized: "bond_price_percent")
        }
    }

    @ViewBuilder
    private func yieldSection(_ output: BondDetailViewModel.Output?) -> some View {
        Section {
            if model.hasUndeterminedCoupons {
                Label {
                    Text("bond_floater_warning")
                } icon: {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(.orange)
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
            }
            if model.isLoadingFlows {
                HStack {
                    ProgressView()
                    Text("bond_schedule_loading").foregroundStyle(.secondary)
                }
            } else if let output {
                ResultRow(
                    String(localized: "bond_accrued"),
                    formatMoney(output.accrued, currencyCode: detail.currencyCode)
                )
                ResultRow(
                    String(localized: "bond_dirty_price"),
                    formatMoney(output.dirtyPrice, currencyCode: detail.currencyCode)
                )
                if let ytm = output.yieldToMaturity {
                    ResultRow(String(localized: "bond_ytm"), rate(ytm))
                }
                if let toOffer = output.yieldToOffer {
                    ResultRow(String(localized: "bond_yield_to_offer"), rate(toOffer))
                }
                if let current = output.currentYield {
                    ResultRow(String(localized: "bond_current_yield"), rate(current))
                }
                if let years = output.macaulayYears {
                    ResultRow(
                        String(localized: "bond_duration"),
                        String(format: String(localized: "bond_years_format"), formatDecimal(years))
                    )
                }
                if let change = output.priceChangePlus1pp {
                    ResultRow(
                        String(localized: "bond_price_change"),
                        formatMoney(change, currencyCode: detail.currencyCode)
                    )
                }
            } else {
                Text("bond_enter_price_hint")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        } header: {
            Text("bond_section_yield")
        } footer: {
            // Each market quotes yields in its own convention — say which one
            // the numbers follow when it differs from the app's default.
            if model.yieldCompounding == .semiannual {
                Text("bond_ytm_semiannual_note")
            }
        }
    }

    @ViewBuilder
    private func depositSection(_ output: BondDetailViewModel.Output?) -> some View {
        Section {
            depositRows(output)
        } header: {
            Text("bond_section_deposit")
        } footer: {
            // The tax model is simplified on purpose — say so where the
            // numbers are shown.
            Text("bond_tax_disclaimer")
        }
    }

    @ViewBuilder
    private func depositRows(_ output: BondDetailViewModel.Output?) -> some View {
        Group {
            DecimalField(
                String(localized: "bond_deposit_rate"),
                text: $model.depositRateText,
                accessibilityID: "bond.depositRate"
            )
            if let output {
                if let tax = output.taxAmount {
                    ResultRow(
                        String(localized: "bond_tax_amount"),
                        formatMoney(tax, currencyCode: detail.currencyCode)
                    )
                }
                if let net = output.netAnnualYield {
                    ResultRow(String(localized: "bond_net_yield"), rate(net))
                }
                if let advantage = output.advantageOverDeposit {
                    HStack {
                        Text("bond_advantage")
                        Spacer()
                        Text(signedRate(advantage))
                            .foregroundStyle(advantage >= 0 ? Color.green : Color.red)
                    }
                }
            }
        }
    }

    /// The bond's position in one of the portfolios — the picker chooses
    /// which, the field edits that portfolio's quantity.
    private var portfolioSection: some View {
        Section {
            if model.portfolios.count > 1 {
                // A Menu, not a Picker: a Picker row next to text fields loses
                // plain taps to the gesture system (only long presses land).
                Menu {
                    ForEach(model.portfolios, id: \.id) { portfolio in
                        Button {
                            model.selectedPortfolioID = portfolio.id
                        } label: {
                            if portfolio.id == model.selectedPortfolioID {
                                Label(portfolio.name, systemImage: "checkmark")
                            } else {
                                Text(portfolio.name)
                            }
                        }
                    }
                } label: {
                    HStack {
                        Text("bond_portfolio_picker")
                            .foregroundStyle(.primary)
                        Spacer()
                        Text(model.portfolios.first { $0.id == model.selectedPortfolioID }?.name ?? "")
                            .foregroundStyle(.secondary)
                        Image(systemName: "chevron.up.chevron.down")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                    .contentShape(Rectangle())
                }
                .accessibilityIdentifier("bond.portfolioPicker")
            }
            DecimalField(
                String(localized: "bond_portfolio_quantity"),
                text: Binding(
                    get: { model.portfolioQuantityText },
                    set: { model.setPortfolioQuantity($0) }
                ),
                accessibilityID: "bond.portfolioQuantity"
            )
        } header: {
            Text("bond_section_portfolio")
        } footer: {
            Text("bond_portfolio_footer")
        }
    }

    /// Coupon reinvestment INTO THIS BOND, simulated over its real schedule.
    @ViewBuilder
    private func reinvestSection(_ output: BondDetailViewModel.Output?) -> some View {
        Section {
            DecimalField(
                String(localized: "bond_reinvest_quantity"),
                text: $model.reinvestQuantityText,
                accessibilityID: "bond.reinvestQuantity"
            )
            // A typed quantity that produces nothing needs an explanation:
            // either the price above is missing or the quantity is invalid.
            if !model.reinvestQuantityText.trimmingCharacters(in: .whitespaces).isEmpty,
               output?.reinvestment == nil {
                Text(output == nil
                    ? "bond_reinvest_error_price"
                    : "bond_reinvest_error_quantity")
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .accessibilityIdentifier("bond.reinvestError")
            }
            if let result = output?.reinvestment {
                ResultRow(
                    String(localized: "bond_reinvest_investment"),
                    formatMoney(result.initialInvestment, currencyCode: detail.currencyCode)
                )
                ResultRow(
                    String(localized: "bond_reinvest_final"),
                    formatMoney(result.finalCapital, currencyCode: detail.currencyCode)
                )
                ResultRow(
                    String(localized: "bond_reinvest_quantity_final"),
                    String(
                        format: String(localized: "bond_reinvest_quantity_change"),
                        result.finalQuantity, result.purchasedQuantity
                    )
                )
                ResultRow(String(localized: "bond_reinvest_yield"), rate(result.effectiveAnnualYield))
                ResultRow(
                    String(localized: "bond_reinvest_idle"),
                    formatMoney(
                        result.finalCapitalWithoutReinvestment,
                        currencyCode: detail.currencyCode
                    )
                )
            }
        } header: {
            Text("bond_section_reinvest")
        } footer: {
            // The constant-price assumption must be visible next to the numbers.
            Text("bond_reinvest_assumption")
        }
    }

    // MARK: Formatting

    /// A yield fraction for display: 0.15386... -> "15,39 %".
    private func rate(_ fraction: Decimal) -> String {
        "\(formatDecimal(fraction * 100)) %"
    }

    private func signedRate(_ fraction: Decimal) -> String {
        let formatted = rate(abs(fraction))
        return fraction >= 0 ? "+\(formatted)" : "−\(formatted)"
    }

    private func couponText(_ coupon: Decimal) -> String {
        let money = formatMoney(coupon, currencyCode: detail.currencyCode)
        if let percent = detail.couponPercent {
            return "\(money) (\(formatDecimal(percent)) %)"
        }
        return money
    }
}
