package com.mesterra.tradersuite.features

import java.math.BigDecimal
import java.math.RoundingMode
import java.text.DecimalFormat
import java.text.DecimalFormatSymbols
import java.time.Instant
import java.time.YearMonth
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

/**
 * Parse a user-typed number, tolerating a comma decimal separator (RU keyboards) and grouping
 * spaces, including the non-breaking ones the money formatter emits. Null for blank or malformed.
 */
fun parseDecimal(text: String): BigDecimal? =
    text.filterNot(Char::isWhitespace).replace(',', '.').toBigDecimalOrNull()

private fun numberFormat(maxFractionDigits: Int, locale: Locale): DecimalFormat =
    DecimalFormat("#,##0", DecimalFormatSymbols(locale).apply { groupingSeparator = ' ' }).apply {
        maximumFractionDigits = maxFractionDigits
        roundingMode = RoundingMode.HALF_EVEN
    }

/** A value too small to show is plain zero: a solver's -0.0000001 must not read as "-0". */
private fun formatNumber(value: BigDecimal, maxFractionDigits: Int, locale: Locale): String {
    val isZero = value.setScale(maxFractionDigits, RoundingMode.HALF_EVEN).signum() == 0
    return numberFormat(maxFractionDigits, locale).format(if (isZero) BigDecimal.ZERO else value)
}

/** Money for display: grouped, at most two fractional digits, with the currency code if any. */
fun formatMoney(amount: BigDecimal, currencyCode: String, locale: Locale = Locale.getDefault()): String {
    val number = formatNumber(amount, 2, locale)
    return if (currencyCode.isEmpty()) number else "$number $currencyCode"
}

/** A plain number for display: grouped, at most two fractional digits. */
fun formatDecimal(value: BigDecimal, locale: Locale = Locale.getDefault()): String =
    formatNumber(value, 2, locale)

/**
 * A price of a contract: at least the two decimals of [formatDecimal], and as many as the contract's
 * tick has, since FX futures trade far below two decimals (the 6J tick is 0.0000005). A computed
 * average stays readable: it rounds to the same precision.
 */
fun formatPrice(value: BigDecimal, tick: BigDecimal, locale: Locale = Locale.getDefault()): String =
    formatNumber(value, tick.stripTrailingZeros().scale().coerceIn(2, 10), locale)

/** A strike or a sum on one: as many decimals as it has (FX strikes like 1.125), at least two allowed. */
fun formatStrike(value: BigDecimal, locale: Locale = Locale.getDefault()): String = formatPrice(value, value, locale)

/** "+2 970 RUB"; zero and negative values carry only their own sign. */
fun formatSignedMoney(amount: BigDecimal, currencyCode: String, locale: Locale = Locale.getDefault()): String =
    (if (amount.signum() > 0) "+" else "") + formatMoney(amount, currencyCode, locale)

fun formatSignedDecimal(value: BigDecimal, locale: Locale = Locale.getDefault()): String =
    (if (value.signum() > 0) "+" else "") + formatDecimal(value, locale)

/**
 * A date for display. A futures expiration passes its exchange's zone: it is a midnight there, and in
 * Moscow time SGX's would read as the day before. Other dates don't follow that rule (Treasuries are
 * New York midnights, which CME's Chicago would shift), so Moscow stays the default.
 */
fun formatDate(date: Instant, zone: ZoneId = ZoneId.of("Europe/Moscow"), locale: Locale = Locale.getDefault()): String =
    DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)
        .withLocale(locale)
        .withZone(zone)
        .format(date)

/** Month section header for payment calendars, e.g. "август 2026". */
fun formatMonthYear(month: YearMonth, locale: Locale = Locale.getDefault()): String =
    DateTimeFormatter.ofPattern("LLLL yyyy", locale).format(month)

/** Order-of-magnitude scale for compact money labels. */
enum class CompactScale { NONE, THOUSAND, MILLION }

/** Pure scaling: 354 -> (354, NONE), 12 500 -> (12.5, THOUSAND), 3 400 000 -> (3.4, MILLION). */
fun compactScaled(value: BigDecimal): Pair<BigDecimal, CompactScale> {
    val magnitude = value.abs()
    return when {
        magnitude < BigDecimal(1_000) -> value to CompactScale.NONE
        magnitude < BigDecimal(1_000_000) -> value.movePointLeft(3) to CompactScale.THOUSAND
        else -> value.movePointLeft(6) to CompactScale.MILLION
    }
}

/** The compact number alone, one decimal at most; the caller adds the localized К/М suffix. */
fun formatCompactNumber(value: BigDecimal, locale: Locale = Locale.getDefault()): String =
    numberFormat(1, locale).format(value)
