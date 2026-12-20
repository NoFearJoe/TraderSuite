import type { Language } from '../../i18n/i18n'
import { de } from './de.ts'
import { en } from './en.ts'
import { fr } from './fr.ts'
import { it } from './it.ts'
import { ru } from './ru.ts'
import type { SeoContent } from './types.ts'

const CONTENT: Readonly<Record<Language, SeoContent>> = { ru, en, de, fr, it }

/** The pages' text in [language]. */
export function seoContent(language: Language): SeoContent {
  return CONTENT[language]
}
