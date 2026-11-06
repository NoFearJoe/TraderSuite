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

/// A value too small to show is plain zero: a solver's -0.0000001 must not read as "-0".
private func withoutNegativeZero(_ value: Decimal, fractionDigits: Int) -> Decimal {
    var rounded = Decimal()
    var source = value
    NSDecimalRound(&rounded, &source, Int(fractionDigits), .bankers)
    return rounded.isZero ? 0 : value
}

@MainActor
func formatMoney(_ amount: Decimal, currencyCode: String) -> String {
    let number = NSDecimalNumber(decimal: withoutNegativeZero(amount, fractionDigits: 2))
    let formatted = moneyFormatter.string(from: number) ?? number.stringValue
    return currencyCode.isEmpty ? formatted : "\(formatted) \(currencyCode)"
}

@MainActor
func formatDecimal(_ value: Decimal) -> String {
    let number = NSDecimalNumber(decimal: withoutNegativeZero(value, fractionDigits: 2))
    return moneyFormatter.string(from: number) ?? number.stringValue
}

/// A price of a contract: at least the two decimals of `formatDecimal`, and as many
/// as the contract's tick has, since FX futures trade far below two decimals (the 6J
/// tick is 0.0000005). A computed average stays readable: it rounds to the same precision.
@MainActor
func formatPrice(_ value: Decimal, tick: Decimal, locale: Locale = .current) -> String {
    let f = NumberFormatter()
    f.locale = locale
    f.numberStyle = .decimal
    f.maximumFractionDigits = max(2, fractionDigits(of: tick))
    f.groupingSeparator = " "
    let number = NSDecimalNumber(decimal: withoutNegativeZero(value, fractionDigits: f.maximumFractionDigits))
    return f.string(from: number) ?? number.stringValue
}

/// A strike, or a sum on one: as many decimals as it has (MOEX lists strikes like
/// 1.195), at least two allowed.
@MainActor
func formatStrike(_ value: Decimal, locale: Locale = .current) -> String {
    formatPrice(value, tick: value, locale: locale)
}

/// How many decimals a tick needs, up to 10: a tick read back from SwiftData carries
/// double-precision noise past that (see the lossy-Decimal gotcha).
func fractionDigits(of tick: Decimal) -> Int {
    var rounded = Decimal()
    var source = tick
    NSDecimalRound(&rounded, &source, 10, .plain)
    var digits = 0
    var scaled = rounded
    while digits < 10, scaled != scaled.roundedDownToWhole {
        scaled *= 10
        digits += 1
    }
    return digits
}

private extension Decimal {
    var roundedDownToWhole: Decimal {
        var result = Decimal()
        var source = self
        NSDecimalRound(&result, &source, 0, .down)
        return result
    }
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

/// A futures or option expiration for display, in the exchange's zone: a futures
/// expiration is a midnight there (in Moscow time SGX's would read as the day before),
/// and a Cboe option's is the New York close (in Moscow time, the next day in winter).
/// Other dates (Treasuries at New York midnight, say) don't follow this rule.
@MainActor
func formatDate(_ date: Date, in timeZone: TimeZone, locale: Locale = .current) -> String {
    let f = DateFormatter()
    f.locale = locale
    f.dateStyle = .medium
    f.timeStyle = .none
    f.timeZone = timeZone
    return f.string(from: date)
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
