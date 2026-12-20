/**
 * UI copy in the five app languages. The tables are generated from the Android resources by
 * `scripts/import-strings.py` (web-only keys in `web/<lang>.json`); placeholders are printf-style as
 * on Android (`%s`, `%d`, `%1$s`), so the same strings work unchanged.
 */
export const LANGUAGES = ['ru', 'en', 'de', 'fr', 'it'] as const
export type Language = (typeof LANGUAGES)[number]

export type PluralForms = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string }
export type StringTable = Record<string, string | PluralForms>

const loaders = import.meta.glob<{ default: StringTable }>('./locales/*.json')

export async function loadTable(language: Language): Promise<StringTable> {
  const load = loaders[`./locales/${language}.json`]
  return (await load()).default
}

/** The first browser language the app speaks; English otherwise. */
export function detectLanguage(preferred: readonly string[] = navigator.languages ?? []): Language {
  for (const tag of preferred) {
    const base = tag.toLowerCase().split('-')[0]
    if ((LANGUAGES as readonly string[]).includes(base)) return base as Language
  }
  return 'en'
}

/** printf-style substitution: `%s`, `%d`, `%1$s`, `%2$d`, and `%%`. */
export function format(template: string, args: readonly unknown[]): string {
  let next = 0
  return template.replace(/%(?:(\d+)\$)?([sd%])/g, (_, position: string | undefined, conversion: string) => {
    if (conversion === '%') return '%'
    const index = position ? Number(position) - 1 : next++
    return String(args[index] ?? '')
  })
}

export class Strings {
  readonly language: Language
  private readonly table: StringTable
  private readonly plurals: Intl.PluralRules

  constructor(language: Language, table: StringTable) {
    this.language = language
    this.table = table
    this.plurals = new Intl.PluralRules(language)
  }

  /** The string for [key] with printf arguments; a missing key shows itself so it's easy to spot. */
  t = (key: string, ...args: unknown[]): string => {
    const value = this.table[key]
    if (typeof value !== 'string') return key
    return args.length ? format(value, args) : value
  }

  /** A plural string: [count] picks the form and is also the first argument. */
  plural = (key: string, count: number, ...args: unknown[]): string => {
    const value = this.table[key]
    if (value == null || typeof value === 'string') return value ?? key
    const form = value[this.plurals.select(count)] ?? value.other
    return format(form, [count, ...args])
  }
}
