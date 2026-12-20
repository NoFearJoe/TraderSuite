/**
 * The public site (product owner, 2026-11-18): TraderSuite at tradersuite.pro, three pages — futures,
 * bonds, options. The path names the section and the tool in English, the selection rides in the
 * query, and the canonical URL of every tool and selection is its section. The language comes from the
 * browser; search engines get Russian (the main audience), so the static HTML is Russian and a crawler
 * running the app sees Russian too.
 */
import type { SeoSection } from './content/types.ts'

export const SITE_ORIGIN = 'https://tradersuite.pro'
export const SITE_NAME = 'TraderSuite'
/** The language of the static HTML, and the one crawlers get. */
export const SEO_LANGUAGE = 'ru'
export const SEO_SECTIONS: readonly SeoSection[] = ['futures', 'bonds', 'options']

/** The tool segments each section's page also answers (the same page, another tool). */
export const SECTION_TOOLS: Readonly<Record<SeoSection, readonly string[]>> = {
  futures: ['lot-calculator', 'averaging', 'journal', 'planning'],
  bonds: ['portfolio', 'calendar', 'bond', 'strategies', 'analytics', 'screener', 'compare'],
  options: ['chain', 'option', 'strategy'],
}

export const canonicalUrl = (section: SeoSection) => `${SITE_ORIGIN}/${section}`

/** The section a pathname belongs to, if any. */
export function sectionOf(pathname: string): SeoSection | null {
  const first = pathname.split('/')[1]
  return (SEO_SECTIONS as readonly string[]).includes(first) ? (first as SeoSection) : null
}

/** Search engines' crawlers (they send no or an English Accept-Language, but are to index Russian). */
export function isCrawler(userAgent: string): boolean {
  return /googlebot|google-inspectiontool|yandex(bot|mobilebot|images|accessibilitybot|renderresourcesbot)|bingbot|duckduckbot|applebot|mail\.ru_bot|baiduspider|slurp|petalbot/i.test(userAgent)
}
