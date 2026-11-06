package com.mesterra.tradersuite.features

import com.mesterra.tradersuite.exchange.ExchangeID

/**
 * Which exchanges this device is offered. MOEX is reserved for users who live in Russia (device
 * region "RU") or whose primary device language is Russian; CME / Eurex / SGX are offered
 * everywhere. Pure over its inputs; the registry registers only what's available, and every screen
 * lists exchanges from the registry, so an unavailable exchange never shows up in a switcher.
 */
object ExchangeAvailabilityPolicy {
    /** [preferredLanguage] is a BCP-47 identifier ("ru", "ru-RU", "ru_RU"). */
    fun isMoexAvailable(region: String, preferredLanguage: String?): Boolean =
        region.uppercase() == "RU" || languageCode(preferredLanguage) == "ru"

    fun availableExchanges(region: String, preferredLanguage: String?): List<ExchangeID> {
        val moex = isMoexAvailable(region, preferredLanguage)
        return ExchangeID.entries.filter { it != ExchangeID.MOEX || moex }
    }

    /** The language subtag of a BCP-47 / POSIX identifier, lowercased. */
    internal fun languageCode(identifier: String?): String? =
        identifier?.split('-', '_')?.firstOrNull()?.takeIf { it.isNotEmpty() }?.lowercase()

    /** The exchange to preselect on first launch, by device region. */
    fun defaultExchange(region: String): ExchangeID = when (region.uppercase()) {
        "RU" -> ExchangeID.MOEX
        in EURO_AREA_REGIONS -> ExchangeID.EUREX
        in ASIA_PACIFIC_REGIONS -> ExchangeID.SGX
        else -> ExchangeID.CME
    }

    /** Euro-area (and closely-tied) regions whose traders are nearest to Eurex. */
    internal val EURO_AREA_REGIONS = setOf(
        "DE", "FR", "IT", "ES", "NL", "BE", "AT", "PT", "IE", "FI",
        "GR", "SK", "SI", "LU", "LV", "LT", "EE", "CY", "MT", "CH",
    )

    /** Asia-Pacific regions whose traders are nearest to SGX's international book. */
    private val ASIA_PACIFIC_REGIONS = setOf(
        "SG", "MY", "HK", "CN", "ID", "TH", "PH", "VN", "TW", "JP", "KR", "IN", "AU", "NZ",
    )
}
