import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { LANGUAGES, Strings, detectLanguage, format, type StringTable } from './i18n'

const table = (language: string): StringTable =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`./locales/${language}.json`, import.meta.url)), 'utf8'))

describe('i18n', () => {
  it('keeps the five languages at key parity with the same placeholders', () => {
    const english = table('en')
    for (const language of LANGUAGES) {
      const other = table(language)
      expect(Object.keys(other).sort()).toEqual(Object.keys(english).sort())
      for (const [key, value] of Object.entries(english)) {
        if (typeof value !== 'string') continue
        const placeholders = (s: unknown) => String(s).match(/%(\d+\$)?[sd]/g)?.length ?? 0
        expect(placeholders(other[key]), `${language}:${key}`).toBe(placeholders(value))
      }
    }
  })

  it('formats printf placeholders', () => {
    expect(format('%s of %d', ['a', 3])).toBe('a of 3')
    expect(format('%2$s, %1$s', ['a', 'b'])).toBe('b, a')
    expect(format('100%%', [])).toBe('100%')
  })

  it('picks Russian plural forms', () => {
    const strings = new Strings('ru', table('ru'))
    expect(strings.plural('lots_count_format', 1)).toBe('1 лот')
    expect(strings.plural('lots_count_format', 3)).toBe('3 лота')
    expect(strings.plural('lots_count_format', 5)).toBe('5 лотов')
  })

  it('detects the browser language', () => {
    expect(detectLanguage(['de-AT', 'en'])).toBe('de')
    expect(detectLanguage(['pt-BR'])).toBe('en')
  })
})
