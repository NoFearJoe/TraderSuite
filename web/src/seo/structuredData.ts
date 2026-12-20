import type { SeoPage, SeoSection } from './content/types.ts'
import { SITE_NAME, SITE_ORIGIN, canonicalUrl } from './site.ts'

/**
 * schema.org JSON-LD for one page: the free web application, the page's FAQ and its breadcrumb. The
 * FAQ is the text the page shows (search engines require that).
 */
export function structuredData(args: { section: SeoSection; page: SeoPage; sectionName: string; language: string }): object[] {
  const { section, page, sectionName, language } = args
  const url = canonicalUrl(section)
  return [
    {
      '@context': 'https://schema.org',
      '@type': 'WebApplication',
      name: `${SITE_NAME}: ${page.heading}`,
      url,
      description: page.description,
      applicationCategory: 'FinanceApplication',
      operatingSystem: 'Any',
      browserRequirements: 'Requires JavaScript',
      inLanguage: language,
      isAccessibleForFree: true,
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'RUB' },
    },
    {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: page.faq.map((it) => ({
        '@type': 'Question',
        name: it.question,
        acceptedAnswer: { '@type': 'Answer', text: it.answer },
      })),
    },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: SITE_NAME, item: `${SITE_ORIGIN}/` },
        { '@type': 'ListItem', position: 2, name: sectionName, item: url },
      ],
    },
  ]
}
