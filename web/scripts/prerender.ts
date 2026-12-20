/**
 * After `vite build`: the static HTML of the site's three pages for search engines (product owner,
 * 2026-11-18). Each page is the built `index.html` with the Russian title, description, canonical URL,
 * Open Graph tags and JSON-LD in the head, and the section's text in `#root` (the app replaces it when
 * it starts and shows the same text under the tools). Also writes robots.txt, sitemap.xml, a 404 page
 * and `routes.txt` — which object key serves which file — for `deploy/deploy.sh`.
 *
 * Run by `npm run build` (Node strips the types: `node scripts/prerender.ts`).
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ru } from '../src/seo/content/ru.ts'
import type { SeoPage, SeoSection } from '../src/seo/content/types.ts'
import { SECTION_TOOLS, SEO_LANGUAGE, SEO_SECTIONS, SITE_NAME, SITE_ORIGIN, canonicalUrl } from '../src/seo/site.ts'
import { structuredData } from '../src/seo/structuredData.ts'

const root = join(import.meta.dirname, '..')
const dist = join(root, 'dist')
const template = readFileSync(join(dist, 'index.html'), 'utf8')
const strings = JSON.parse(readFileSync(join(root, 'src/i18n/locales/ru.json'), 'utf8')) as Record<string, string>
const sectionName = (section: SeoSection) => strings[`tab_${section}`]

const escape = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** The site's sections as plain links, so a crawler reaches every page without running the app. */
function nav(current: SeoSection | null): string {
  const links = SEO_SECTIONS.map((section) =>
    `<a href="/${section}"${section === current ? ' aria-current="page"' : ''}>${escape(sectionName(section))}</a>`)
  return `<header class="seo-static__header"><a class="seo-static__brand" href="/futures">${SITE_NAME}</a><nav>${links.join('')}</nav></header>`
}

function body(section: SeoSection, page: SeoPage): string {
  const blocks = page.blocks.map((block) =>
    `<section><h2>${escape(block.heading)}</h2>${block.paragraphs.map((p) => `<p>${escape(p)}</p>`).join('')}</section>`)
  const faq = page.faq.map((item) => `<h3>${escape(item.question)}</h3><p>${escape(item.answer)}</p>`)
  return `<div class="seo-static">${nav(section)}<main><h1>${escape(page.heading)}</h1><p>${escape(page.intro)}</p>` +
    `${blocks.join('')}<section><h2>${escape(ru.faqHeading)}</h2>${faq.join('')}</section></main></div>`
}

function head(tags: string[]): (html: string) => string {
  return (html) => html.replace('</head>', `    ${tags.join('\n    ')}\n  </head>`)
}

function render(args: { title: string; description: string; canonical: string | null; extraHead: string[]; root: string; robots?: string }): string {
  const tags = [
    args.canonical ? `<link rel="canonical" href="${args.canonical}" />` : '',
    args.robots ? `<meta name="robots" content="${args.robots}" />` : '',
    `<meta property="og:site_name" content="${SITE_NAME}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:locale" content="ru_RU" />`,
    `<meta property="og:title" content="${escape(args.title)}" />`,
    `<meta property="og:description" content="${escape(args.description)}" />`,
    args.canonical ? `<meta property="og:url" content="${args.canonical}" />` : '',
    `<meta property="og:image" content="${SITE_ORIGIN}/og.png" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    ...args.extraHead,
  ].filter(Boolean)
  let html = template
    .replace(/<html lang="[^"]*">/, `<html lang="${SEO_LANGUAGE}">`)
    .replace(/<title>[^<]*<\/title>/, `<title>${escape(args.title)}</title>`)
    .replace(/<meta name="description" content="[^"]*" \/>/, `<meta name="description" content="${escape(args.description)}" />`)
    .replace('<div id="root"></div>', `<div id="root">${args.root}</div>`)
  html = head(tags)(html)
  return html
}

const routes: string[] = []
for (const section of SEO_SECTIONS) {
  const page = ru.pages[section]
  const json = JSON.stringify(structuredData({ section, page, sectionName: sectionName(section), language: SEO_LANGUAGE }))
  const html = render({
    title: page.title,
    description: page.description,
    canonical: canonicalUrl(section),
    extraHead: [`<script type="application/ld+json" id="structured-data">${json.replace(/</g, '\\u003c')}</script>`],
    root: body(section, page),
  })
  writeFileSync(join(dist, `${section}.html`), html)
  // The section and each of its tools (the same page): object keys without an extension.
  routes.push(`${section} ${section}.html`)
  for (const tool of SECTION_TOOLS[section]) routes.push(`${section}/${tool} ${section}.html`)
}

// `/`: the futures page, the app opens the last used section.
writeFileSync(join(dist, 'index.html'), readFileSync(join(dist, 'futures.html'), 'utf8'))

// Unknown paths: the app's "not found" with a real 404 status (set by the gateway), never indexed.
writeFileSync(join(dist, '404.html'), render({
  title: `${strings.web_not_found ?? 'Not found'} — ${SITE_NAME}`,
  description: ru.pages.futures.description,
  canonical: null,
  extraHead: [],
  robots: 'noindex',
  root: `<div class="seo-static">${nav(null)}<main><h1>${escape(strings.web_not_found ?? 'Not found')}</h1></main></div>`,
}))

writeFileSync(join(dist, 'robots.txt'), [
  'User-agent: *',
  'Disallow: /api/',
  '',
  // Yandex: the query only selects what a tool shows; the page is the same.
  'User-agent: Yandex',
  'Disallow: /api/',
  'Clean-param: exchange&family&contract&id&symbol&underlying&portfolio&kind&q&list&favorites&f',
  '',
  `Sitemap: ${SITE_ORIGIN}/sitemap.xml`,
  '',
].join('\n'))

const today = new Date().toISOString().slice(0, 10)
writeFileSync(join(dist, 'sitemap.xml'), [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ...SEO_SECTIONS.map((section) => `  <url><loc>${canonicalUrl(section)}</loc><lastmod>${today}</lastmod></url>`),
  '</urlset>',
  '',
].join('\n'))

writeFileSync(join(dist, 'routes.txt'), routes.join('\n') + '\n')
console.log(`prerendered ${SEO_SECTIONS.length} pages, ${routes.length} routes`)
