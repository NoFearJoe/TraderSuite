package com.mesterra.tradersuite.exchange

import com.mesterra.tradersuite.core.bonds.BondCashFlow
import com.mesterra.tradersuite.core.over
import java.math.BigDecimal
import java.time.Duration
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeParseException
import java.time.temporal.ChronoUnit
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.buildClassSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * One instrument-reference document from ESMA FIRDS (one exists per trading venue and publication
 * snapshot — dedupe by ISIN, newest publication wins).
 *
 * GOTCHA: the index is schema-loose — `bnd_fixed_rate` arrives as a JSON NUMBER on some documents
 * and a STRING on others, so every field decodes leniently (a malformed field drops that doc, never
 * the whole response).
 */
@Serializable(with = FIRDSBondDocSerializer::class)
internal data class FIRDSBondDoc(
    val isin: String? = null,
    val fullName: String? = null,
    val maturityDate: String? = null,
    /** Coupon rate in percent. */
    val fixedRate: BigDecimal? = null,
    val publicationDate: String? = null,
)

internal object FIRDSBondDocSerializer : KSerializer<FIRDSBondDoc> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("FIRDSBondDoc")

    override fun deserialize(decoder: Decoder): FIRDSBondDoc {
        val json = decoder as? JsonDecoder ?: throw SerializationException("FIRDSBondDoc decodes from JSON only")
        val fields = json.decodeJsonElement() as? JsonObject ?: return FIRDSBondDoc()
        fun text(name: String): String? =
            (fields[name] as? JsonPrimitive)?.takeIf { it !== JsonNull && it.isString }?.content
        return FIRDSBondDoc(
            isin = text("isin"),
            fullName = text("gnr_full_name"),
            maturityDate = text("bnd_maturity_date"),
            fixedRate = (fields["bnd_fixed_rate"] as? JsonPrimitive)
                ?.takeIf { it !== JsonNull }?.content?.toBigDecimalOrNull(),
            publicationDate = text("publication_date"),
        )
    }

    override fun serialize(encoder: Encoder, value: FIRDSBondDoc): Unit =
        throw SerializationException("FIRDSBondDoc is decode-only")
}

/**
 * Pure functions mapping ESMA FIRDS reference docs and Bundesbank BBSSY price rows to domain types
 * for German federal securities.
 *
 * Bund/Bobl/Schatz pay ONE annual coupon on the maturity anniversary and have no amortization or
 * offers, so the schedule is generated locally. STRIPS, inflation linkers and discount bills are
 * excluded — different math. The issuer query also returns paper of other issuers (NRW, KfW,
 * corporates with maturity 9999-12-31; verified live 2026-11-04), so the name must also identify a
 * federal bond: see [isPlainFederalBond].
 */
internal object GermanBondParsing {
    /** The Bund's issuer LEI — the FIRDS list query key. */
    const val BUND_LEI = "529900AQBND3S6YJLY83"

    private val FACE = BigDecimal(100)

    /** Name markers of instruments that are NOT plain fixed-coupon bonds. */
    private val EXCLUDED_MARKERS = listOf(
        "DBRR", "DBRS", "DBRI", // STRIPS bodies/coupons, linkers
        "BUBILL", "UNV.SCHATZ", // discount money-market paper
        "O.ZINSSCH", "KUPONS PER", // stripped principal / coupon lines
        "STRIP", // "Bund STRIP 27", "Bund Kapitalstrip 40"
        "INFLATIONSINDEX",
    )

    /** First words of the names plain federal bonds actually carry. */
    private val FEDERAL_NAMES = setOf("DBR", "OBL", "BKO")

    /**
     * Long-form names. Only with a coupon: at zero they are STRIPS in this feed
     * ("Bundesrepublik Deutschland  Bond", rate 0), while real zero-coupon issues are named
     * "DBR 0 15/08/30".
     */
    private val FEDERAL_NAMES_WITH_COUPON = setOf("BUND", "BUNDESREP", "BUNDESREPUBLIK", "BUNDESOBL", "BUNDESSCHATZANW")

    /** FIRDS instants are UTC midnights, with or without fractional seconds. */
    fun parseDate(raw: String?): Instant? {
        if (raw.isNullOrEmpty()) return null
        return try {
            Instant.parse(raw)
        } catch (_: DateTimeParseException) {
            null
        }
    }

    fun isExcluded(name: String): Boolean {
        val upper = name.uppercase()
        return EXCLUDED_MARKERS.any { it in upper }
    }

    /** A plain fixed-coupon bond of the Federal Republic, judged by its name. */
    fun isPlainFederalBond(name: String, rate: BigDecimal): Boolean {
        if (isExcluded(name)) return false
        val word = name.uppercase().takeWhile { it.isLetter() }
        return word in FEDERAL_NAMES || (rate.signum() > 0 && word in FEDERAL_NAMES_WITH_COUPON)
    }

    /**
     * Outstanding fixed-coupon issues: per-venue docs deduped by ISIN (newest publication wins),
     * matured and non-vanilla rows dropped.
     */
    fun summaries(docs: List<FIRDSBondDoc>, now: Instant): List<BondSummary> {
        val newestByIsin = HashMap<String, FIRDSBondDoc>()
        for (doc in docs) {
            val isin = doc.isin?.takeIf { it.isNotEmpty() } ?: continue
            val name = doc.fullName ?: continue
            val rate = doc.fixedRate ?: continue
            if (!isPlainFederalBond(name, rate)) continue
            val maturity = parseDate(doc.maturityDate) ?: continue
            if (maturity <= now) continue
            val current = newestByIsin[isin]
            if (current != null && current.publicationDate.orEmpty() >= doc.publicationDate.orEmpty()) continue
            newestByIsin[isin] = doc
        }
        return newestByIsin.values
            .mapNotNull { summary(it, now) }
            .sortedBy { it.maturityDate ?: Instant.MAX }
    }

    fun summary(doc: FIRDSBondDoc, now: Instant): BondSummary? {
        val isin = doc.isin ?: return null
        val maturity = parseDate(doc.maturityDate) ?: return null
        val rate = doc.fixedRate ?: return null
        val schedule = schedule(maturity, rate, now)
        val paysCoupons = rate.signum() > 0
        return BondSummary(
            symbol = isin,
            isin = isin,
            displayName = displayName(doc.fullName.orEmpty(), rate, maturity),
            faceValue = FACE,
            currencyCode = "EUR",
            couponValue = rate.takeIf { paysCoupons }, // one annual coupon per 100 face
            couponPercent = rate,
            couponPeriodDays = if (paysCoupons) 365 else null,
            nextCouponDate = schedule.flows.firstOrNull { it.kind == BondCashFlow.Kind.COUPON && it.date > now }?.date,
            maturityDate = maturity,
            offerDate = null,
            buybackPrice = null,
            accruedInterest = accrued(schedule, rate, now),
            listingLevel = null,
            category = BondCategory.GOVERNMENT,
        )
    }

    /**
     * "Bund 2.5% · 08/2046" — built from reference data (the feed's names are inconsistent:
     * "DBR 0 15/11/27", "Bund 41", "Bundesobl.Ser.193…").
     */
    fun displayName(fullName: String, rate: BigDecimal, maturity: Instant): String {
        val upper = fullName.uppercase()
        val kind = when {
            "OBL" in upper -> "Bobl"
            "BKO" in upper || "SCHATZANW" in upper -> "Schatz"
            else -> "Bund"
        }
        val date = maturity.atZone(ZoneOffset.UTC)
        return "$kind ${rate.plainText()}% · ${date.monthValue.toString().padStart(2, '0')}/${date.year}"
    }

    /**
     * The schedule, generated: ONE coupon of the rate per 100 face each year on the maturity
     * anniversary, plus the principal. Reaches ~400 days into the past so НКД always has the
     * previous coupon to anchor on.
     */
    fun schedule(maturity: Instant, ratePercent: BigDecimal, now: Instant): BondSchedule {
        val coupons = if (ratePercent.signum() > 0) {
            val floor = minOf(now, maturity) - Duration.ofDays(400)
            val dates = ArrayList<Instant>()
            var cursor = maturity.atZone(ZoneOffset.UTC)
            while (cursor.toInstant() > floor) {
                dates += cursor.toInstant()
                cursor = cursor.minusYears(1)
            }
            dates.sorted().map { BondCashFlow(it, ratePercent, BondCashFlow.Kind.COUPON) }
        } else {
            emptyList()
        }
        return BondSchedule(
            coupons + BondCashFlow(maturity, FACE, BondCashFlow.Kind.PRINCIPAL),
            hasUndeterminedCoupons = false,
        )
    }

    /**
     * НКД per 100 face at [now]: the elapsed fraction of the running annual coupon, actual/actual
     * in whole calendar days (the ICMA convention).
     */
    fun accrued(schedule: BondSchedule, ratePercent: BigDecimal, now: Instant): BigDecimal? {
        if (ratePercent.signum() <= 0) return BigDecimal.ZERO
        val next = schedule.flows
            .firstOrNull { it.kind == BondCashFlow.Kind.COUPON && it.date > now }
            ?.date ?: return null
        val previous = next.atZone(ZoneOffset.UTC).minusYears(1).toInstant()
        if (previous > now) return BigDecimal.ZERO
        val periodDays = ChronoUnit.DAYS.between(previous, next)
        if (periodDays <= 0) return BigDecimal.ZERO
        val elapsedDays = ChronoUnit.DAYS.between(previous, now)
        return (ratePercent * BigDecimal.valueOf(elapsedDays)) over BigDecimal.valueOf(periodDays)
    }

    /**
     * Latest clean price (percent of face) + relative day change per ISIN from a BBSSY CSV.
     * Holiday observations ("." values) are skipped.
     */
    fun parsePrices(csv: String): Map<String, BondPrice> {
        val lines = csv.lineSequence().filter { it.isNotEmpty() }.toList()
        val header = lines.firstOrNull() ?: return emptyMap()
        val columns = header.split(";").map { it.trim('﻿', '"', ' ') }
        val isinIndex = columns.indexOf("BBK_SEIS_ISIN")
        val itemIndex = columns.indexOf("BBK_SEIS_ITEM")
        val dateIndex = columns.indexOf("TIME_PERIOD")
        val valueIndex = columns.indexOf("OBS_VALUE")
        if (minOf(isinIndex, itemIndex, dateIndex, valueIndex) < 0) return emptyMap()
        val maxIndex = maxOf(isinIndex, itemIndex, dateIndex, valueIndex)

        val seriesByIsin = HashMap<String, MutableList<Pair<String, BigDecimal>>>()
        for (line in lines.drop(1)) {
            val cells = line.split(";")
            if (cells.size <= maxIndex || cells[itemIndex] != "KCP") continue
            val value = cells[valueIndex].toBigDecimalOrNull()?.takeIf { it.signum() > 0 } ?: continue
            seriesByIsin.getOrPut(cells[isinIndex]) { ArrayList() } += cells[dateIndex] to value
        }

        return seriesByIsin.mapValues { (_, observations) ->
            val ordered = observations.sortedBy { it.first }.map { it.second }
            val last = ordered.last()
            val change = ordered.getOrNull(ordered.size - 2)?.let { previous ->
                ((last - previous) over previous) * FACE
            }
            BondPrice(last, change)
        }
    }
}

/**
 * Thin client over the public ESMA FIRDS Solr index — the EU's instrument reference register (exact
 * maturity dates and coupon rates per ISIN, which the Bundesbank price feed lacks). Free and
 * unauthenticated.
 *
 * GOTCHA (verified live 2026-07-07): the Solr `NOW` keyword matches nothing on this index — date
 * ranges must use explicit ISO instants.
 * GOTCHA: ESMA's Solr intermittently answers 5xx (504 under load even for queries that normally take
 * <1s) — transient failures are retried; do NOT "fix" this by reshaping the query.
 */
class FIRDSClient(private val transport: HttpTransport = OkHttpTransport.shared) {

    /**
     * Every not-yet-matured bond of one issuer (by LEI), one doc per ISIN (Solr grouping collapses
     * the per-venue duplicates server-side).
     */
    internal suspend fun fetchIssuerBonds(lei: String, maturedAfter: Instant): List<FIRDSBondDoc> {
        val instant = maturedAfter.truncatedTo(ChronoUnit.SECONDS)
        val body = fetch(
            listOf(
                "q" to "lei:$lei AND type_s:parent AND bnd_maturity_date:[$instant TO *]",
                "rows" to "400",
                "fl" to FIELDS,
                "group" to "true",
                "group.field" to "isin",
                "group.limit" to "1",
                "sort" to "publication_date desc",
            ),
        )
        return decodingOffMain {
            ExchangeJson.decodeFromString<GroupedResponse>(body).grouped.isin.groups.flatMap { it.doclist.docs }
        }
    }

    /** Every venue/snapshot doc of one ISIN (caller picks the newest). */
    internal suspend fun fetchBond(isin: String): List<FIRDSBondDoc> {
        val body = fetch(
            listOf(
                "q" to "isin:$isin AND type_s:parent",
                "rows" to "10",
                "fl" to FIELDS,
                "sort" to "publication_date desc",
            ),
        )
        return decodingOffMain { ExchangeJson.decodeFromString<PlainResponse>(body).response.docs }
    }

    private suspend fun fetch(query: List<Pair<String, String>>): String {
        val url = buildUrl(BASE_URL, query = query + ("wt" to "json"))
        return transport
            .getRetrying(url, mapOf("Accept" to "application/json"), attempts = 3, unavailable = "FIRDS unavailable")
            .requireSuccess().body
    }

    @Serializable
    private data class DocList(val docs: List<FIRDSBondDoc>)

    @Serializable
    private data class PlainResponse(val response: DocList)

    @Serializable
    private data class GroupedResponse(val grouped: Grouped)

    @Serializable
    private data class Grouped(val isin: GroupField)

    @Serializable
    private data class GroupField(val groups: List<Group>)

    @Serializable
    private data class Group(val doclist: DocList)

    private companion object {
        const val BASE_URL = "https://registers.esma.europa.eu/solr/esma_registers_firds/select"
        const val FIELDS = "isin,gnr_full_name,bnd_maturity_date,bnd_fixed_rate,publication_date"
    }
}

/**
 * Thin client over the Bundesbank open statistics API (SDMX REST), dataset BBSSY — daily prices of
 * listed Federal securities by ISIN. Free and unauthenticated.
 *
 * GOTCHAS (verified live 2026-07-07):
 * - The API is picky about `Accept`: anything but an exact SDMX media type gets HTTP 406.
 * - `lastNObservations` is ignored — bound the response with `startPeriod`.
 * - Series key: D.{ITEM}.EUR.{CLASS}.{ISIN}.{RATING}; ITEM `KCP` = clean price in percent of face,
 *   `KDP` = dirty price; `+` ORs values inside a dimension, an empty position wildcards it.
 * - Non-trading days come as observations with value "." — skip them.
 */
class BundesbankClient(private val transport: HttpTransport = OkHttpTransport.shared) {

    /**
     * Raw CSV of daily CLEAN prices (percent of face) for the ISINs since [startPeriod] — one
     * batched request for the whole watch list. A 404 means none of the series exist (e.g. brand-new
     * ISINs the Bundesbank does not track yet): that's "no prices", not an error.
     */
    internal suspend fun fetchCleanPrices(isins: List<String>, startPeriod: String): String {
        val key = "D.KCP.EUR..${isins.joinToString("+")}."
        val response = transport.getRetrying(
            buildUrl(BASE_URL, key, listOf("startPeriod" to startPeriod)),
            mapOf("Accept" to "application/vnd.sdmx.data+csv;version=1.0.0"),
            attempts = 2,
            unavailable = "Bundesbank unavailable",
        )
        return if (response.status == 404) "" else response.requireSuccess().body
    }

    private companion object {
        const val BASE_URL = "https://api.statistiken.bundesbank.de/rest/data/BBSSY/"
    }
}

/**
 * German federal securities (Bund/Bobl/Schatz). Reference data comes from ESMA FIRDS (exact
 * maturities and coupons), daily prices from the Bundesbank BBSSY dataset. Yields follow the ICMA
 * effective-annual convention.
 */
internal class GermanBonds(
    private val firds: FIRDSClient,
    private val bundesbank: BundesbankClient,
) : BondProviding {

    override suspend fun fetchBonds(): List<BondSummary> {
        val now = Instant.now()
        return GermanBondParsing.summaries(firds.fetchIssuerBonds(GermanBondParsing.BUND_LEI, now), now)
    }

    override suspend fun fetchBond(symbol: String): BondSummary? =
        GermanBondParsing.summaries(firds.fetchBond(symbol), Instant.now()).firstOrNull()

    override suspend fun fetchBondSchedule(symbol: String): BondSchedule {
        val summary = fetchBond(symbol)
        val maturity = summary?.maturityDate
        val rate = summary?.couponPercent
        if (maturity == null || rate == null) throw ExchangeError.InstrumentNotFound(symbol)
        return GermanBondParsing.schedule(maturity, rate, Instant.now())
    }

    override suspend fun fetchBondPrices(symbols: List<String>): Map<String, BondPrice> {
        if (symbols.isEmpty()) return emptyMap()
        // A ~10-day window guarantees a last price plus the prior trading day for the change,
        // across weekends and holidays.
        val start = Instant.now().minus(Duration.ofDays(10)).atZone(ZoneOffset.UTC).toLocalDate()
        return GermanBondParsing.parsePrices(bundesbank.fetchCleanPrices(symbols, start.toString()))
    }
}
