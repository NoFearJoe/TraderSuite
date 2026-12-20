import { useEffect } from 'react'
import { useStrings } from '../ui/strings'
import { seoContent } from './content/index.ts'
import type { SeoSection } from './content/types.ts'
import { canonicalUrl } from './site.ts'
import { structuredData } from './structuredData.ts'
import './SectionAbout.css'

/**
 * The section's explanation under its tools, in the user's language: what the tools do, how the numbers
 * are computed, the FAQ. The same text is the page's static HTML for search engines (Russian), so
 * people and crawlers see the same page.
 */
export function SectionAbout({ section }: { section: SeoSection }) {
  const { language } = useStrings()
  const content = seoContent(language)
  const page = content.pages[section]
  return (
    <article className="section-about" data-testid={`about.${section}`}>
      <h2 className="section-about__title">{page.heading}</h2>
      <p className="section-about__intro">{page.intro}</p>
      {page.blocks.map((block) => (
        <section key={block.heading}>
          <h3>{block.heading}</h3>
          {block.paragraphs.map((text) => <p key={text}>{text}</p>)}
        </section>
      ))}
      <section>
        <h3>{content.faqHeading}</h3>
        {page.faq.map((item) => (
          <details key={item.question} className="section-about__faq">
            <summary>{item.question}</summary>
            <p>{item.answer}</p>
          </details>
        ))}
      </section>
    </article>
  )
}

/** Keeps the document's head on the section: title, description, canonical URL, JSON-LD. */
export function useSectionHead(section: SeoSection) {
  const { language, t } = useStrings()
  useEffect(() => {
    const page = seoContent(language).pages[section]
    document.title = page.title
    headElement('meta', 'name', 'description').setAttribute('content', page.description)
    headElement('link', 'rel', 'canonical').setAttribute('href', canonicalUrl(section))
    headElement('meta', 'property', 'og:title').setAttribute('content', page.title)
    headElement('meta', 'property', 'og:description').setAttribute('content', page.description)
    headElement('meta', 'property', 'og:url').setAttribute('content', canonicalUrl(section))
    const script = headElement('script', 'id', 'structured-data')
    script.setAttribute('type', 'application/ld+json')
    script.textContent = JSON.stringify(structuredData({ section, page, sectionName: t(`tab_${section}`), language }))
  }, [section, language, t])
}

function headElement(tag: string, key: string, value: string): Element {
  const found = document.head.querySelector(`${tag}[${key}="${value}"]`)
  if (found) return found
  const element = document.createElement(tag)
  element.setAttribute(key, value)
  document.head.appendChild(element)
  return element
}
