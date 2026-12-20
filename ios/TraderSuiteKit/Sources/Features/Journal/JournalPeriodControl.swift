import SwiftUI

/// The period over the journal's summary and the P&L chart: Неделя | Месяц | Всё время (all time by
/// default, not saved), and for a week or a month a stepper "‹ 16–22 нояб. ›" with no step past the
/// current one (web 2026-11-23, iOS 2026-12-20).
struct JournalPeriodControl: View {
    @Binding var period: JournalPeriod

    var body: some View {
        VStack(spacing: 8) {
            Picker(L("web_journal_period"), selection: kind) {
                Text(L("web_journal_period_week")).tag(JournalPeriod.Kind.week)
                Text(L("web_journal_period_month")).tag(JournalPeriod.Kind.month)
                Text(L("web_journal_period_all")).tag(JournalPeriod.Kind.all)
            }
            .pickerStyle(.segmented)
            .accessibilityIdentifier("journal.period")
            if period.kind != .all {
                HStack {
                    Button { period = period.shifted(by: -1) } label: { Image(systemName: "chevron.left") }
                        .accessibilityLabel(L("web_journal_period_previous"))
                        .accessibilityIdentifier("journal.period.previous")
                    Spacer()
                    Text(Self.label(period))
                        .font(.subheadline.weight(.medium))
                        .monospacedDigit()
                        .accessibilityIdentifier("journal.period.label")
                    Spacer()
                    Button { period = period.shifted(by: 1) } label: { Image(systemName: "chevron.right") }
                        .disabled(period.isCurrent())
                        .accessibilityLabel(L("web_journal_period_next"))
                        .accessibilityIdentifier("journal.period.next")
                }
                .buttonStyle(.borderless)
            }
        }
    }

    private var kind: Binding<JournalPeriod.Kind> {
        Binding(get: { period.kind }, set: { period = JournalPeriod.of($0) })
    }

    /// "16–22 нояб." for a week, "ноябрь 2026" for a month.
    static func label(_ period: JournalPeriod) -> String {
        guard let start = period.start, let last = period.lastDay() else { return "" }
        if period.kind == .month {
            return start.formatted(.dateTime.month(.wide).year())
        }
        let formatter = DateIntervalFormatter()
        formatter.dateTemplate = "dMMM"
        return formatter.string(from: start, to: last)
    }
}
