/**
 * Shared feature UI (Android `ui/Common.kt`): the instrument icon, family names, the exchange switcher,
 * compact money and profit colours. Generic building blocks live in `src/ui/components.tsx`.
 */
import {
  BarChart3, Bitcoin, Box, ChevronDown, CircleDollarSign, Diamond, Euro, Flame, Droplet, JapaneseYen, Landmark,
  PoundSterling, Sparkles, Sprout, TrendingUp, type LucideIcon,
} from 'lucide-react'
import type { Decimal } from '../../core/decimal'
import { ExchangeID } from '../../exchange/ExchangeTypes'
import { useStrings } from '../../ui/strings'
import { compactScaled, formatCompactNumber } from '../Formatting'
import { ArtworkTint, InstrumentArtwork, type ArtworkGlyph } from '../InstrumentArtwork'
import './Common.css'

/** A message for the screen, resolved against the string table there (Android `UiText`). */
export interface UiText {
  readonly key: string
  readonly args?: readonly unknown[]
}

export const UiText = {
  of: (key: string, ...args: unknown[]): UiText => ({ key, args }),
}

/** `t` for a [UiText]. */
export function useResolve(): (text: UiText) => string {
  const { t } = useStrings()
  return (text) => t(text.key, ...(text.args ?? []))
}

/** 'buy' (green) for a gain, 'sell' (red) for a loss, undefined at zero. Pass to a `tone` prop or className. */
export function profitTone(value: Decimal): 'buy' | 'sell' | undefined {
  if (value.gt(0)) return 'buy'
  if (value.lt(0)) return 'sell'
  return undefined
}

/** Money squeezed into a chip: no currency code, one decimal at most, K/M past a thousand. */
export function useCompactMoney(): (amount: Decimal) => string {
  const { t } = useStrings()
  return (amount) => {
    const [value, scale] = compactScaled(amount)
    const text = formatCompactNumber(value)
    if (scale === 'THOUSAND') return text + t('compact_thousands')
    if (scale === 'MILLION') return text + t('compact_millions')
    return text
  }
}

const GLYPHS: Record<ArtworkGlyph, LucideIcon> = {
  OIL: Droplet,
  GAS: Flame,
  METAL: Sparkles,
  BITCOIN: Bitcoin,
  ETHER: Diamond,
  DOLLAR: CircleDollarSign,
  EURO: Euro,
  YEN: JapaneseYen,
  POUND: PoundSterling,
  CHART_LINE: TrendingUp,
  CHART_BAR: BarChart3,
  BANK: Landmark,
  ORE: Box,
  CROP: Sprout,
}

/** The instrument's icon: generated from its family, a letter for unknown ones. */
export function InstrumentIcon({ family, size = 40 }: { family: string; size?: number }) {
  const artwork = InstrumentArtwork.forFamily(family)
  const Glyph = GLYPHS[artwork.glyph]
  return (
    <span
      className="instrument-icon"
      style={{ width: size, height: size, borderRadius: size * 0.25, background: ArtworkTint[artwork.tint] }}
      aria-hidden="true"
    >
      {artwork.isFallback
        ? <span style={{ fontSize: size * 0.42 }}>{family.slice(0, 1).toUpperCase()}</span>
        : <Glyph size={size * 0.55} strokeWidth={2.2} />}
    </span>
  )
}

/** The name of a family: the friendly one when known, else the code. */
export function useFamilyDisplayName(): (family: string) => string {
  const { t } = useStrings()
  return (family) => {
    const title = InstrumentArtwork.forFamily(family).title
    return title ? t(title) : family
  }
}

/** "🇷🇺 MOEX" */
export function exchangeLabel(exchange: ExchangeID): string {
  const info = ExchangeID.info(exchange)
  return `${info.flag} ${info.displayName}`
}

/** The current exchange's flag + name, switchable among [options] (a native select styled as a button). */
export function ExchangeMenu({ selected, options, onSelect, testId }: {
  selected: ExchangeID
  options: readonly ExchangeID[]
  onSelect: (exchange: ExchangeID) => void
  testId?: string
}) {
  const { t } = useStrings()
  return (
    <label className="exchange-menu" data-disabled={options.length <= 1 || undefined}>
      <span>{exchangeLabel(selected)}</span>
      <ChevronDown size={16} />
      <select
        value={selected}
        disabled={options.length <= 1}
        onChange={(e) => onSelect(e.target.value as ExchangeID)}
        aria-label={t('field_exchange')}
        data-testid={testId}
      >
        {options.map((exchange) => (
          <option key={exchange} value={exchange}>{exchangeLabel(exchange)}</option>
        ))}
      </select>
    </label>
  )
}
