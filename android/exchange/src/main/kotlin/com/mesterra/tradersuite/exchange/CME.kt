package com.mesterra.tradersuite.exchange

import com.mesterra.tradersuite.core.ContractSpec
import java.time.DateTimeException
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/** Formula used to calculate the last trading day for a CME product. */
internal enum class CMEExpirationRule {
    /** Third Friday of the delivery month (ES, NQ, RTY, YM, MES, MNQ). */
    THIRD_FRIDAY,

    /** 7 weekdays before the last weekday of the delivery month (ZB, ZN). */
    SEVENTH_BEFORE_LAST_WEEKDAY,

    /** 2 weekdays before the third Wednesday of the delivery month (6E, 6J, 6B). */
    TWO_BEFORE_THIRD_WEDNESDAY,

    /** 3 weekdays before the 25th of the month prior to delivery (CL). */
    THIRD_BEFORE_TWENTY_FIFTH_PRIOR,

    /** 3 weekdays before the 1st of the delivery month (NG). */
    THREE_BEFORE_FIRST_OF_MONTH,

    /** Third-to-last weekday of the delivery month (GC, SI). */
    THIRD_TO_LAST_WEEKDAY,
}

/** Pure functions for CME data: static contract generation and spec lookup. */
internal object CMEParsing {
    private val zone: ZoneId = ZoneId.of("America/Chicago")
    private val BI_MONTHLY = setOf(2, 4, 6, 8, 10, 12) // gold
    private val SILVER_MONTHS = setOf(3, 5, 7, 9, 12)

    private fun quarterly(
        code: String, name: String, step: String, tick: String, fee: String, margin: Int, rule: CMEExpirationRule,
    ) = FuturesProduct(code, name, step, tick, fee, margin, QUARTERLY_MONTHS, 8, rule) // 2 years

    val products: Map<String, FuturesProduct<CMEExpirationRule>> = listOf(
        quarterly("ES", "E-mini S&P 500", "0.25", "12.5", "1.45", 15600, CMEExpirationRule.THIRD_FRIDAY),
        quarterly("NQ", "E-mini Nasdaq-100", "0.25", "5.0", "1.45", 21000, CMEExpirationRule.THIRD_FRIDAY),
        quarterly("RTY", "E-mini Russell 2000", "0.10", "5.0", "1.45", 6600, CMEExpirationRule.THIRD_FRIDAY),
        quarterly("YM", "E-mini Dow Jones", "1.0", "5.0", "1.45", 7920, CMEExpirationRule.THIRD_FRIDAY),
        quarterly("MES", "Micro E-mini S&P 500", "0.25", "1.25", "0.22", 1560, CMEExpirationRule.THIRD_FRIDAY),
        quarterly("MNQ", "Micro E-mini Nasdaq", "0.25", "0.50", "0.22", 2100, CMEExpirationRule.THIRD_FRIDAY),
        FuturesProduct(
            "CL", "Crude Oil", "0.01", "10.0", "1.45", 6000,
            ALL_MONTHS, 18, CMEExpirationRule.THIRD_BEFORE_TWENTY_FIFTH_PRIOR,
        ),
        FuturesProduct(
            "NG", "Natural Gas", "0.001", "10.0", "1.45", 2500,
            ALL_MONTHS, 18, CMEExpirationRule.THREE_BEFORE_FIRST_OF_MONTH,
        ),
        FuturesProduct("GC", "Gold", "0.10", "10.0", "1.50", 9900, BI_MONTHLY, 8, CMEExpirationRule.THIRD_TO_LAST_WEEKDAY),
        FuturesProduct("SI", "Silver", "0.005", "25.0", "1.50", 9000, SILVER_MONTHS, 6, CMEExpirationRule.THIRD_TO_LAST_WEEKDAY),
        quarterly("ZB", "T-Bond 30Y", "0.03125", "31.25", "0.65", 2200, CMEExpirationRule.SEVENTH_BEFORE_LAST_WEEKDAY),
        quarterly("ZN", "T-Note 10Y", "0.015625", "15.625", "0.65", 1050, CMEExpirationRule.SEVENTH_BEFORE_LAST_WEEKDAY),
        quarterly("6E", "Euro FX", "0.00005", "6.25", "1.45", 3000, CMEExpirationRule.TWO_BEFORE_THIRD_WEDNESDAY),
        quarterly("6J", "Japanese Yen", "0.0000005", "6.25", "1.45", 2750, CMEExpirationRule.TWO_BEFORE_THIRD_WEDNESDAY),
        quarterly("6B", "British Pound", "0.0001", "6.25", "1.45", 2500, CMEExpirationRule.TWO_BEFORE_THIRD_WEDNESDAY),
    ).associateBy { it.code }

    val supportedCodes: List<String> get() = products.keys.toList()

    fun generateActiveContracts(now: Instant): List<InstrumentSummary> =
        FuturesCatalog.generate(products.values, now, zone, scanMonths = 36, ::expirationDate)

    fun productCode(symbol: String): String? = FuturesCatalog.productCode(symbol)

    fun parseSpec(symbol: String): ContractSpec = FuturesCatalog.spec(products, symbol)

    /** Parses an expiration date string in ISO ("YYYY-MM-DD") or US ("MM/DD/YY") format. */
    fun parseExpDate(string: String): Instant? {
        val trimmed = string.trim()
        return parseISO(trimmed) ?: parseUS(trimmed)
    }

    fun expirationDate(rule: CMEExpirationRule, monthCode: String, year: Int): Instant? {
        val month = FuturesCatalog.month(monthCode) ?: return null
        val date = with(FuturesCatalog) {
            when (rule) {
                CMEExpirationRule.THIRD_FRIDAY -> nthWeekday(3, DayOfWeek.FRIDAY, month, year)
                CMEExpirationRule.SEVENTH_BEFORE_LAST_WEEKDAY ->
                    subtractWeekdays(nthToLastWeekday(1, month, year), 7)
                CMEExpirationRule.TWO_BEFORE_THIRD_WEDNESDAY ->
                    subtractWeekdays(nthWeekday(3, DayOfWeek.WEDNESDAY, month, year), 2)
                CMEExpirationRule.THIRD_BEFORE_TWENTY_FIFTH_PRIOR ->
                    subtractWeekdays(LocalDate.of(year, month, 25).minusMonths(1), 3)
                CMEExpirationRule.THREE_BEFORE_FIRST_OF_MONTH ->
                    subtractWeekdays(LocalDate.of(year, month, 1), 3)
                CMEExpirationRule.THIRD_TO_LAST_WEEKDAY -> nthToLastWeekday(3, month, year)
            }
        }
        return date.atStartOfDay(zone).toInstant()
    }

    private fun date(year: Int, month: Int, day: Int): Instant? = try {
        LocalDate.of(year, month, day).atStartOfDay(zone).toInstant()
    } catch (_: DateTimeException) {
        null
    }

    private fun parseISO(string: String): Instant? {
        val parts = string.split("-")
        if (parts.size != 3) return null
        return date(
            parts[0].toIntOrNull() ?: return null,
            parts[1].toIntOrNull() ?: return null,
            parts[2].toIntOrNull() ?: return null,
        )
    }

    private fun parseUS(string: String): Instant? {
        val parts = string.split("/")
        if (parts.size != 3) return null
        val raw = parts[2].toIntOrNull() ?: 0
        return date(
            if (raw < 100) 2000 + raw else raw,
            parts[0].toIntOrNull() ?: return null,
            parts[1].toIntOrNull() ?: return null,
        )
    }
}

/**
 * CME Group (CME, NYMEX, COMEX, CBOT), plus the app's "US market" extras attached to its exchange
 * context (USD deposits, non-RU region default): US Treasuries and US options.
 *
 * Futures are fully offline: contracts are generated from the rulebook, tick specs are immutable
 * per the rulebook and margins are the approximate catalogue values. There is no live margin: CME's
 * site answers such requests with 403 "blocked due to suspected web scraping" (2026-11-04).
 */
class CMEAdapter(transport: HttpTransport = OkHttpTransport.shared) :
    ExchangeAdapter,
    BondProviding by TreasuryBonds(TreasuryDirectClient(transport)),
    OptionChainProviding by CboeOptions(CboeClient(transport)) {

    override val exchangeID: ExchangeID = ExchangeID.CME

    override suspend fun fetchInstruments(): List<InstrumentSummary> =
        CMEParsing.generateActiveContracts(Instant.now())

    override suspend fun fetchSpec(symbol: String): ContractSpec = CMEParsing.parseSpec(symbol)
}
