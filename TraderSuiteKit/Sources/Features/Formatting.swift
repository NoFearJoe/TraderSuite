import Foundation

/// Money formatting for display. Falls back to a plain number if the currency
/// is unknown. Grouping separators on, no fractional digits for whole amounts.
@MainActor
private let moneyFormatter: NumberFormatter = {
    let f = NumberFormatter()
    f.numberStyle = .decimal
    f.maximumFractionDigits = 2
    f.groupingSeparator = " "
    return f
}()

@MainActor
func formatMoney(_ amount: Decimal, currencyCode: String) -> String {
    let number = NSDecimalNumber(decimal: amount)
    let formatted = moneyFormatter.string(from: number) ?? number.stringValue
    return currencyCode.isEmpty ? formatted : "\(formatted) \(currencyCode)"
}

@MainActor
func formatDecimal(_ value: Decimal) -> String {
    moneyFormatter.string(from: NSDecimalNumber(decimal: value)) ?? NSDecimalNumber(decimal: value).stringValue
}

/// Percent for display: a stored fraction (0.02) → "2".
func formatPercent(_ fraction: Decimal) -> String {
    NSDecimalNumber(decimal: fraction * 100).stringValue
}

@MainActor
private let dateFormatter: DateFormatter = {
    let f = DateFormatter()
    f.dateStyle = .medium
    f.timeStyle = .none
    if let moscow = TimeZone(identifier: "Europe/Moscow") { f.timeZone = moscow }
    return f
}()

/// Expiration date for display (Moscow time, to match MOEX last-trade dates).
@MainActor
func formatDate(_ date: Date) -> String {
    dateFormatter.string(from: date)
}

@MainActor
private let monthYearFormatter: DateFormatter = {
    let f = DateFormatter()
    f.dateFormat = "LLLL yyyy"
    if let moscow = TimeZone(identifier: "Europe/Moscow") { f.timeZone = moscow }
    return f
}()

/// Month section header for payment calendars, e.g. "август 2026".
@MainActor
func formatMonthYear(_ date: Date) -> String {
    monthYearFormatter.string(from: date)
}

// MARK: - Compact money (calendar grid cells)

/// Order-of-magnitude scale for compact money labels.
enum CompactScale {
    case none
    case thousand
    case million
}

/// Pure scaling for compact labels: 354 -> (354, .none),
/// 12 500 -> (12.5, .thousand), 3 400 000 -> (3.4, .million).
func compactScaled(_ value: Decimal) -> (value: Decimal, scale: CompactScale) {
    let magnitude = abs(value)
    if magnitude < 1000 { return (value, .none) }
    if magnitude < 1_000_000 { return (value / 1000, .thousand) }
    return (value / 1_000_000, .million)
}

@MainActor
private let compactFormatter: NumberFormatter = {
    let f = NumberFormatter()
    f.numberStyle = .decimal
    f.maximumFractionDigits = 1
    f.groupingSeparator = " "
    return f
}()

/// Money squeezed into a calendar cell: no currency code, one decimal at most,
/// К/М (K/M) suffixes past a thousand.
@MainActor
func formatCompactMoney(_ amount: Decimal) -> String {
    let scaled = compactScaled(amount)
    let number = NSDecimalNumber(decimal: scaled.value)
    let text = compactFormatter.string(from: number) ?? number.stringValue
    switch scaled.scale {
    case .none:     return text
    case .thousand: return text + String(localized: "compact_thousands")
    case .million:  return text + String(localized: "compact_millions")
    }
}
