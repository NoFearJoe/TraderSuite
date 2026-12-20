import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { setFormattingLocale } from '../features/Formatting'
import { Strings, detectLanguage, loadTable, LANGUAGES, type Language } from '../i18n/i18n'
import { SEO_LANGUAGE, isCrawler } from '../seo/site'

const LANGUAGE_KEY = 'web.language'

interface StringsContextValue {
  strings: Strings
  setLanguage: (language: Language) => void
}

const StringsContext = createContext<StringsContextValue | null>(null)

/** The chosen language: the saved one, else the browser's; a search engine's crawler gets the indexed one. */
export function initialLanguage(): Language {
  if (isCrawler(navigator.userAgent)) return SEO_LANGUAGE
  const saved = localStorage.getItem(LANGUAGE_KEY)
  return (LANGUAGES as readonly string[]).includes(saved ?? '') ? (saved as Language) : detectLanguage()
}

/** Loads the language's table, then renders [children]; switching languages reloads the table. */
export function StringsProvider({ children, initial = initialLanguage() }: { children: ReactNode; initial?: Language }) {
  const [language, setLanguageState] = useState<Language>(initial)
  const [strings, setStrings] = useState<Strings | null>(null)

  useEffect(() => {
    let live = true
    loadTable(language).then((table) => {
      if (!live) return
      setFormattingLocale(language)
      setStrings(new Strings(language, table))
    })
    document.documentElement.lang = language
    return () => { live = false }
  }, [language])

  if (!strings) return null
  const setLanguage = (next: Language) => {
    localStorage.setItem(LANGUAGE_KEY, next)
    setLanguageState(next)
  }
  return <StringsContext.Provider value={{ strings, setLanguage }}>{children}</StringsContext.Provider>
}

/** `t(key, ...args)`, `plural(key, count, ...args)`, the language and its setter. */
export function useStrings() {
  const value = useContext(StringsContext)
  if (!value) throw new Error('useStrings outside StringsProvider')
  const { strings, setLanguage } = value
  return { t: strings.t, plural: strings.plural, language: strings.language, setLanguage, strings }
}

export const LANGUAGE_NAMES: Record<Language, string> = {
  ru: 'Русский',
  en: 'English',
  de: 'Deutsch',
  fr: 'Français',
  it: 'Italiano',
}
