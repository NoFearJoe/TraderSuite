/**
 * The text of the site's three pages for people and search engines (product owner, 2026-11-18: three
 * pages — futures, bonds, options; the language comes from the browser, search engines get Russian).
 * One file per language; the app shows it under the tools, `scripts/prerender.ts` writes the Russian
 * one into each page's static HTML. Plain text only (no markup): the same words in both places.
 */
export type SeoSection = 'futures' | 'bonds' | 'options'

export interface SeoBlock {
  readonly heading: string
  readonly paragraphs: readonly string[]
}

export interface SeoQuestion {
  readonly question: string
  readonly answer: string
}

export interface SeoPage {
  /** `<title>`: what the page does, then the brand; about 60 characters. */
  readonly title: string
  /** `<meta name="description">`: about 150–160 characters. */
  readonly description: string
  readonly heading: string
  readonly intro: string
  readonly blocks: readonly SeoBlock[]
  readonly faq: readonly SeoQuestion[]
}

export interface SeoContent {
  /** The heading of the block under the tools ("How it works"). */
  readonly aboutHeading: string
  /** The FAQ heading. */
  readonly faqHeading: string
  readonly pages: Readonly<Record<SeoSection, SeoPage>>
}
