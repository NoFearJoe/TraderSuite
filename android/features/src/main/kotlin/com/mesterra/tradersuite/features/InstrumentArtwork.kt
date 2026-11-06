package com.mesterra.tradersuite.features

import androidx.annotation.StringRes

/** What a locally-generated instrument icon shows; mapped to a real icon and colour in the UI. */
enum class ArtworkGlyph {
    OIL, GAS, METAL, BITCOIN, ETHER, DOLLAR, EURO, YEN, POUND, CHART_LINE, CHART_BAR, BANK, ORE, CROP,
}

/** The icon's tint: material- and brand-accurate where system colours would wash out. */
enum class ArtworkTint(val argb: Long) {
    NEUTRAL(0xFF607D8B),
    BLUE(0xFF2196F3),
    GREEN(0xFF4CAF50),
    RED(0xFFF44336),
    INDIGO(0xFF3F51B5),
    PINK(0xFFE91E63),
    PURPLE(0xFF9C27B0),
    CYAN(0xFF00BCD4),
    ORANGE(0xFFFF9800),
    TEAL(0xFF009688),
    YELLOW(0xFFFBC02D),
    BROWN(0xFF795548),
    GRAY(0xFF9E9E9E),
    GOLD(0xFFD4AF37),
    SILVER(0xFFC0C0C0),
    PLATINUM(0xFF99A3AB),
    PALLADIUM(0xFFB8BFC7),
    COPPER(0xFFB87333),
    BITCOIN(0xFFF7931A),
    ETHEREUM(0xFF627EEA),
}

/**
 * A locally-generated icon and human-readable name for an instrument family: the popular MOEX FORTS
 * families, CME, Eurex and SGX products, and a neutral fallback for anything unrecognised.
 */
data class InstrumentArtwork(
    val glyph: ArtworkGlyph,
    val tint: ArtworkTint,
    /** Human-readable instrument name; null falls back to the family code. */
    @param:StringRes val title: Int? = null,
    /** One-line description of the underlying; null when unknown. */
    @param:StringRes val summary: Int? = null,
    /** The family code is unrecognised: callers render a letter placeholder instead. */
    val isFallback: Boolean = false,
) {
    companion object {
        private fun art(glyph: ArtworkGlyph, tint: ArtworkTint, title: Int, summary: Int) =
            InstrumentArtwork(glyph, tint, title, summary)

        /** Pick artwork for a family code (e.g. "BR", "GOLD", "Si"). Case-insensitive. */
        fun forFamily(family: String): InstrumentArtwork = when (family.uppercase()) {
            // Energy
            "BR", "BRM", "BRENT" -> art(ArtworkGlyph.OIL, ArtworkTint.NEUTRAL, R.string.instrument_brent_oil, R.string.instrument_brent_oil_desc)
            "CL", "WTI", "OIL" -> art(ArtworkGlyph.OIL, ArtworkTint.NEUTRAL, R.string.instrument_wti_oil, R.string.instrument_wti_oil_desc)
            "NG", "GAS", "NATGAS" -> art(ArtworkGlyph.GAS, ArtworkTint.BLUE, R.string.instrument_natural_gas, R.string.instrument_natural_gas_desc)
            // Precious & industrial metals.
            // NOTE: "SI" is also MOEX's USD/RUB family code, so CME silver shows a dollar icon.
            "GC", "GOLD", "GOLDM", "GLDRUBTOM", "GD", "GLD" -> art(ArtworkGlyph.METAL, ArtworkTint.GOLD, R.string.instrument_gold, R.string.instrument_gold_desc)
            "SILV", "SV", "SVM", "SLVRUBTOM", "SILVER", "SLV" -> art(ArtworkGlyph.METAL, ArtworkTint.SILVER, R.string.instrument_silver, R.string.instrument_silver_desc)
            "PLT", "PLTM", "PLATINUM", "PL", "PLM" -> art(ArtworkGlyph.METAL, ArtworkTint.PLATINUM, R.string.instrument_platinum, R.string.instrument_platinum_desc)
            "PA", "PD", "PLD", "PALLADIUM" -> art(ArtworkGlyph.METAL, ArtworkTint.PALLADIUM, R.string.instrument_palladium, R.string.instrument_palladium_desc)
            "HG", "CU", "COPPER" -> art(ArtworkGlyph.METAL, ArtworkTint.COPPER, R.string.instrument_copper, R.string.instrument_copper_desc)
            // Crypto (CME)
            "BTC", "MBT", "XBT", "BITCOIN" -> art(ArtworkGlyph.BITCOIN, ArtworkTint.BITCOIN, R.string.instrument_bitcoin, R.string.instrument_bitcoin_desc)
            "ETH", "MET", "ETHER", "ETHEREUM" -> art(ArtworkGlyph.ETHER, ArtworkTint.ETHEREUM, R.string.instrument_ethereum, R.string.instrument_ethereum_desc)
            // Currencies (MOEX). "SI" is the ASSETCODE of USD/RUB futures (e.g. SiH26).
            "SI", "USD", "USDRUB", "USDRUBTOM" -> art(ArtworkGlyph.DOLLAR, ArtworkTint.GREEN, R.string.instrument_usd_rub, R.string.instrument_usd_rub_desc)
            "EU", "EURRUB", "EURRUBTOM" -> art(ArtworkGlyph.EURO, ArtworkTint.BLUE, R.string.instrument_eur_rub, R.string.instrument_eur_rub_desc)
            "CNY", "CNYRUBTOM", "YUAN", "CR", "UCNY", "MOEXCNY" -> art(ArtworkGlyph.YEN, ArtworkTint.RED, R.string.instrument_cny_rub, R.string.instrument_cny_rub_desc)
            // Currencies: FX (CME 6x codes + MOEX aliases)
            "6E", "ED", "EUR", "EURUSD" -> art(ArtworkGlyph.EURO, ArtworkTint.BLUE, R.string.instrument_eur_usd, R.string.instrument_eur_usd_desc)
            "6B", "GBPU", "GBP", "BP" -> art(ArtworkGlyph.POUND, ArtworkTint.INDIGO, R.string.instrument_gbp_usd, R.string.instrument_gbp_usd_desc)
            "JP", "JPY" -> art(ArtworkGlyph.YEN, ArtworkTint.PINK, R.string.instrument_jpy_rub, R.string.instrument_jpy_rub_desc)
            "6J" -> art(ArtworkGlyph.YEN, ArtworkTint.PINK, R.string.instrument_jpy_usd, R.string.instrument_jpy_usd_desc)
            // Indices (MOEX)
            "RTS", "RTSM", "RI", "RTSI" -> art(ArtworkGlyph.CHART_LINE, ArtworkTint.INDIGO, R.string.instrument_rts_index, R.string.instrument_rts_index_desc)
            "MIX", "MIXM", "MX", "MXI", "IMOEX" -> art(ArtworkGlyph.CHART_BAR, ArtworkTint.PURPLE, R.string.instrument_moex_index, R.string.instrument_moex_index_desc)
            // Indices (CME)
            "ES", "MES" -> art(ArtworkGlyph.CHART_LINE, ArtworkTint.BLUE, R.string.instrument_sp500, R.string.instrument_sp500_desc)
            "NQ", "MNQ" -> art(ArtworkGlyph.CHART_LINE, ArtworkTint.CYAN, R.string.instrument_nasdaq100, R.string.instrument_nasdaq100_desc)
            "RTY" -> art(ArtworkGlyph.CHART_LINE, ArtworkTint.ORANGE, R.string.instrument_russell2000, R.string.instrument_russell2000_desc)
            "YM" -> art(ArtworkGlyph.CHART_BAR, ArtworkTint.INDIGO, R.string.instrument_dow_jones, R.string.instrument_dow_jones_desc)
            // US Treasuries (CBOT)
            "ZB" -> art(ArtworkGlyph.BANK, ArtworkTint.BLUE, R.string.instrument_tbond30y, R.string.instrument_tbond30y_desc)
            "ZN" -> art(ArtworkGlyph.BANK, ArtworkTint.TEAL, R.string.instrument_tnote10y, R.string.instrument_tnote10y_desc)
            // Indices (Eurex)
            "FESX" -> art(ArtworkGlyph.CHART_LINE, ArtworkTint.BLUE, R.string.instrument_eurostoxx50, R.string.instrument_eurostoxx50_desc)
            "FDAX" -> art(ArtworkGlyph.CHART_BAR, ArtworkTint.RED, R.string.instrument_dax, R.string.instrument_dax_desc)
            "FDXS" -> art(ArtworkGlyph.CHART_BAR, ArtworkTint.ORANGE, R.string.instrument_dax_mini, R.string.instrument_dax_desc)
            // German yield curve (Eurex)
            "FGBL" -> art(ArtworkGlyph.BANK, ArtworkTint.INDIGO, R.string.instrument_bund, R.string.instrument_bund_desc)
            "FGBM" -> art(ArtworkGlyph.BANK, ArtworkTint.PURPLE, R.string.instrument_bobl, R.string.instrument_bobl_desc)
            "FGBS" -> art(ArtworkGlyph.BANK, ArtworkTint.TEAL, R.string.instrument_schatz, R.string.instrument_schatz_desc)
            // SGX
            "CN" -> art(ArtworkGlyph.CHART_BAR, ArtworkTint.RED, R.string.instrument_china_a50, R.string.instrument_china_a50_desc)
            "NK" -> art(ArtworkGlyph.CHART_LINE, ArtworkTint.PINK, R.string.instrument_nikkei225, R.string.instrument_nikkei225_desc)
            "FEF" -> art(ArtworkGlyph.ORE, ArtworkTint.BROWN, R.string.instrument_iron_ore, R.string.instrument_iron_ore_desc)
            // Agriculture
            "ZW", "W", "WHEAT" -> art(ArtworkGlyph.CROP, ArtworkTint.GREEN, R.string.instrument_wheat, R.string.instrument_wheat_desc)
            "SUGR", "SUGAR", "SU" -> art(ArtworkGlyph.CROP, ArtworkTint.PINK, R.string.instrument_sugar, R.string.instrument_sugar_desc)
            "ZC", "CORN" -> art(ArtworkGlyph.CROP, ArtworkTint.YELLOW, R.string.instrument_corn, R.string.instrument_corn_desc)
            // Blue-chip equities (MOEX): an icon, but the family code stays the name.
            "SBRF", "SBER", "SBPR", "GAZR", "GAZP", "LKOH", "ROSN",
            "VTBR", "GMKN", "MGNT", "MTSI", "AFLT", "YNDX", "TATN", "NLMK",
            -> InstrumentArtwork(ArtworkGlyph.BANK, ArtworkTint.TEAL)
            else -> InstrumentArtwork(ArtworkGlyph.CHART_LINE, ArtworkTint.GRAY, isFallback = true)
        }
    }
}
