import SwiftUI
import Charts
import Core
import ExchangeKit
import Persistence

/// Cumulative P&L over the closed trades of the selected exchange (Pro-only,
/// gated at the journal's toolbar button). A KPI row leads with the total; the
/// chart is a single accent-colored line with a soft area wash over a zero
/// baseline — profit/loss colors are reserved for the numbers, not the series.
/// Scrubbing shows each trade's own result and the running total.
struct PnLChartView: View {
    @Environment(AppEnvironment.self) private var env
    @State private var model: TradeJournalViewModel?
    /// The x value under the user's finger while scrubbing the chart.
    @State private var selectedIndex: Int?
    /// Time window; seeded with the journal's current selection.
    @State private var period: JournalPeriod

    /// Point markers clutter a long curve; show them only while they read as
    /// individual trades.
    private static let maxPointMarks = 40

    init(initialPeriod: JournalPeriod = .all) {
        _period = State(initialValue: initialPeriod)
    }

    var body: some View {
        Group {
            if let model {
                content(model)
            } else {
                ProgressView()
            }
        }
        .navigationTitle(Text("pnl_chart_title"))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .trackScreen(.pnlChart)
        .task { if model == nil { model = TradeJournalViewModel(store: env.trades) } }
    }

    @ViewBuilder
    private func content(_ model: TradeJournalViewModel) -> some View {
        if model.equityCurve(for: env.selectedExchange, deposit: deposit, among: deposits).isEmpty {
            // Nothing closed at all — no period will have data, so no filter row.
            ContentUnavailableView {
                Label(String(localized: "pnl_chart_empty_title"), systemImage: "chart.line.uptrend.xyaxis")
            } description: {
                Text("pnl_chart_empty_description")
            }
        } else {
            VStack(spacing: 0) {
                JournalPeriodControl(period: $period)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 8)
                periodContent(model)
            }
        }
    }

    @ViewBuilder
    private func periodContent(_ model: TradeJournalViewModel) -> some View {
        let points = model.equityCurve(for: env.selectedExchange, deposit: deposit, among: deposits, period: period)
        if points.isEmpty {
            ContentUnavailableView(
                String(localized: "journal_period_empty"),
                systemImage: "calendar.badge.exclamationmark"
            )
        } else {
            ScrollView {
                VStack(spacing: 16) {
                    if let stats = model.stats(for: env.selectedExchange, deposit: deposit, among: deposits, period: period) {
                        kpiRow(stats)
                    }
                    chartCard(points)
                }
                .padding(16)
            }
        }
    }

    /// The journal is per deposit: the chart shows the selected deposit's results.
    private var deposits: [DepositEntity] {
        (try? env.deposits.deposits(forExchange: env.selectedExchange.rawValue)) ?? []
    }

    private var deposit: DepositEntity? { env.selectedDeposit() }

    // MARK: KPI row

    /// The headline numbers above the chart: the total leads, the rest support.
    private func kpiRow(_ stats: JournalStats) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text("field_total_result")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                Text(formatSignedMoney(stats.totalProfit, currencyCode: currency))
                    .font(.system(size: 34, weight: .semibold))
                    .foregroundStyle(profitColor(stats.totalProfit))
            }
            HStack(spacing: 24) {
                kpi(L("field_trades_count"), "\(stats.closedCount)")
                kpi(L("field_winrate"), "\(formatDecimal(stats.winRatePercent)) %")
                if let averageR = stats.averageR {
                    kpi(L("field_average_r"), "\(formatSignedDecimal(averageR)) R")
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func kpi(_ title: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(.caption)
                .foregroundStyle(.secondary)
            Text(value)
                .font(.subheadline.weight(.semibold))
        }
    }

    // MARK: Chart

    private func chartCard(_ points: [EquityPoint]) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("pnl_chart_subtitle")
                .font(.footnote)
                .foregroundStyle(.secondary)
            chart(points)
                .frame(height: 300)
        }
        .padding(16)
        .background(.fill.quaternary, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    }

    /// Axis labels, resolved once — they name the plotted dimensions.
    private var tradeLabel: String { L("pnl_chart_axis_trade") }
    private var moneyLabel: String { L("pnl_chart_axis_money") }

    private func chart(_ points: [EquityPoint]) -> some View {
        let last = points[points.count - 1]
        // The curve starts at zero before the first trade.
        let curve = [EquityPoint(index: 0, date: last.date, profit: 0, cumulative: 0)] + points
        return Chart {
            zeroBaseline
            curveMarks(curve)
            if points.count <= Self.maxPointMarks {
                tradeDots(points)
            }
            endpointMark(last)
            if let selected = selectedPoint(points) {
                selectionMark(selected)
            }
        }
        .chartXScale(domain: 0...max(last.index, 1))
        .chartXSelection(value: $selectedIndex)
        .chartXAxis {
            AxisMarks(values: .automatic(desiredCount: min(points.count, 6))) {
                AxisGridLine().foregroundStyle(.quaternary)
                AxisValueLabel()
            }
        }
        .chartYAxis {
            AxisMarks(position: .trailing) {
                AxisGridLine().foregroundStyle(.quaternary)
                AxisValueLabel(format: FloatingPointFormatStyle<Double>.number.notation(.compactName))
            }
        }
        .accessibilityLabel(Text("pnl_chart_title"))
    }

    // MARK: Chart content

    /// Zero baseline: the polarity reference, quiet and solid.
    private var zeroBaseline: some ChartContent {
        RuleMark(y: .value(moneyLabel, 0.0))
            .foregroundStyle(.secondary.opacity(0.4))
            .lineStyle(StrokeStyle(lineWidth: 1))
    }

    /// The cumulative line and its soft area wash down to zero.
    private func curveMarks(_ curve: [EquityPoint]) -> some ChartContent {
        ForEach(curve) { (point: EquityPoint) in
            AreaMark(
                x: .value(tradeLabel, point.index),
                yStart: .value(moneyLabel, 0.0),
                yEnd: .value(moneyLabel, point.cumulativeDouble)
            )
            .foregroundStyle(areaWash)
            LineMark(
                x: .value(tradeLabel, point.index),
                y: .value(moneyLabel, point.cumulativeDouble)
            )
            .foregroundStyle(Color.accentColor)
            .lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
        }
    }

    private var areaWash: LinearGradient {
        LinearGradient(
            colors: [Color.accentColor.opacity(0.18), Color.accentColor.opacity(0.02)],
            startPoint: .top, endPoint: .bottom
        )
    }

    /// One dot per trade, shown only while the curve is short enough to read them.
    private func tradeDots(_ points: [EquityPoint]) -> some ChartContent {
        ForEach(points) { (point: EquityPoint) in
            PointMark(
                x: .value(tradeLabel, point.index),
                y: .value(moneyLabel, point.cumulativeDouble)
            )
            .symbol { pointSymbol }
        }
    }

    /// Selective direct label: the endpoint carries the curve's final value
    /// (hidden while scrubbing so it doesn't fight the tooltip).
    private func endpointMark(_ last: EquityPoint) -> some ChartContent {
        PointMark(
            x: .value(tradeLabel, last.index),
            y: .value(moneyLabel, last.cumulativeDouble)
        )
        .symbol { pointSymbol }
        .annotation(position: .topTrailing, spacing: 6) {
            if selectedIndex == nil {
                Text(formatSignedMoney(last.cumulative, currencyCode: currency))
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.primary)
            }
        }
    }

    /// The scrubbing crosshair with the selected trade's tooltip.
    private func selectionMark(_ selected: EquityPoint) -> some ChartContent {
        RuleMark(x: .value(tradeLabel, selected.index))
            .foregroundStyle(.secondary.opacity(0.35))
            .lineStyle(StrokeStyle(lineWidth: 1))
            .annotation(
                position: .top,
                spacing: 8,
                overflowResolution: .init(x: .fit(to: .chart), y: .disabled)
            ) {
                tooltip(selected)
            }
    }

    /// A marker with a surface ring so dots stay legible where they sit on the line.
    private var pointSymbol: some View {
        Circle()
            .fill(Color.accentColor)
            .frame(width: 8, height: 8)
            .background(Circle().fill(.background).frame(width: 12, height: 12))
    }

    /// The trade's detail while scrubbing: which trade, its own result and the
    /// running total after it.
    private func tooltip(_ point: EquityPoint) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("\(L("pnl_chart_axis_trade")) \(point.index) · \(formatDate(point.date))")
                .font(.caption2)
                .foregroundStyle(.secondary)
            Text(formatSignedMoney(point.profit, currencyCode: currency))
                .font(.caption.weight(.semibold))
                .foregroundStyle(profitColor(point.profit))
            Text("\(L("pnl_chart_cumulative")): \(formatSignedMoney(point.cumulative, currencyCode: currency))")
                .font(.caption2)
                .foregroundStyle(.secondary)
        }
        .padding(8)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    }

    private func selectedPoint(_ points: [EquityPoint]) -> EquityPoint? {
        guard let selectedIndex else { return nil }
        return points.min { abs($0.index - selectedIndex) < abs($1.index - selectedIndex) }
    }

    private var currency: String { env.selectedExchange.currencyCode }
}

private extension EquityPoint {
    /// Chart plotting needs `Double`; money stays `Decimal` everywhere else.
    var cumulativeDouble: Double { NSDecimalNumber(decimal: cumulative).doubleValue }
}

#Preview {
    NavigationStack {
        PnLChartView()
    }
    .environment(AppEnvironment.inMemory())
}
