package com.mesterra.tradersuite.exchange

import com.mesterra.tradersuite.core.bonds.BondCashFlow
import com.mesterra.tradersuite.core.bonds.YieldCompounding
import com.mesterra.tradersuite.core.over
import java.math.BigDecimal
import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.format.DateTimeParseException
import java.time.temporal.ChronoUnit
import java.time.temporal.TemporalAdjusters
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.Serializable

/**
 * One auction record from the TreasuryDirect securities API. Every field the API sends is a string;
 * parsing to domain types happens in [TreasuryParsing]. A security that was reopened appears once
 * PER AUCTION with the same CUSIP.
 */
@Serializable
internal data class TDSecurityRecord(
    val cusip: String,
    val securityType: String,
    val interestRate: String? = null,
    val maturityDate: String? = null,
    val datedDate: String? = null,
    val issueDate: String? = null,
    /** "Yes"/"No" — inflation-linked issues sneak into type queries; excluded explicitly. */
    val tips: String? = null,
)

/**
 * Pure functions mapping TreasuryDirect auction records to domain types.
 *
 * US Treasuries pay EXACT semiannual coupons of rate/2 per 100 face and have no amortization or
 * offers, so the full schedule is generated locally. НКД is computed from the schedule too (the
 * feed's accrued is as of the auction's issue date, stale by construction).
 */
internal object TreasuryParsing {
    /** Treasury dates are calendar days in US Eastern time. */
    val zone: ZoneId = ZoneId.of("America/New_York")
    private val TWO = BigDecimal(2)
    private val FACE = BigDecimal(100)

    fun parseDate(raw: String?): Instant? {
        if (raw.isNullOrEmpty()) return null
        return try {
            LocalDateTime.parse(raw).atZone(zone).toInstant()
        } catch (_: DateTimeParseException) {
            null
        }
    }

    fun parseDecimal(raw: String?): BigDecimal? = raw?.toBigDecimalOrNull()

    /**
     * Outstanding fixed-coupon issues from a pile of auction records: reopenings deduped by CUSIP
     * (latest issue wins — freshest reference), matured and inflation-linked rows dropped.
     */
    fun summaries(records: List<TDSecurityRecord>, now: Instant): List<BondSummary> {
        val latestByCusip = HashMap<String, TDSecurityRecord>()
        for (record in records) {
            if (record.tips == "Yes") continue
            val maturity = parseDate(record.maturityDate) ?: continue
            if (maturity <= now || parseDecimal(record.interestRate) == null) continue
            val current = latestByCusip[record.cusip]
            if (current != null) {
                val currentIssue = parseDate(current.issueDate) ?: Instant.MIN
                val candidateIssue = parseDate(record.issueDate) ?: Instant.MIN
                if (candidateIssue <= currentIssue) continue
            }
            latestByCusip[record.cusip] = record
        }
        return latestByCusip.values
            .mapNotNull { summary(it, now) }
            .sortedBy { it.maturityDate ?: Instant.MAX }
    }

    fun summary(record: TDSecurityRecord, now: Instant): BondSummary? {
        val maturity = parseDate(record.maturityDate) ?: return null
        val rate = parseDecimal(record.interestRate) ?: return null
        val dated = parseDate(record.datedDate)
        val schedule = schedule(maturity, dated, rate)
        return BondSummary(
            symbol = record.cusip,
            isin = null,
            displayName = displayName(record.securityType, rate, maturity),
            faceValue = FACE,
            currencyCode = "USD",
            couponValue = rate over TWO, // per 100 face, exact by convention
            couponPercent = rate,
            couponPeriodDays = 182,
            nextCouponDate = schedule.flows.firstOrNull { it.kind == BondCashFlow.Kind.COUPON && it.date > now }?.date,
            maturityDate = maturity,
            offerDate = null,
            buybackPrice = null,
            accruedInterest = accrued(schedule, rate, dated, now),
            listingLevel = null,
            category = BondCategory.GOVERNMENT,
        )
    }

    /** "T-Note 4.375% · 05/2036" — locale-neutral, built from reference data. */
    fun displayName(type: String, rate: BigDecimal, maturity: Instant): String {
        val prefix = if (type == "Bond") "T-Bond" else "T-Note"
        val date = maturity.atZone(zone)
        return "$prefix ${rate.plainText()}% · ${date.monthValue.toString().padStart(2, '0')}/${date.year}"
    }

    /**
     * The full coupon schedule, generated: semiannual dates anchored at the maturity and stepped
     * back to the dated date, each paying rate/2 per 100 face; the principal (100) redeems at
     * maturity. A note maturing on the last day of a month pays on month ends, so every date is
     * computed from the maturity itself: stepping from the previous date would drift
     * (Aug 31 -> Feb 28 -> Aug 28).
     */
    fun schedule(maturity: Instant, datedDate: Instant?, ratePercent: BigDecimal): BondSchedule {
        val maturityInZone = maturity.atZone(zone)
        val start = datedDate ?: maturityInZone.minusYears(31).toInstant()
        val isMonthEnd = maturityInZone.dayOfMonth == maturityInZone.toLocalDate().lengthOfMonth()
        val dates = generateSequence(0L) { it + 6 }
            .map { monthsBack ->
                val stepped = maturityInZone.minusMonths(monthsBack)
                (if (isMonthEnd) stepped.with(TemporalAdjusters.lastDayOfMonth()) else stepped).toInstant()
            }
            .takeWhile { it > start }
            .toList()
        val coupon = ratePercent over TWO
        val flows = dates.sorted().map { BondCashFlow(it, coupon, BondCashFlow.Kind.COUPON) } +
            BondCashFlow(maturity, FACE, BondCashFlow.Kind.PRINCIPAL)
        return BondSchedule(flows, hasUndeterminedCoupons = false)
    }

    /**
     * НКД per 100 face at [now]: the elapsed fraction of the running coupon, actual/actual within
     * the period (the UST street convention).
     */
    fun accrued(schedule: BondSchedule, ratePercent: BigDecimal, dated: Instant?, now: Instant): BigDecimal? {
        val coupons = schedule.flows.filter { it.kind == BondCashFlow.Kind.COUPON }
        val next = coupons.firstOrNull { it.date > now } ?: return null
        val previous = coupons.lastOrNull { it.date <= now }?.date ?: dated
        if (previous == null || previous > now) return BigDecimal.ZERO
        // Whole calendar days, not raw time intervals — a DST transition inside the period would
        // otherwise skew the fraction by an hour.
        val previousInZone = previous.atZone(zone)
        val periodDays = ChronoUnit.DAYS.between(previousInZone, next.date.atZone(zone))
        if (periodDays <= 0) return BigDecimal.ZERO
        val elapsedDays = ChronoUnit.DAYS.between(previousInZone, now.atZone(zone))
        return ((ratePercent over TWO) * BigDecimal.valueOf(elapsedDays)) over BigDecimal.valueOf(periodDays)
    }
}

/**
 * Thin client over the official TreasuryDirect securities API. Free and unauthenticated.
 *
 * GOTCHA (verified live 2026-07-07): the `days` query parameter is IGNORED — a type query returns
 * the FULL auction history of that type (Notes ≈ 2k rows), so outstanding issues are filtered and
 * reopenings deduped client-side ([TreasuryParsing]).
 */
class TreasuryDirectClient(private val transport: HttpTransport = OkHttpTransport.shared) {

    /** Every auction record of one security type ("Note", "Bond"). */
    internal suspend fun fetchSecurities(type: String): List<TDSecurityRecord> = fetch("type" to type)

    /** Every auction record (reopenings included) of one CUSIP. */
    internal suspend fun fetchSecurity(cusip: String): List<TDSecurityRecord> = fetch("cusip" to cusip)

    private suspend fun fetch(filter: Pair<String, String>): List<TDSecurityRecord> {
        val url = buildUrl(BASE_URL, query = listOf(filter, "format" to "json"))
        val body = transport.get(url, mapOf("Accept" to "application/json")).requireSuccess().body
        return decodingOffMain { ExchangeJson.decodeFromString(body) }
    }

    private companion object {
        const val BASE_URL = "https://www.treasurydirect.gov/TA_WS/securities/search"
    }
}

/**
 * US Treasuries over the official TreasuryDirect API. Reference data and schedules are complete;
 * there are NO secondary-market prices in the feed — prices are typed manually.
 */
internal class TreasuryBonds(private val client: TreasuryDirectClient) : BondProviding {

    /** The US Treasury market quotes semiannual bond-equivalent yields. */
    override val yieldCompounding: YieldCompounding get() = YieldCompounding.SEMIANNUAL

    override suspend fun fetchBonds(): List<BondSummary> = coroutineScope {
        // Fixed-coupon Notes + Bonds; TIPS/FRNs are separate types and stay excluded (variable
        // base/coupon breaks the fixed-schedule math).
        val notes = async { client.fetchSecurities("Note") }
        val bonds = async { client.fetchSecurities("Bond") }
        TreasuryParsing.summaries(notes.await() + bonds.await(), Instant.now())
    }

    override suspend fun fetchBond(symbol: String): BondSummary? =
        TreasuryParsing.summaries(client.fetchSecurity(symbol), Instant.now()).firstOrNull()

    override suspend fun fetchBondSchedule(symbol: String): BondSchedule {
        val record = client.fetchSecurity(symbol)
            .filter { it.tips != "Yes" }
            .maxByOrNull { TreasuryParsing.parseDate(it.issueDate) ?: Instant.MIN }
        val maturity = TreasuryParsing.parseDate(record?.maturityDate)?.takeIf { it > Instant.now() }
        val rate = TreasuryParsing.parseDecimal(record?.interestRate)
        if (maturity == null || rate == null) throw ExchangeError.InstrumentNotFound(symbol)
        return TreasuryParsing.schedule(maturity, TreasuryParsing.parseDate(record?.datedDate), rate)
    }

    /** TreasuryDirect carries auction results only, no secondary market. */
    override suspend fun fetchBondPrices(symbols: List<String>): Map<String, BondPrice> = emptyMap()
}
