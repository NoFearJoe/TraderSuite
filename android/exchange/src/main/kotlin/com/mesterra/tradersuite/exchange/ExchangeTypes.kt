package com.mesterra.tradersuite.exchange

import com.mesterra.tradersuite.core.ContractSpec
import java.time.Instant
import java.time.ZoneId

sealed class ExchangeError(message: String) : Exception(message) {
    data class Network(override val message: String) : ExchangeError(message)
    data class Decoding(override val message: String) : ExchangeError(message)
    data class InstrumentNotFound(val symbol: String) : ExchangeError("instrument not found: $symbol")
}

/** Supported exchanges. Adding one starts here plus a new [ExchangeAdapter]. */
enum class ExchangeID(
    /** Stable identifier for persistence; matches the iOS raw value. */
    val rawValue: String,
    /** ISO-ish currency the exchange settles in (used for deposits & display). */
    val currencyCode: String,
    val displayName: String,
    /** Emoji flag of the exchange's home country, for compact display. */
    val flag: String,
    /**
     * Where the exchange's contract dates are calendar days: futures expirations are midnights of
     * this zone, so that's the only zone they read correctly in.
     */
    val zone: ZoneId,
) {
    /** CME Group: CME, CBOT, NYMEX, COMEX. */
    CME("cme", "USD", "CME", "🇺🇸", ZoneId.of("America/Chicago")),

    /** Eurex: the European derivatives exchange (Frankfurt). */
    EUREX("eurex", "EUR", "EUREX", "🇪🇺", ZoneId.of("Europe/Berlin")),

    /** Russian exchange. */
    MOEX("moex", "RUB", "MOEX", "🇷🇺", ZoneId.of("Europe/Moscow")),

    /** SGX: Singapore Exchange — pan-Asian international futures (USD settled). */
    SGX("sgx", "USD", "SGX", "🇸🇬", ZoneId.of("Asia/Singapore"));

    companion object {
        fun fromRawValue(raw: String): ExchangeID? = entries.firstOrNull { it.rawValue == raw }
    }
}

/**
 * Lightweight description of a tradable instrument, returned when listing.
 * Full numeric specs are fetched separately as [ContractSpec].
 */
data class InstrumentSummary(
    /** E.g. "Si-3.25". */
    val symbol: String,
    /** E.g. "Si" — what a watchlist tracks across rollovers. */
    val family: String,
    val displayName: String,
    val isPerpetual: Boolean,
    /** Null for perpetual contracts. */
    val expiration: Instant?,
    /** Artwork, when the exchange supplies one; callers show no icon otherwise. */
    val iconUrl: String? = null,
)

/** The seam every exchange integration must implement. */
interface ExchangeAdapter {
    val exchangeID: ExchangeID

    /** List instruments available to trade on this exchange. */
    suspend fun fetchInstruments(): List<InstrumentSummary>

    /** Numeric specification (tick size, step price, margin, fees) for one symbol. */
    suspend fun fetchSpec(symbol: String): ContractSpec

    /**
     * Current front (non-expired) contract for an instrument family — used to roll a watchlist
     * forward after expiration. Throws for perpetual families.
     */
    suspend fun resolveFrontContract(family: String): ContractSpec =
        fetchSpec(frontInstrument(family).symbol)
}

/** Exchange-agnostic instrument selection used by watchlist/rollover. */
object InstrumentSelection {
    /**
     * The nearest non-expired contract for a family — the rollover target.
     * Perpetual instruments are excluded (they never roll).
     */
    fun frontContract(instruments: List<InstrumentSummary>, family: String, now: Instant): InstrumentSummary? =
        instruments
            .filter { it.family == family && !it.isPerpetual }
            .filter { (it.expiration ?: Instant.MAX) >= now }
            .minByOrNull { it.expiration ?: Instant.MAX }
}

/** Resolve the current front instrument (symbol + expiration) for a family. */
suspend fun ExchangeAdapter.frontInstrument(family: String, now: Instant = Instant.now()): InstrumentSummary =
    InstrumentSelection.frontContract(fetchInstruments(), family, now)
        ?: throw ExchangeError.InstrumentNotFound(family)
