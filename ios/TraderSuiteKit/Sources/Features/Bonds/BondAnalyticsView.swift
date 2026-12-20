import SwiftUI
import Charts
import Core
import ExchangeKit
import Persistence

// The portfolio analytics screen and the purchase preview (web 2026-12-06, iOS 2026-12-20; PAID).
// A port of the web's `BondAnalytics.tsx` / `PurchasePreview.tsx`; the math is `BondAnalytics.swift`.

@MainActor private let analyticsNumberFormatter: NumberFormatter = {
    let f = NumberFormatter()
    f.numberStyle = .decimal
    f.minimumFractionDigits = 0
    f.maximumFractionDigits = 2
    f.groupingSeparator = " "
    return f
}()

/// A model fraction as a percent: 0.1538 -> "15,38 %"; "—" when unknown.
@MainActor
func analyticsPercent(_ fraction: Double?) -> String {
    guard let fraction, fraction.isFinite else { return "—" }
    let rounded = (fraction * 10_000).rounded() / 100
    return "\(analyticsNumberFormatter.string(from: NSNumber(value: rounded)) ?? "\(rounded)") %"
}

/// Years with one decimal: 2.46 -> "2,5"; "—" when unknown.
@MainActor
func analyticsYears(_ value: Double?) -> String {
    guard let value, value.isFinite else { return "—" }
    return analyticsNumberFormatter.string(from: NSNumber(value: (value * 10).rounded() / 10)) ?? "\(value)"
}

@MainActor
func analyticsCategoryLabel(_ key: String) -> String {
    switch key {
    case BondCategory.government.rawValue: return L("web_analytics_category_government")
    case BondCategory.regional.rawValue: return L("web_analytics_category_regional")
    case BondCategory.corporate.rawValue: return L("web_analytics_category_corporate")
    default: return L("web_analytics_category_unknown")
    }
}

@MainActor
func analyticsCouponLabel(_ key: String) -> String {
    switch key {
    case "floating": return L("web_analytics_coupon_floating")
    case "fixed": return L("web_analytics_coupon_fixed")
    default: return L("web_analytics_coupon_unknown")
    }
}

extension TaxAccount {
    var titleKey: String {
        switch self {
        case .brokerage: return "web_analytics_tax_account_brokerage"
        case .iisA: return "web_analytics_tax_account_iis_a"
        case .iisB: return "web_analytics_tax_account_iis_b"
        case .iis3: return "web_analytics_tax_account_iis_3"
        }
    }

    /// ИИС-Б and ИИС-3 exempt the income when the account's terms are met (assumed, as on the web).
    var isExempt: Bool { self == .iisB || self == .iis3 }
}

/// A label + trailing value row with an optional caption under the value.
private struct AnalyticsRow: View {
    let title: String
    let value: String
    var caption: String?
    var valueColor: Color = .primary

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(title)
            Spacer()
            VStack(alignment: .trailing, spacing: 2) {
                Text(value).monospacedDigit().foregroundStyle(valueColor)
                if let caption {
                    Text(caption).font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
    }
}

private struct WarningText: View {
    let text: String
    var body: some View {
        Label(text, systemImage: "exclamationmark.triangle.fill")
            .font(.footnote)
            .foregroundStyle(.orange)
    }
}

struct BondAnalyticsView: View {
    @Environment(AppEnvironment.self) private var env
    @State var model: BondAnalyticsViewModel
    @State private var goalText = ""

    private var currency: String { model.exchange.currencyCode }

    var body: some View {
        let report = model.report()
        Form {
            if let error = model.errorMessage {
                Section { Text(error).foregroundStyle(.red).font(.footnote) }
            }
            if !model.isLoaded {
                Section { ProgressView().frame(maxWidth: .infinity) }
            } else if report.metrics.isEmpty {
                Section {
                    ContentUnavailableView {
                        Label(L("web_analytics_empty_title"), systemImage: "chart.pie")
                    } description: {
                        Text(L("web_analytics_empty_description"))
                    }
                }
                if !report.missing.isEmpty { missingSection(report) }
            } else {
                if !report.missing.isEmpty { missingSection(report) }
                summarySection(report)
                structureSection(report)
                issuersSection(report)
                redemptionsSection(report)
                riskMapSection(report)
                ratesSection(report)
                defaultSection(report)
                goalSection(report)
                taxSection(report)
            }
        }
        #if os(macOS)
        .formStyle(.grouped)
        #endif
        .dismissKeyboardOnTap()
        .navigationTitle(Text(L("web_analytics_title")))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .task {
            goalText = model.settings.goalText
            await model.load()
        }
        .refreshable { await model.load() }
    }

    private func missingSection(_ report: AnalyticsReport) -> some View {
        Section {
            WarningText(text: String(format: L("web_analytics_missing"), report.missing.joined(separator: ", ")))
        }
    }

    // MARK: Summary

    private func summarySection(_ report: AnalyticsReport) -> some View {
        let s = report.summary
        let unpriced = report.metrics.filter { $0.priceSource != .market }.count
        var shares: [String] = []
        if s.floatingShare > 0 { shares.append(String(format: L("web_analytics_share_floating"), analyticsPercent(s.floatingShare))) }
        if s.offerShare > 0 { shares.append(String(format: L("web_analytics_share_offer"), analyticsPercent(s.offerShare))) }
        if s.amortizingShare > 0 { shares.append(String(format: L("web_analytics_share_amortizing"), analyticsPercent(s.amortizingShare))) }
        return Section {
            AnalyticsRow(title: L("web_analytics_value"), value: formatMoney(s.value, currencyCode: currency),
                         caption: unpriced > 0 ? String(format: L("web_analytics_value_unpriced"), unpriced) : Lp("web_analytics_bonds_count", s.positionCount))
            if let cost = s.cost {
                AnalyticsRow(title: L("web_analytics_cost"), value: formatMoney(cost, currencyCode: currency),
                             caption: s.unrealizedGain.map { String(format: L("web_analytics_gain"), formatSignedMoney($0, currencyCode: currency)) })
            }
            AnalyticsRow(title: L("web_analytics_yield"), value: "≈ \(analyticsPercent(s.yield))", caption: L("web_analytics_yield_sub"))
            AnalyticsRow(title: L("web_analytics_current_yield"), value: analyticsPercent(s.currentYield), caption: L("web_analytics_current_yield_sub"))
            AnalyticsRow(title: L("web_analytics_duration"), value: String(format: L("web_analytics_years"), analyticsYears(s.macaulayYears)),
                         caption: s.modifiedDuration.map { String(format: L("web_analytics_modified_duration"), analyticsYears($0)) })
            AnalyticsRow(title: L("web_analytics_term"), value: String(format: L("web_analytics_years"), analyticsYears(s.yearsToRedemption)))
            if !shares.isEmpty {
                Text(shares.joined(separator: " · ")).font(.footnote).foregroundStyle(.secondary)
            }
        } footer: {
            Text(L("web_analytics_summary_footer"))
        }
    }

    // MARK: Structure

    private func structureSection(_ report: AnalyticsReport) -> some View {
        Section(L("web_analytics_structure")) {
            breakdown(L("web_analytics_by_category"), report.categories, label: analyticsCategoryLabel)
            if report.currencies.count > 1 {
                breakdown(L("web_analytics_by_currency"), report.currencies, label: { $0 })
            }
            breakdown(L("web_analytics_by_coupon"), report.couponTypes, label: analyticsCouponLabel)
        }
    }

    private func breakdown(_ title: String, _ slices: [BreakdownSlice], label: @escaping (String) -> String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.subheadline.weight(.semibold))
            ForEach(slices, id: \.key) { slice in
                HStack {
                    Text(label(slice.key))
                    Spacer()
                    Text(analyticsPercent(slice.share)).monospacedDigit().foregroundStyle(.secondary)
                }
                .font(.subheadline)
                ProgressView(value: min(max(slice.share, 0), 1))
            }
        }
        .padding(.vertical, 4)
    }

    // MARK: Issuers

    private func issuersSection(_ report: AnalyticsReport) -> some View {
        let c = report.concentration
        return Section {
            AnalyticsRow(title: L("web_analytics_issuer_count"), value: "\(c.issuers.count)")
            AnalyticsRow(title: L("web_analytics_top_issuer"), value: analyticsPercent(c.topShare))
            AnalyticsRow(title: L("web_analytics_top5"), value: analyticsPercent(c.top5Share))
            AnalyticsRow(title: L("web_analytics_effective"), value: analyticsYears(c.effectiveIssuers), caption: L("web_analytics_effective_sub"))
            ForEach(c.overweight, id: \.self) { key in
                if let slice = c.issuers.first(where: { $0.key == key }) {
                    WarningText(text: String(format: L("web_analytics_overweight"), slice.label, analyticsPercent(slice.share)))
                }
            }
            ForEach(c.issuers.prefix(10), id: \.key) { slice in
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(slice.label.isEmpty ? slice.symbols.joined(separator: ", ") : slice.label)
                        if slice.isGovernment {
                            Text(L("web_analytics_category_government")).font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                    Spacer()
                    Text(analyticsPercent(slice.share)).monospacedDigit()
                        .foregroundStyle(c.overweight.contains(slice.key) ? Color.orange : .primary)
                }
            }
        } header: {
            Text(L("web_analytics_issuers"))
        } footer: {
            Text(String(format: L("web_analytics_issuers_footer"), analyticsPercent(c.warnAbove)))
        }
    }

    // MARK: Redemptions

    @ViewBuilder
    private func redemptionsSection(_ report: AnalyticsReport) -> some View {
        if !report.redemptions.isEmpty {
            Section {
                Chart(report.redemptions, id: \.year) { item in
                    BarMark(x: .value("year", String(item.year)), y: .value("amount", NSDecimalNumber(decimal: item.amount).doubleValue))
                }
                .frame(height: 160)
                ForEach(report.redemptions, id: \.year) { item in
                    AnalyticsRow(title: String(item.year), value: formatMoney(item.amount, currencyCode: currency),
                                 caption: item.names.joined(separator: ", "))
                }
            } header: {
                Text(L("web_analytics_redemptions"))
            } footer: {
                Text(L("web_analytics_redemptions_footer"))
            }
        }
    }

    // MARK: Risk map

    @ViewBuilder
    private func riskMapSection(_ report: AnalyticsReport) -> some View {
        if !report.riskPoints.isEmpty {
            let curve = model.curve
            let maxYears = (report.riskPoints.map(\.years).max() ?? 1) + 0.5
            Section {
                Chart {
                    if let curve, report.riskPoints.contains(where: { $0.spreadBp != nil }) {
                        ForEach(curve.points.filter { $0.years <= maxYears }, id: \.years) { point in
                            LineMark(x: .value("years", point.years), y: .value("yield", point.yieldPercent), series: .value("s", "curve"))
                                .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 3]))
                                .foregroundStyle(.secondary)
                        }
                    }
                    ForEach(report.riskPoints, id: \.symbol) { point in
                        PointMark(x: .value("years", point.years), y: .value("yield", point.yieldPercent))
                            .symbolSize(40 + point.share * 600)
                            .foregroundStyle(point.isEstimated ? Color.orange : Color.accentColor)
                    }
                }
                .chartXAxisLabel(L("web_analytics_axis_duration"))
                .chartYAxisLabel(L("web_analytics_yield") + ", %")
                .frame(height: 220)
                ForEach(report.riskPoints, id: \.symbol) { point in
                    AnalyticsRow(
                        title: point.name,
                        value: "≈ \(analyticsPercent(point.yieldPercent / 100))",
                        caption: [String(format: L("web_analytics_years"), analyticsYears(point.years)),
                                  point.spreadBp.map { String(format: L("web_analytics_spread"), "\($0)") }]
                            .compactMap { $0 }.joined(separator: " · ")
                    )
                }
            } header: {
                Text(L("web_analytics_risk_map"))
            } footer: {
                if let curve, report.riskPoints.contains(where: { $0.spreadBp != nil }) {
                    Text(String(format: L("web_analytics_risk_map_footer_curve"), curve.date ?? "—"))
                } else {
                    Text(L("web_analytics_risk_map_footer"))
                }
            }
        }
    }

    // MARK: Scenarios

    private func ratesSection(_ report: AnalyticsReport) -> some View {
        Section {
            HStack {
                Text(L("web_analytics_rates_move")).font(.footnote).foregroundStyle(.secondary)
                Spacer()
                Text(L("web_analytics_rates_change")).font(.footnote).foregroundStyle(.secondary)
            }
            ForEach(report.rateShock, id: \.shiftBp) { row in
                let shift = Double(row.shiftBp) / 100
                AnalyticsRow(
                    title: String(format: L("web_analytics_rates_shift"), (shift > 0 ? "+" : "") + analyticsYears(shift)),
                    value: formatSignedMoney(row.change, currencyCode: currency),
                    caption: analyticsPercent(row.changeShare),
                    valueColor: profitColor(row.change)
                )
            }
        } header: {
            Text(L("web_analytics_scenarios") + " · " + L("web_analytics_rates_title"))
        } footer: {
            Text(L("web_analytics_rates_footer"))
        }
    }

    @ViewBuilder
    private func defaultSection(_ report: AnalyticsReport) -> some View {
        if let scenario = model.defaultScenario(report) {
            Section {
                Picker(L("web_analytics_default_issuer"), selection: Binding(
                    get: { model.scenarioIssuer(report) ?? "" },
                    set: { model.defaultIssuer = $0 }
                )) {
                    ForEach(report.concentration.issuers, id: \.key) { slice in
                        Text(slice.label.isEmpty ? slice.symbols.joined(separator: ", ") : slice.label).tag(slice.key)
                    }
                }
                Picker(L("web_analytics_default_recovery"), selection: $model.recovery) {
                    ForEach(BondAnalyticsConstants.recoveryPresets, id: \.self) { value in
                        Text(String(format: L("web_analytics_default_recovery_option"), analyticsPercent(value))).tag(value)
                    }
                }
                AnalyticsRow(title: L("web_analytics_default_exposure"), value: formatMoney(scenario.exposure, currencyCode: currency),
                             caption: analyticsPercent(scenario.exposureShare))
                AnalyticsRow(title: L("web_analytics_default_loss"), value: formatMoney(scenario.loss, currencyCode: currency),
                             caption: String(format: L("web_analytics_default_loss_sub"), analyticsPercent(scenario.lossShare)),
                             valueColor: scenario.loss > 0 ? .red : .primary)
                AnalyticsRow(title: L("web_analytics_default_payments"), value: formatMoney(scenario.paymentsAfter, currencyCode: currency),
                             caption: String(format: L("web_analytics_default_payments_sub"), formatMoney(scenario.paymentsBefore, currencyCode: currency)))
            } header: {
                Text(L("web_analytics_default_title"))
            } footer: {
                Text(L("web_analytics_default_footer"))
            }
        }
    }

    // MARK: Income goal

    private func goalSection(_ report: AnalyticsReport) -> some View {
        Section {
            HStack {
                Text(String(format: L("web_analytics_goal_field"), currency))
                Spacer()
                TextField("0", text: $goalText)
                    .multilineTextAlignment(.trailing)
                    #if os(iOS)
                    .keyboardType(.decimalPad)
                    #endif
                    .onChange(of: goalText) { _, value in model.updateSettings { $0.goalText = value } }
                    .accessibilityIdentifier("analytics.goal")
            }
            if let goal = model.incomeGoal(report) {
                AnalyticsRow(title: L("web_analytics_goal_average"), value: formatMoney(goal.averageMonthly, currencyCode: currency),
                             caption: String(format: L("web_analytics_goal_progress"), analyticsPercent(goal.progress)))
                ProgressView(value: min(max(goal.progress, 0), 1))
                if goal.shortfall > 0 {
                    AnalyticsRow(title: L("web_analytics_goal_shortfall"), value: formatMoney(goal.shortfall, currencyCode: currency))
                }
                if let capital = goal.extraCapital, capital > 0 {
                    AnalyticsRow(title: L("web_analytics_goal_capital"), value: formatMoney(capital, currencyCode: currency),
                                 caption: String(format: L("web_analytics_goal_capital_sub"), analyticsPercent(report.summary.currentYield)))
                }
                AnalyticsRow(title: L("web_analytics_goal_months_below"), value: "\(goal.monthsBelowGoal)")
                Chart(goal.months, id: \.month) { month in
                    BarMark(x: .value("month", month.month.description), y: .value("income", NSDecimalNumber(decimal: month.income).doubleValue))
                        .foregroundStyle(month.meetsGoal ? Color.green : (month.isEstimated ? Color.orange : Color.accentColor))
                    RuleMark(y: .value("goal", NSDecimalNumber(decimal: goal.target).doubleValue))
                        .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 3]))
                        .foregroundStyle(.secondary)
                }
                .chartXAxis(.hidden)
                .frame(height: 140)
            }
        } header: {
            Text(L("web_analytics_goal_title"))
        } footer: {
            Text(L("web_analytics_goal_footer"))
        }
    }

    // MARK: Taxes

    private func taxSection(_ report: AnalyticsReport) -> some View {
        let tax = model.tax(report)
        let exempt = model.settings.account.isExempt
        return Section {
            Picker(L("web_analytics_tax_account"), selection: Binding(
                get: { model.settings.account },
                set: { value in model.updateSettings { $0.account = value } }
            )) {
                ForEach(TaxAccount.allCases, id: \.self) { Text(L($0.titleKey)).tag($0) }
            }
            if exempt {
                Text(L("web_analytics_tax_exempt_hint")).font(.footnote).foregroundStyle(.secondary)
            } else {
                Picker(L("web_analytics_tax_rate"), selection: Binding(
                    get: { model.settings.rate },
                    set: { value in model.updateSettings { $0.rate = value } }
                )) {
                    Text("13 %").tag("0.13")
                    Text("15 %").tag("0.15")
                }
                .pickerStyle(.segmented)
                Text(L("web_analytics_tax_rate_hint")).font(.footnote).foregroundStyle(.secondary)
            }
            AnalyticsRow(title: L("web_analytics_tax_coupons"), value: formatMoney(tax.coupons, currencyCode: currency),
                         caption: tax.couponTax > 0 ? String(format: L("web_analytics_tax_amount"), formatMoney(tax.couponTax, currencyCode: currency)) : L("web_analytics_tax_free"))
            AnalyticsRow(title: L("web_analytics_tax_price_result"), value: formatSignedMoney(tax.priceResult, currencyCode: currency),
                         caption: priceTaxCaption(tax))
            AnalyticsRow(title: L("web_analytics_tax_total"), value: formatMoney(tax.totalTax, currencyCode: currency))
            AnalyticsRow(title: L("web_analytics_tax_net_income"), value: formatMoney(tax.netIncome, currencyCode: currency),
                         caption: String(format: L("web_analytics_tax_gross"), formatMoney(tax.grossIncome, currencyCode: currency)))
            AnalyticsRow(title: L("web_analytics_tax_net_yield"), value: "≈ \(analyticsPercent(tax.netYield))",
                         caption: String(format: L("web_analytics_tax_net_yield_sub"), analyticsPercent(report.summary.yield)))
            if tax.ldvSaving > 0 {
                AnalyticsRow(title: L("web_analytics_tax_ldv_saving"), value: formatMoney(tax.ldvSaving, currencyCode: currency))
            }
            ForEach(tax.positions, id: \.symbol) { position in
                taxPositionRow(position, report: report)
            }
        } header: {
            Text(L("web_analytics_tax_title"))
        } footer: {
            Text(L("web_analytics_tax_footer"))
        }
    }

    private func priceTaxCaption(_ tax: PortfolioTaxResult) -> String {
        if tax.priceTax > 0 { return String(format: L("web_analytics_tax_amount"), formatMoney(tax.priceTax, currencyCode: currency)) }
        if tax.priceTax < 0 { return String(format: L("web_analytics_tax_offset"), formatMoney(-tax.priceTax, currencyCode: currency)) }
        return L("web_analytics_tax_free")
    }

    @ViewBuilder
    private func taxPositionRow(_ tax: PositionTax, report: AnalyticsReport) -> some View {
        let name = report.metrics.first { $0.position.symbol == tax.symbol }?.position.name ?? tax.symbol
        let entity = model.base.positions.first { $0.symbol == tax.symbol }
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(name).font(.subheadline.weight(.semibold))
                Spacer()
                Text(formatSignedMoney(tax.priceResult, currencyCode: currency)).font(.subheadline).monospacedDigit()
            }
            if let entity, model.canEditPositions {
                DatePicker(L("web_analytics_tax_bought"), selection: Binding(
                    get: { model.purchaseDate(entity) },
                    set: { model.setPurchaseDate(entity, $0) }
                ), in: ...Date.now, displayedComponents: .date)
                .font(.footnote)
            } else if let entity {
                Text("\(L("web_analytics_tax_bought")): \(formatDate(model.purchaseDate(entity)))")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            Text("\(L("web_analytics_tax_ldv_from")) \(formatDate(tax.ldvDate))\(tax.ldvApplies ? " · " + L("web_analytics_tax_ldv_yes") : "")")
                .font(.footnote).foregroundStyle(tax.ldvApplies ? Color.green : .secondary)
            if tax.costIsAssumed {
                Text(L("web_analytics_tax_cost_assumed")).font(.footnote).foregroundStyle(.orange)
            }
        }
        .padding(.vertical, 2)
    }
}

/// The add screen's preview: the portfolio before and after this purchase (PAID — the caller gates it).
struct PurchasePreviewSection: View {
    let model: PurchasePreviewModel
    let quantityText: String
    let priceText: String

    var body: some View {
        if model.isLoading {
            Section { ProgressView().frame(maxWidth: .infinity) }
        } else if let impact = model.impact(quantityText: quantityText, priceText: priceText) {
            let before = impact.before
            Section {
                row(L("web_preview_bond_yield"), nil, "≈ \(analyticsPercent(impact.candidateYield))")
                row(L("web_analytics_yield"), before.map { "≈ \(analyticsPercent($0.yield))" }, "≈ \(analyticsPercent(impact.after.yield))")
                row(L("web_analytics_duration"), before.map { analyticsYears($0.macaulayYears) },
                    String(format: L("web_analytics_years"), analyticsYears(impact.after.macaulayYears)))
                row(L("web_analytics_current_yield"), before.map { analyticsPercent($0.currentYield) }, analyticsPercent(impact.after.currentYield))
                row(L("web_preview_issuer_share"), nil, analyticsPercent(impact.issuerShareAfter))
                if before != nil {
                    row(L("web_analytics_top_issuer"), analyticsPercent(impact.topIssuerShareBefore), analyticsPercent(impact.topIssuerShareAfter))
                }
                if impact.issuerOverweight {
                    WarningText(text: String(format: L("web_preview_overweight"), analyticsPercent(impact.issuerShareAfter)))
                }
            } header: {
                Text(L(before == nil ? "web_preview_title_first" : "web_preview_title"))
            }
            .accessibilityIdentifier("portfolio.add.preview")
        }
    }

    private func row(_ title: String, _ from: String?, _ to: String) -> some View {
        AnalyticsRow(title: title, value: from.map { $0 != to ? "\($0) → \(to)" : to } ?? to)
    }
}
