package com.mesterra.tradersuite.exchange

import com.mesterra.tradersuite.core.options.OptionType
import java.math.BigDecimal
import java.time.DateTimeException
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.concurrent.ConcurrentHashMap
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.nullable
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive

/**
 * A quote field of the undocumented Cboe feed: the exact decimal, or null for anything malformed.
 * A bad cell must lose only its own value, not the whole ~13 MB chain.
 */
internal object LenientDecimalSerializer : KSerializer<BigDecimal?> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("LenientDecimal", PrimitiveKind.STRING).nullable

    override fun deserialize(decoder: Decoder): BigDecimal? {
        val json = decoder as? JsonDecoder ?: throw SerializationException("LenientDecimal decodes from JSON only")
        val element = json.decodeJsonElement() as? JsonPrimitive ?: return null
        return if (element === JsonNull) null else element.content.toBigDecimalOrNull()
    }

    override fun serialize(encoder: Encoder, value: BigDecimal?): Unit =
        throw SerializationException("LenientDecimal is decode-only")
}

/**
 * One option row from Cboe's delayed-quotes chain feed. The instrument is encoded as an OCC symbol
 * ("SPX260717C04575000"); quote fields are ~15-minute-delayed.
 */
@Serializable
internal data class CboeOptionRow(
    val option: String,
    @Serializable(with = LenientDecimalSerializer::class) val bid: BigDecimal? = null,
    @Serializable(with = LenientDecimalSerializer::class) val ask: BigDecimal? = null,
    @SerialName("last_trade_price")
    @Serializable(with = LenientDecimalSerializer::class)
    val lastTradePrice: BigDecimal? = null,
)

/** The chain document: every listed option of one underlying. */
@Serializable
internal data class CboeChainDocument(val data: Payload) {
    @Serializable
    data class Payload(val options: List<CboeOptionRow>)
}

@Serializable
private data class CboeQuoteDocument(val data: Payload) {
    @Serializable
    data class Payload(
        @SerialName("current_price")
        @Serializable(with = LenientDecimalSerializer::class)
        val currentPrice: BigDecimal? = null,
    )
}

/**
 * Pure functions mapping Cboe delayed-quotes documents to domain types.
 *
 * OCC symbol anatomy, parsed FROM THE END (the root's length varies: "SPX" vs weekly "SPXW"):
 * …root + yymmdd + C|P + strike×1000 in 8 digits, e.g. "SPXW260717C04575000" = SPXW, 2026-07-17,
 * call, strike 4575.
 */
internal object CboeParsing {
    /**
     * Cboe has no "list all underlyings" endpoint — the board is a curated list of the most liquid
     * option underlyings. Indices carry the feed's "_" prefix; the display name is what the row shows.
     */
    val curatedUnderlyings: List<OptionUnderlying> = listOf(
        OptionUnderlying("_SPX", "S&P 500 Index (SPX)"),
        OptionUnderlying("_XSP", "Mini-SPX Index (XSP)"),
        OptionUnderlying("SPY", "SPDR S&P 500 ETF"),
        OptionUnderlying("QQQ", "Invesco Nasdaq-100 ETF"),
        OptionUnderlying("IWM", "iShares Russell 2000 ETF"),
        OptionUnderlying("GLD", "SPDR Gold Shares"),
        OptionUnderlying("AAPL", "Apple"),
        OptionUnderlying("MSFT", "Microsoft"),
        OptionUnderlying("NVDA", "NVIDIA"),
        OptionUnderlying("TSLA", "Tesla"),
        OptionUnderlying("AMZN", "Amazon"),
        OptionUnderlying("META", "Meta Platforms"),
        OptionUnderlying("GOOGL", "Alphabet"),
    )

    /** US equity/index options expire on their date's New York close. */
    val zone: ZoneId = ZoneId.of("America/New_York")
    private const val CLOSE_HOUR = 16
    private val HALF = BigDecimal("0.5")

    /** One parsed OCC symbol. */
    data class OCCSymbol(val root: String, val expiration: Instant, val type: OptionType, val strike: BigDecimal)

    /** Parse an OCC option symbol from the end (variable-length root). */
    fun parseOCC(symbol: String): OCCSymbol? {
        if (symbol.length <= 15) return null
        val strikePart = symbol.takeLast(8)
        val datePart = symbol.dropLast(9).takeLast(6)
        val root = symbol.dropLast(15)
        if (!strikePart.all(Char::isDigit) || !datePart.all(Char::isDigit)) return null
        val type = when (symbol[symbol.length - 9]) {
            'C' -> OptionType.CALL
            'P' -> OptionType.PUT
            else -> return null
        }
        val expiration = expirationOf(datePart) ?: return null
        // Thousandths by definition: exact without a division.
        return OCCSymbol(root, expiration, type, BigDecimal.valueOf(strikePart.toLong(), 3))
    }

    // A chain is 30k rows over a few dozen dates, and java.time zone math costs real time per row on a
    // phone.
    private val expirations = ConcurrentHashMap<String, Instant>()

    private fun expirationOf(datePart: String): Instant? {
        expirations[datePart]?.let { return it }
        return try {
            LocalDate.of(
                2000 + datePart.take(2).toInt(),
                datePart.substring(2, 4).toInt(),
                datePart.takeLast(2).toInt(),
            ).atTime(CLOSE_HOUR, 0).atZone(zone).toInstant().also { expirations[datePart] = it }
        } catch (_: DateTimeException) {
            null
        }
    }

    private val expirationLabels = ConcurrentHashMap<Instant, String>()

    /**
     * The chain of one underlying. Premiums are quoted in USD per share with a 100× contract
     * multiplier — minStep 0.01 / stepPrice 1 makes the app's point value (stepPrice/minStep)
     * exactly 100. No margins: these are premium-style options (buyers pay the premium upfront;
     * short sizing is honestly unavailable without a margin figure).
     */
    fun summaries(underlying: String, document: CboeChainDocument): List<OptionSummary> =
        document.data.options.mapNotNull { row ->
            val occ = parseOCC(row.option) ?: return@mapNotNull null
            OptionSummary(
                symbol = row.option,
                displayName = displayName(occ),
                type = occ.type,
                strike = occ.strike,
                underlyingSymbol = underlying,
                underlyingFamily = underlying,
                expiration = occ.expiration,
                minStep = BigDecimal("0.01"),
                stepPrice = BigDecimal.ONE,
                marginBuy = null,
                marginSell = null,
                exchangeFeePerSide = BigDecimal.ZERO,
                exerciseFee = BigDecimal.ZERO,
                referencePremium = referencePremium(row),
            )
        }

    /** "SPXW 4575 C · 2026-07-17" — locale-neutral, built from the OCC parts. */
    fun displayName(occ: OCCSymbol): String {
        val date = expirationLabels.getOrPut(occ.expiration) { occ.expiration.atZone(zone).toLocalDate().toString() }
        val letter = if (occ.type == OptionType.CALL) "C" else "P"
        return "${occ.root} ${occ.strike.plainText()} $letter · $date"
    }

    /**
     * Delayed mid of bid/ask, else the last trade; null when the row has neither (zeros mean
     * "no quote" in this feed).
     */
    fun referencePremium(row: CboeOptionRow): BigDecimal? {
        val bid = row.bid
        val ask = row.ask
        if (bid != null && ask != null && bid.signum() > 0 && ask.signum() > 0) return (bid + ask) * HALF
        return row.lastTradePrice?.takeIf { it.signum() > 0 }
    }
}

/**
 * Thin client over Cboe's public delayed-quotes CDN (`cdn.cboe.com/api/global/delayed_quotes/`).
 * Free and unauthenticated; data is delayed ~15 minutes. Served by Cboe itself and stable for
 * years, but NOT a documented API — parse defensively.
 *
 * Symbols: indices are prefixed with "_" ("_SPX", "_XSP"), equities/ETFs are plain tickers. A chain
 * document for SPX is ~13 MB (~30k rows) — always fetch per underlying, never in bulk.
 */
class CboeClient(private val transport: HttpTransport = OkHttpTransport.shared) {

    /** The full option chain of one underlying. */
    internal suspend fun fetchChain(symbol: String): CboeChainDocument {
        val body = fetch("options/$symbol.json")
        return decodingOffMain { ExchangeJson.decodeFromString(body) }
    }

    /** The underlying's delayed price alone — a tiny document. */
    internal suspend fun fetchQuote(symbol: String): BigDecimal? {
        val body = fetch("quotes/$symbol.json")
        return decodingOffMain { ExchangeJson.decodeFromString<CboeQuoteDocument>(body).data.currentPrice }
    }

    private suspend fun fetch(path: String): String {
        val response = transport.get(buildUrl(BASE_URL, path), mapOf("Accept" to "application/json"))
        // 404 = Cboe doesn't serve this underlying.
        if (response.status == 404) throw ExchangeError.InstrumentNotFound(path)
        return response.requireSuccess().body
    }

    private companion object {
        const val BASE_URL = "https://cdn.cboe.com/api/global/delayed_quotes/"
    }
}

/**
 * US index/equity options over Cboe's public delayed-quotes CDN. The board is a curated list of
 * liquid underlyings; each chain is one per-underlying fetch. Quotes are only REFERENCE material —
 * premiums stay typed manually, the app's native mode.
 */
internal class CboeOptions(private val client: CboeClient) : OptionChainProviding {

    /** Static and instant: no "list everything" endpoint, and counts load with the chain instead. */
    override suspend fun fetchOptionUnderlyings(): List<OptionUnderlying> = CboeParsing.curatedUnderlyings

    override suspend fun fetchOptionChain(underlyingAsset: String): List<OptionSummary> {
        val document = client.fetchChain(underlyingAsset)
        return decodingOffMain { CboeParsing.summaries(underlyingAsset, document) }
    }

    override suspend fun fetchUnderlyingPrice(symbol: String): BigDecimal? =
        client.fetchQuote(symbol)?.takeIf { it.signum() > 0 }
}
