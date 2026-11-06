package com.mesterra.tradersuite.exchange

import com.mesterra.tradersuite.core.ContractSpec
import java.time.DayOfWeek
import java.time.Instant
import java.time.ZoneId

/** Formula used to calculate the last trading day for a Eurex product. */
internal enum class EurexExpirationRule {
    /** Third Friday of the delivery month (equity index futures: FESX, FDAX, FDXS). */
    THIRD_FRIDAY,

    /**
     * Two exchange days before the 10th calendar day of the delivery month (fixed-income futures:
     * FGBL, FGBM, FGBS). If the 10th is a weekend it rolls forward before subtracting.
     */
    TWO_BEFORE_TENTH,
}

/**
 * Eurex has no free per-contract margin API (margins are portfolio based, "Prisma"), so margins are
 * approximate static figures — good enough for sizing, refreshed by app updates rather than live
 * calls. All futures here are quarterly and EUR settled.
 */
internal object EurexParsing {
    private val zone: ZoneId = ZoneId.of("Europe/Berlin")

    private fun product(
        code: String, name: String, step: String, tick: String, fee: String, margin: Int, rule: EurexExpirationRule,
    ) = FuturesProduct(code, name, step, tick, fee, margin, QUARTERLY_MONTHS, 8, rule) // ~2 years

    val products: Map<String, FuturesProduct<EurexExpirationRule>> = listOf(
        product("FESX", "EURO STOXX 50", "1.0", "10.0", "0.50", 3500, EurexExpirationRule.THIRD_FRIDAY),
        product("FDAX", "DAX", "1.0", "25.0", "0.50", 18000, EurexExpirationRule.THIRD_FRIDAY),
        product("FDXS", "Mini-DAX", "1.0", "5.0", "0.30", 3600, EurexExpirationRule.THIRD_FRIDAY),
        product("FGBL", "Euro-Bund", "0.01", "10.0", "0.40", 2400, EurexExpirationRule.TWO_BEFORE_TENTH),
        product("FGBM", "Euro-Bobl", "0.01", "10.0", "0.40", 1200, EurexExpirationRule.TWO_BEFORE_TENTH),
        product("FGBS", "Euro-Schatz", "0.005", "5.0", "0.40", 700, EurexExpirationRule.TWO_BEFORE_TENTH),
    ).associateBy { it.code }

    val supportedCodes: List<String> get() = products.keys.toList()

    fun generateActiveContracts(now: Instant): List<InstrumentSummary> =
        FuturesCatalog.generate(products.values, now, zone, scanMonths = 36, ::expirationDate)

    fun productCode(symbol: String): String? = FuturesCatalog.productCode(symbol)

    fun parseSpec(symbol: String): ContractSpec = FuturesCatalog.spec(products, symbol)

    /** Null for a non-quarterly month code: Eurex lists none here. */
    fun expirationDate(rule: EurexExpirationRule, monthCode: String, year: Int): Instant? {
        val month = FuturesCatalog.month(monthCode)?.takeIf { it in QUARTERLY_MONTHS } ?: return null
        val date = when (rule) {
            EurexExpirationRule.THIRD_FRIDAY -> FuturesCatalog.nthWeekday(3, DayOfWeek.FRIDAY, month, year)
            EurexExpirationRule.TWO_BEFORE_TENTH ->
                FuturesCatalog.subtractWeekdays(FuturesCatalog.firstWeekdayOnOrAfter(10, month, year), 2)
        }
        return date.atStartOfDay(zone).toInstant()
    }
}

/**
 * Eurex (European derivatives: equity index + German yield curve), plus German federal bonds
 * attached to its exchange context (the app's "EU market"). Futures are fully offline: contracts
 * and specs come from the static [EurexParsing] catalogue.
 */
class EurexAdapter(transport: HttpTransport = OkHttpTransport.shared) :
    ExchangeAdapter,
    BondProviding by GermanBonds(FIRDSClient(transport), BundesbankClient(transport)) {

    override val exchangeID: ExchangeID = ExchangeID.EUREX

    override suspend fun fetchInstruments(): List<InstrumentSummary> =
        EurexParsing.generateActiveContracts(Instant.now())

    override suspend fun fetchSpec(symbol: String): ContractSpec = EurexParsing.parseSpec(symbol)
}

/** Formula for the last trading day of an SGX product. */
internal enum class SGXExpirationRule {
    /** Second-last business day of the contract month (FTSE China A50). */
    SECOND_LAST_BUSINESS_DAY,

    /** Last business day of the contract month (Iron Ore 62% Fe). */
    LAST_BUSINESS_DAY,

    /**
     * The day before the second Friday of the contract month (Nikkei 225, whose Special Quotation
     * is fixed on the second Friday).
     */
    DAY_BEFORE_SECOND_FRIDAY,
}

/**
 * SGX has no free per-contract margin API, so margins and numeric specs are approximate static
 * figures. All products are USD settled.
 *
 * IMPORTANT: the multipliers / margins below are best-effort approximations and MUST be reconciled
 * against the official SGX contract specifications before release — `stepPrice` in particular feeds
 * position sizing directly.
 */
internal object SGXParsing {
    private val zone: ZoneId = ZoneId.of("Asia/Singapore")

    val products: Map<String, FuturesProduct<SGXExpirationRule>> = listOf(
        // FTSE China A50: US$1 × index, tick 2.5 pts -> US$2.50/tick.
        FuturesProduct(
            "CN", "FTSE China A50", "2.5", "2.5", "0.50", 1500,
            ALL_MONTHS, 12, SGXExpirationRule.SECOND_LAST_BUSINESS_DAY,
        ),
        // USD Nikkei 225: US$5 × index, tick 5 pts -> US$25/tick.
        FuturesProduct(
            "NK", "USD Nikkei 225", "5.0", "25.0", "0.50", 11000,
            QUARTERLY_MONTHS, 8, SGXExpirationRule.DAY_BEFORE_SECOND_FRIDAY,
        ),
        // Iron Ore 62% Fe: 100 dmt, US$0.01/dmt tick -> US$1.00/tick.
        FuturesProduct(
            "FEF", "Iron Ore 62% Fe", "0.01", "1.0", "0.50", 1500,
            ALL_MONTHS, 12, SGXExpirationRule.LAST_BUSINESS_DAY,
        ),
    ).associateBy { it.code }

    val supportedCodes: List<String> get() = products.keys.toList()

    fun generateActiveContracts(now: Instant): List<InstrumentSummary> =
        FuturesCatalog.generate(products.values, now, zone, scanMonths = 48, ::expirationDate)

    fun productCode(symbol: String): String? = FuturesCatalog.productCode(symbol)

    fun parseSpec(symbol: String): ContractSpec = FuturesCatalog.spec(products, symbol)

    fun expirationDate(rule: SGXExpirationRule, monthCode: String, year: Int): Instant? {
        val month = FuturesCatalog.month(monthCode) ?: return null
        val date = when (rule) {
            SGXExpirationRule.LAST_BUSINESS_DAY -> FuturesCatalog.nthToLastWeekday(1, month, year)
            SGXExpirationRule.SECOND_LAST_BUSINESS_DAY -> FuturesCatalog.nthToLastWeekday(2, month, year)
            SGXExpirationRule.DAY_BEFORE_SECOND_FRIDAY ->
                FuturesCatalog.nthWeekday(2, DayOfWeek.FRIDAY, month, year).minusDays(1)
        }
        return date.atStartOfDay(zone).toInstant()
    }
}

/**
 * SGX (FTSE China A50, USD Nikkei 225, Iron Ore 62% Fe). Fully offline: contracts and specs come
 * from the static [SGXParsing] catalogue.
 */
class SGXAdapter : ExchangeAdapter {
    override val exchangeID: ExchangeID = ExchangeID.SGX

    override suspend fun fetchInstruments(): List<InstrumentSummary> =
        SGXParsing.generateActiveContracts(Instant.now())

    override suspend fun fetchSpec(symbol: String): ContractSpec = SGXParsing.parseSpec(symbol)
}
