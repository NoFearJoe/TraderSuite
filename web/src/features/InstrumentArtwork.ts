/**
 * A locally-generated icon and human-readable name for an instrument family (Android
 * `InstrumentArtwork.kt`): the popular MOEX FORTS families, CME, Eurex and SGX products, and a neutral
 * fallback for anything unrecognised. Titles and summaries are string keys.
 */
export type ArtworkGlyph =
  | 'OIL' | 'GAS' | 'METAL' | 'BITCOIN' | 'ETHER' | 'DOLLAR' | 'EURO' | 'YEN' | 'POUND'
  | 'CHART_LINE' | 'CHART_BAR' | 'BANK' | 'ORE' | 'CROP'

/** The icon's tint: material- and brand-accurate where system colours would wash out. */
export const ArtworkTint = {
  NEUTRAL: '#607d8b',
  BLUE: '#2196f3',
  GREEN: '#4caf50',
  RED: '#f44336',
  INDIGO: '#3f51b5',
  PINK: '#e91e63',
  PURPLE: '#9c27b0',
  CYAN: '#00bcd4',
  ORANGE: '#ff9800',
  TEAL: '#009688',
  YELLOW: '#fbc02d',
  BROWN: '#795548',
  GRAY: '#9e9e9e',
  GOLD: '#d4af37',
  SILVER: '#c0c0c0',
  PLATINUM: '#99a3ab',
  PALLADIUM: '#b8bfc7',
  COPPER: '#b87333',
  BITCOIN: '#f7931a',
  ETHEREUM: '#627eea',
} as const
export type ArtworkTint = keyof typeof ArtworkTint

export interface InstrumentArtwork {
  readonly glyph: ArtworkGlyph
  readonly tint: ArtworkTint
  /** String key of the human-readable name; null falls back to the family code. */
  readonly title: string | null
  /** String key of a one-line description of the underlying; null when unknown. */
  readonly summary: string | null
  /** The family code is unrecognised: callers render a letter placeholder instead. */
  readonly isFallback: boolean
}

const art = (glyph: ArtworkGlyph, tint: ArtworkTint, title: string | null = null, summary: string | null = null): InstrumentArtwork =>
  ({ glyph, tint, title, summary, isFallback: false })

const TABLE = new Map<string, InstrumentArtwork>()
const add = (codes: string[], artwork: InstrumentArtwork) => codes.forEach((code) => TABLE.set(code, artwork))

// Energy
add(['BR', 'BRM', 'BRENT'], art('OIL', 'NEUTRAL', 'instrument_brent_oil', 'instrument_brent_oil_desc'))
add(['CL', 'WTI', 'OIL'], art('OIL', 'NEUTRAL', 'instrument_wti_oil', 'instrument_wti_oil_desc'))
add(['NG', 'GAS', 'NATGAS'], art('GAS', 'BLUE', 'instrument_natural_gas', 'instrument_natural_gas_desc'))
// Precious & industrial metals.
// NOTE: "SI" is also MOEX's USD/RUB family code, so CME silver shows a dollar icon.
add(['GC', 'GOLD', 'GOLDM', 'GLDRUBTOM', 'GD', 'GLD'], art('METAL', 'GOLD', 'instrument_gold', 'instrument_gold_desc'))
add(['SILV', 'SV', 'SVM', 'SLVRUBTOM', 'SILVER', 'SLV'], art('METAL', 'SILVER', 'instrument_silver', 'instrument_silver_desc'))
add(['PLT', 'PLTM', 'PLATINUM', 'PL', 'PLM'], art('METAL', 'PLATINUM', 'instrument_platinum', 'instrument_platinum_desc'))
add(['PA', 'PD', 'PLD', 'PALLADIUM'], art('METAL', 'PALLADIUM', 'instrument_palladium', 'instrument_palladium_desc'))
add(['HG', 'CU', 'COPPER'], art('METAL', 'COPPER', 'instrument_copper', 'instrument_copper_desc'))
// Crypto (CME)
add(['BTC', 'MBT', 'XBT', 'BITCOIN'], art('BITCOIN', 'BITCOIN', 'instrument_bitcoin', 'instrument_bitcoin_desc'))
add(['ETH', 'MET', 'ETHER', 'ETHEREUM'], art('ETHER', 'ETHEREUM', 'instrument_ethereum', 'instrument_ethereum_desc'))
// Currencies (MOEX). "SI" is the ASSETCODE of USD/RUB futures (e.g. SiH26).
add(['SI', 'USD', 'USDRUB', 'USDRUBTOM'], art('DOLLAR', 'GREEN', 'instrument_usd_rub', 'instrument_usd_rub_desc'))
add(['EU', 'EURRUB', 'EURRUBTOM'], art('EURO', 'BLUE', 'instrument_eur_rub', 'instrument_eur_rub_desc'))
add(['CNY', 'CNYRUBTOM', 'YUAN', 'CR', 'UCNY', 'MOEXCNY'], art('YEN', 'RED', 'instrument_cny_rub', 'instrument_cny_rub_desc'))
// Currencies: FX (CME 6x codes + MOEX aliases)
add(['6E', 'ED', 'EUR', 'EURUSD'], art('EURO', 'BLUE', 'instrument_eur_usd', 'instrument_eur_usd_desc'))
add(['6B', 'GBPU', 'GBP', 'BP'], art('POUND', 'INDIGO', 'instrument_gbp_usd', 'instrument_gbp_usd_desc'))
add(['JP', 'JPY'], art('YEN', 'PINK', 'instrument_jpy_rub', 'instrument_jpy_rub_desc'))
add(['6J'], art('YEN', 'PINK', 'instrument_jpy_usd', 'instrument_jpy_usd_desc'))
// Indices (MOEX)
add(['RTS', 'RTSM', 'RI', 'RTSI'], art('CHART_LINE', 'INDIGO', 'instrument_rts_index', 'instrument_rts_index_desc'))
add(['MIX', 'MIXM', 'MX', 'MXI', 'IMOEX'], art('CHART_BAR', 'PURPLE', 'instrument_moex_index', 'instrument_moex_index_desc'))
// Indices (CME)
add(['ES', 'MES'], art('CHART_LINE', 'BLUE', 'instrument_sp500', 'instrument_sp500_desc'))
add(['NQ', 'MNQ'], art('CHART_LINE', 'CYAN', 'instrument_nasdaq100', 'instrument_nasdaq100_desc'))
add(['RTY'], art('CHART_LINE', 'ORANGE', 'instrument_russell2000', 'instrument_russell2000_desc'))
add(['YM'], art('CHART_BAR', 'INDIGO', 'instrument_dow_jones', 'instrument_dow_jones_desc'))
// US Treasuries (CBOT)
add(['ZB'], art('BANK', 'BLUE', 'instrument_tbond30y', 'instrument_tbond30y_desc'))
add(['ZN'], art('BANK', 'TEAL', 'instrument_tnote10y', 'instrument_tnote10y_desc'))
// Indices (Eurex)
add(['FESX'], art('CHART_LINE', 'BLUE', 'instrument_eurostoxx50', 'instrument_eurostoxx50_desc'))
add(['FDAX'], art('CHART_BAR', 'RED', 'instrument_dax', 'instrument_dax_desc'))
add(['FDXS'], art('CHART_BAR', 'ORANGE', 'instrument_dax_mini', 'instrument_dax_desc'))
// German yield curve (Eurex)
add(['FGBL'], art('BANK', 'INDIGO', 'instrument_bund', 'instrument_bund_desc'))
add(['FGBM'], art('BANK', 'PURPLE', 'instrument_bobl', 'instrument_bobl_desc'))
add(['FGBS'], art('BANK', 'TEAL', 'instrument_schatz', 'instrument_schatz_desc'))
// SGX
add(['CN'], art('CHART_BAR', 'RED', 'instrument_china_a50', 'instrument_china_a50_desc'))
add(['NK'], art('CHART_LINE', 'PINK', 'instrument_nikkei225', 'instrument_nikkei225_desc'))
add(['FEF'], art('ORE', 'BROWN', 'instrument_iron_ore', 'instrument_iron_ore_desc'))
// Agriculture
add(['ZW', 'W', 'WHEAT'], art('CROP', 'GREEN', 'instrument_wheat', 'instrument_wheat_desc'))
add(['SUGR', 'SUGAR', 'SU'], art('CROP', 'PINK', 'instrument_sugar', 'instrument_sugar_desc'))
add(['ZC', 'CORN'], art('CROP', 'YELLOW', 'instrument_corn', 'instrument_corn_desc'))
// Blue-chip equities (MOEX): an icon, but the family code stays the name.
add(['SBRF', 'SBER', 'SBPR', 'GAZR', 'GAZP', 'LKOH', 'ROSN', 'VTBR', 'GMKN', 'MGNT', 'MTSI', 'AFLT', 'YNDX', 'TATN', 'NLMK'], art('BANK', 'TEAL'))

const FALLBACK: InstrumentArtwork = { glyph: 'CHART_LINE', tint: 'GRAY', title: null, summary: null, isFallback: true }

export const InstrumentArtwork = {
  /** Pick artwork for a family code (e.g. "BR", "GOLD", "Si"). Case-insensitive. */
  forFamily(family: string): InstrumentArtwork {
    return TABLE.get(family.toUpperCase()) ?? FALLBACK
  },
}
