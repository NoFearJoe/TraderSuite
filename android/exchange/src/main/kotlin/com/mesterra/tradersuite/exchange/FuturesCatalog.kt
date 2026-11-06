package com.mesterra.tradersuite.exchange

import com.mesterra.tradersuite.core.ContractSpec
import java.math.BigDecimal
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.TemporalAdjusters

/**
 * One product of an exchange whose contract list is generated locally from a static catalogue
 * (CME, Eurex, SGX). [R] is the exchange's own expiration rule.
 */
internal class FuturesProduct<R>(
    val code: String,
    val displayName: String,
    minStep: String,
    stepPrice: String,
    exchangeFeePerSide: String,
    defaultMargin: Int,
    /** Calendar months (1-12) that have active contracts. */
    val months: Set<Int>,
    /** How many upcoming contracts to generate. */
    val contractCount: Int,
    val expirationRule: R,
) {
    val minStep = BigDecimal(minStep)
    val stepPrice = BigDecimal(stepPrice)
    val exchangeFeePerSide = BigDecimal(exchangeFeePerSide)

    /** Approximate initial margin in the exchange currency; static, refreshed by app updates. */
    val defaultMargin: BigDecimal = BigDecimal.valueOf(defaultMargin.toLong())
}

internal val QUARTERLY_MONTHS = setOf(3, 6, 9, 12)
internal val ALL_MONTHS = (1..12).toSet()

/**
 * What the catalogue-based exchanges share. Symbols are product code + CFTC month code + 2-digit
 * year, e.g. "ESH26". All date rules approximate exchange holidays as weekends only.
 */
internal object FuturesCatalog {
    private const val MONTH_CODES = "FGHJKMNQUVXZ"
    private val MONTH_NAMES = listOf("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")

    fun monthCode(month: Int): String = MONTH_CODES[month - 1].toString()

    /** The month (1-12) of a CFTC month code; null if it isn't one. */
    fun month(monthCode: String): Int? =
        monthCode.singleOrNull()?.let(MONTH_CODES::indexOf)?.takeIf { it >= 0 }?.plus(1)

    /**
     * Extracts the product code from a full symbol, e.g. "ESH26" -> "ES". Scans from the right:
     * strips the year digits, then exactly ONE month letter ("FEFF26" -> "FEF").
     */
    fun productCode(symbol: String): String? {
        val upper = symbol.uppercase()
        if (upper.length < 3) return null
        var index = upper.lastIndex
        while (index > 0 && upper[index].isDigit()) index -= 1
        if (index == 0 || upper[index] !in MONTH_CODES) return null
        return upper.substring(0, index)
    }

    /** Builds a [ContractSpec] from the catalogue. */
    fun <R> spec(products: Map<String, FuturesProduct<R>>, symbol: String): ContractSpec {
        val product = productCode(symbol)?.let(products::get) ?: throw ExchangeError.InstrumentNotFound(symbol)
        return ContractSpec(
            symbol = symbol,
            minStep = product.minStep,
            stepPrice = product.stepPrice,
            initialMargin = product.defaultMargin,
            exchangeFeePerSide = product.exchangeFeePerSide,
        )
    }

    /** All products' upcoming contracts without any network call, nearest expiration first. */
    fun <R> generate(
        products: Collection<FuturesProduct<R>>,
        now: Instant,
        zone: ZoneId,
        scanMonths: Int,
        expiration: (rule: R, monthCode: String, year: Int) -> Instant?,
    ): List<InstrumentSummary> =
        products
            .flatMap { upcoming(it, now, zone, scanMonths, expiration) }
            .sortedBy { it.expiration ?: Instant.MAX }

    private fun <R> upcoming(
        product: FuturesProduct<R>,
        now: Instant,
        zone: ZoneId,
        scanMonths: Int,
        expiration: (R, String, Int) -> Instant?,
    ): List<InstrumentSummary> {
        val today = now.atZone(zone)
        var month = today.monthValue
        var year = today.year
        val result = ArrayList<InstrumentSummary>()
        repeat(scanMonths) {
            if (result.size < product.contractCount && month in product.months) {
                val code = monthCode(month)
                val expires = expiration(product.expirationRule, code, year)
                if (expires != null && expires >= now) {
                    val shortYear = (year % 100).toString().padStart(2, '0')
                    result += InstrumentSummary(
                        symbol = product.code + code + shortYear,
                        family = product.code,
                        displayName = "${product.displayName} ${MONTH_NAMES[month - 1]} '$shortYear",
                        isPerpetual = false,
                        expiration = expires,
                    )
                }
            }
            month += 1
            if (month > 12) {
                month = 1
                year += 1
            }
        }
        return result
    }

    // Weekday math

    fun isWeekday(date: LocalDate): Boolean =
        date.dayOfWeek != DayOfWeek.SATURDAY && date.dayOfWeek != DayOfWeek.SUNDAY

    /** The [n]th (1-based) occurrence of [weekday] in a month. */
    fun nthWeekday(n: Int, weekday: DayOfWeek, month: Int, year: Int): LocalDate =
        LocalDate.of(year, month, 1).with(TemporalAdjusters.dayOfWeekInMonth(n, weekday))

    /** The [n]th-to-last weekday of a month: [n] = 1 is the last business day. */
    fun nthToLastWeekday(n: Int, month: Int, year: Int): LocalDate {
        var day = LocalDate.of(year, month, 1).with(TemporalAdjusters.lastDayOfMonth())
        var count = 0
        while (true) {
            if (isWeekday(day)) {
                count += 1
                if (count == n) return day
            }
            day = day.minusDays(1)
        }
    }

    /** The first weekday on or after [day] of the month (rolls a weekend forward). */
    fun firstWeekdayOnOrAfter(day: Int, month: Int, year: Int): LocalDate {
        var date = LocalDate.of(year, month, day)
        while (!isWeekday(date)) date = date.plusDays(1)
        return date
    }

    fun subtractWeekdays(date: LocalDate, count: Int): LocalDate {
        var remaining = count
        var current = date
        while (remaining > 0) {
            current = current.minusDays(1)
            if (isWeekday(current)) remaining -= 1
        }
        return current
    }
}
