import { ExchangeID } from '../exchange/ExchangeTypes'

/**
 * Which exchange a first visit opens on. Unlike the apps, the website does NOT restrict MOEX by region
 * (product owner, 2026-11-07): every exchange is offered to everyone, and the browser's language and
 * region only pick the default.
 */
export const ExchangeAvailabilityPolicy = {
  /** The language subtag of a BCP-47 / POSIX identifier, lowercased. */
  languageCode(identifier: string | null | undefined): string | null {
    const code = identifier?.split(/[-_]/)[0]
    return code ? code.toLowerCase() : null
  },

  /** The region subtag ("DE" in "de-DE"), uppercased, or "" when the tag has none. */
  regionCode(identifier: string | null | undefined): string {
    const parts = identifier?.split(/[-_]/) ?? []
    const region = parts.slice(1).find((p) => /^[A-Za-z]{2}$/.test(p))
    return region ? region.toUpperCase() : ''
  },

  /** The exchange to preselect: Russian speakers and RU get MOEX, then by region as in the apps. */
  defaultExchange(languageTag: string | null | undefined): ExchangeID {
    const region = ExchangeAvailabilityPolicy.regionCode(languageTag)
    if (region === 'RU' || ExchangeAvailabilityPolicy.languageCode(languageTag) === 'ru') return ExchangeID.MOEX
    if (EURO_AREA_REGIONS.has(region)) return ExchangeID.EUREX
    if (ASIA_PACIFIC_REGIONS.has(region)) return ExchangeID.SGX
    // A bare language with no region: German, French and Italian speakers are nearest to Eurex.
    if (!region && ['de', 'fr', 'it'].includes(ExchangeAvailabilityPolicy.languageCode(languageTag) ?? '')) {
      return ExchangeID.EUREX
    }
    return ExchangeID.CME
  },
}

/** Euro-area (and closely-tied) regions whose traders are nearest to Eurex. */
const EURO_AREA_REGIONS = new Set([
  'DE', 'FR', 'IT', 'ES', 'NL', 'BE', 'AT', 'PT', 'IE', 'FI',
  'GR', 'SK', 'SI', 'LU', 'LV', 'LT', 'EE', 'CY', 'MT', 'CH',
])

/** Asia-Pacific regions whose traders are nearest to SGX's international book. */
const ASIA_PACIFIC_REGIONS = new Set([
  'SG', 'MY', 'HK', 'CN', 'ID', 'TH', 'PH', 'VN', 'TW', 'JP', 'KR', 'IN', 'AU', 'NZ',
])
