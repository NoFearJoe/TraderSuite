import SwiftUI
import Core
import Persistence

/// A pluralized localized string (`.stringsdict`): "3 сделки".
func Lp(_ key: String, _ count: Int) -> String {
    String.localizedStringWithFormat(L(key), count)
}

/// A reward/risk ratio as "1 : 2,5".
@MainActor
func formatRewardToRisk(_ ratio: Decimal) -> String {
    "1 : \(formatDecimal(ratio.rounded(scale: 2)))"
}

/// The journal's summary (web 2026-11-23, iOS 2026-12-20): how the deposit's trades went over a
/// period — results, win rate, average win and loss, reward/risk made beside the one planned, "plan
/// achieved", and the contracts and trades that stand out.
struct JournalSummarySections: View {
    let summary: JournalSummary
    @Binding var period: JournalPeriod
    let currency: String

    private var whole: Bool { period.kind == .all }
    private var has: Bool { summary.closedCount > 0 }

    var body: some View {
        Section {
            JournalPeriodControl(period: $period)
                .listRowSeparator(.hidden)
            stat(L("web_journal_summary_completed"), "\(summary.closedCount)", sub: [
                whole ? String(format: L("web_journal_summary_total"), summary.total, summary.openCount, summary.plannedCount) : nil,
                summary.partialCount > 0 ? Lp("web_journal_summary_partial", summary.partialCount) : nil,
            ], id: "journal.summary.count")
            stat(L("field_total_result"), has ? signed(summary.totalProfit) : "—", tone: has ? profitColor(summary.totalProfit) : nil, sub: [
                summary.profitPercent.map { String(format: L("web_planning_share_of_deposit"), signedPercent($0)) },
                summary.averageR.map { String(format: L("web_journal_summary_average_r"), r($0)) },
            ], id: "journal.summary.result")
            stat(L("field_winrate"), summary.winRatePercent.map { "\(formatDecimal($0.rounded(scale: 0))) %" } ?? "—", sub: [
                has ? String(format: L("web_journal_summary_wins"), summary.winCount, summary.closedCount) : nil,
            ])
            stat(L("web_journal_summary_average_win"), summary.averageWin.map(signed) ?? "—", tone: summary.averageWin == nil ? nil : .green)
            stat(L("web_journal_summary_average_loss"), summary.averageLoss.map(signed) ?? "—", tone: summary.averageLoss == nil ? nil : .red)
            stat(L("web_field_reward_to_risk"), summary.actualRewardToRisk.map(formatRewardToRisk) ?? "—", sub: [
                summary.plannedRewardToRisk.map { String(format: L("web_journal_summary_planned_rr"), formatRewardToRisk($0)) },
            ], id: "journal.summary.rr")
            if let plan = summary.plan {
                planRow(plan)
            }
        } header: {
            Text(L("web_planning_totals"))
        } footer: {
            Text(has ? String(localized: "journal_commission_note")
                     : L(whole ? "web_journal_summary_empty" : "web_journal_summary_period_empty"))
        }
        if has || summary.popular != nil {
            Section {
                family(L("web_journal_summary_popular"), summary.popular) { Lp("web_deposit_trades", $0.count) }
                    .accessibilityIdentifier("journal.summary.popular")
                family(L("web_journal_summary_most_profitable"), summary.mostProfitable, tone: .green) { signed($0.profit) }
                family(L("web_journal_summary_least_profitable"), summary.leastProfitable, tone: .red) { signed($0.profit) }
                trade(L("web_journal_summary_best"), summary.best, tone: .green)
                trade(L("web_journal_summary_worst"), summary.worst, tone: .red)
            }
        }
    }

    private func signed(_ value: Decimal) -> String { formatSignedMoney(value, currencyCode: currency) }

    private func signedPercent(_ value: Decimal) -> String { "\(formatSignedDecimal(value.rounded(scale: 2))) %" }

    private func r(_ value: Decimal) -> String { "\(formatSignedDecimal(value.rounded(scale: 2))) R" }

    private func stat(_ title: String, _ value: String, tone: Color? = nil, sub: [String?] = [], id: String? = nil) -> some View {
        let lines = sub.compactMap { $0 }
        return VStack(alignment: .leading, spacing: 2) {
            HStack {
                Text(title)
                Spacer()
                Text(value)
                    .fontWeight(.semibold)
                    .foregroundStyle(tone ?? .primary)
            }
            ForEach(lines, id: \.self) { line in
                Text(line).font(.footnote).foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(id ?? title)
    }

    /// "Plan achieved": the average R made over the average R planned, as two bars.
    private func planRow(_ plan: JournalPlanFigures) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(L("web_journal_summary_plan"))
                Spacer()
                Text("\(formatDecimal(plan.percent.rounded(scale: 0))) %")
                    .fontWeight(.semibold)
                    .foregroundStyle(plan.percent >= 100 ? .green : plan.actualR < 0 ? .red : .primary)
            }
            PlanBars(planned: plan.plannedR, actual: plan.actualR)
            Text(Lp("web_journal_summary_plan_note", plan.count))
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
        .accessibilityIdentifier("journal.summary.plan")
    }

    @ViewBuilder
    private func family(_ title: String, _ family: JournalFamily?, tone: Color? = nil, sub: (JournalFamily) -> String) -> some View {
        HStack {
            Text(title)
            Spacer()
            if let family {
                VStack(alignment: .trailing, spacing: 2) {
                    Text(InstrumentArtwork.displayName(forFamily: family.family)).fontWeight(.semibold)
                    Text(sub(family)).font(.footnote).foregroundStyle(tone ?? .secondary)
                }
            } else {
                Text("—").foregroundStyle(.secondary)
            }
        }
    }

    @ViewBuilder
    private func trade(_ title: String, _ result: TradeResult?, tone: Color) -> some View {
        HStack(alignment: .top) {
            Text(title)
            Spacer()
            if let result {
                let trade = result.trade
                VStack(alignment: .trailing, spacing: 2) {
                    Text("\(trade.symbol) · \(L(trade.tradeDirection == .long ? "trade_direction_buy" : "trade_direction_sell")) \(String(format: L("web_journal_summary_from"), formatPrice(trade.entryPrice, tick: trade.tick)))")
                        .font(.subheadline.weight(.semibold))
                        .multilineTextAlignment(.trailing)
                    Text([
                        signed(result.profit),
                        result.partial ? String(format: L("web_trade_closed_part"), result.lots, trade.lots) : nil,
                        result.closedAt.map(formatDate),
                    ].compactMap { $0 }.joined(separator: " · "))
                    .font(.footnote)
                    .foregroundStyle(tone)
                    .multilineTextAlignment(.trailing)
                }
            } else {
                Text("—").foregroundStyle(.secondary)
            }
        }
    }
}

/// The planned and the actual average R as two horizontal bars on one scale.
private struct PlanBars: View {
    let planned: Decimal
    let actual: Decimal

    var body: some View {
        let top = max(abs(planned), abs(actual), 0.0001)
        VStack(alignment: .leading, spacing: 6) {
            bar(L("web_journal_summary_planned"), planned, of: top, tint: .secondary)
            bar(L("web_journal_summary_actual"), actual, of: top, tint: actual < 0 ? .red : .green)
        }
    }

    private func bar(_ title: String, _ value: Decimal, of top: Decimal, tint: Color) -> some View {
        HStack(spacing: 8) {
            Text(title).font(.caption).foregroundStyle(.secondary).frame(width: 44, alignment: .leading)
            GeometryReader { proxy in
                let share = CGFloat(NSDecimalNumber(decimal: abs(value) / top).doubleValue)
                Capsule().fill(tint.opacity(0.7)).frame(width: max(4, proxy.size.width * share))
            }
            .frame(height: 8)
            Text("\(formatSignedDecimal(value.rounded(scale: 2))) R").font(.caption.monospacedDigit())
        }
    }
}
