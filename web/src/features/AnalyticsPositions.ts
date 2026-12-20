import type { Temporal } from 'temporal-polyfill'
import type { BondCashFlow } from '../core/bonds/BondCashFlow'
import { BondMath } from '../core/bonds/BondMath'
import type { AnalyticsPosition } from '../core/bonds/PortfolioAnalytics'
import { type Decimal, ZERO, over } from '../core/decimal'
import type { BondIssuer, BondPrice, BondSummary } from '../exchange/Capabilities'
import { cashFlows } from '../persistence/BondStore'
import type { BondEntity, BondPositionEntity } from '../persistence/Entities'
import { bondCategory, daysBetween } from './Bonds'

/** The published НКД is trusted for a day; after that it's recomputed from the schedule. */
const ACCRUED_MAX_AGE_MS = 86_400_000

/*
 * Positions as the portfolio analytics sees them (web), apart from the analytics view model so the
 * portfolio model can use them without an import cycle.
 */

/**
 * The accrued coupon per bond in the SCHEDULE's money (MOEX pays currency bonds' flows in rubles): from
 * the schedule's current coupon period; else the published НКД while fresh, converted at the
 * schedule's own rate (its principal over the face); else 0.
 */
export function accruedInScheduleMoney(bond: BondEntity, flows: readonly BondCashFlow[], now: Temporal.Instant): Decimal {
  const coupons = flows.filter((f) => f.kind === 'COUPON')
  const previous = coupons.findLast((f) => f.date.epochNanoseconds <= now.epochNanoseconds)
  const next = coupons.find((f) => f.date.epochNanoseconds > now.epochNanoseconds)
  if (previous && next && next.amount.gt(0)) {
    const period = daysBetween(previous.date, next.date)
    const elapsed = Math.min(Math.max(daysBetween(previous.date, now), 0), period)
    if (period > 0) return BondMath.accruedInterest(next.amount, period, elapsed)
  }
  const published = bond.accruedInterest
  if (published && now.epochMilliseconds - bond.snapshotUpdatedAt.epochMilliseconds < ACCRUED_MAX_AGE_MS) {
    const principal = flows.filter((f) => f.kind === 'PRINCIPAL' && f.date.epochNanoseconds > now.epochNanoseconds)
      .reduce((total, f) => total.plus(f.amount), ZERO)
    return principal.gt(0) && bond.faceValue.gt(0) ? over(published.times(principal), bond.faceValue) : published
  }
  return ZERO
}

/** A held position as the analytics sees it; null when its bond has no schedule yet. */
export function analyticsPosition(args: {
  position: BondPositionEntity
  bond: BondEntity | undefined
  price: BondPrice | undefined
  now: Temporal.Instant
}): AnalyticsPosition | null {
  const { position, bond, price, now } = args
  if (!bond || position.quantity <= 0) return null
  const flows = cashFlows(bond)
  if (flows.length === 0) return null
  const category = bondCategory(bond.categoryRaw)
  return {
    symbol: position.symbol,
    name: position.displayName,
    quantity: position.quantity,
    flows,
    faceValue: bond.faceValue,
    marketPricePercent: price?.percent ?? null,
    accruedInterest: accruedInScheduleMoney(bond, flows, now),
    purchasePrice: position.purchasePricePerBond.gt(0) ? position.purchasePricePerBond : null,
    purchaseDate: position.purchaseDate ?? position.createdAt,
    categoryKey: bond.categoryRaw,
    currencyCode: bond.currencyCode,
    issuerID: bond.issuerID,
    issuerName: shortIssuerName(bond.issuerName),
    isGovernment: category === 'GOVERNMENT',
    isFloating: bond.couponTypeRaw === 'floating' || bond.couponTypeRaw === 'indexed',
    offerDate: bond.offerDate,
    buybackPrice: bond.buybackPrice,
  }
}

/** The same for a bond not held yet (the purchase preview): a summary, its schedule and issuer. */
export function candidatePosition(args: {
  summary: BondSummary
  flows: readonly BondCashFlow[]
  issuer: BondIssuer | null
  quantity: number
  price: Decimal | null
  now: Temporal.Instant
}): AnalyticsPosition {
  const { summary, flows, issuer, quantity, price, now } = args
  const bond = {
    accruedInterest: summary.accruedInterest, snapshotUpdatedAt: now, faceValue: summary.faceValue,
  } as BondEntity
  return {
    symbol: summary.symbol,
    name: summary.displayName,
    quantity,
    flows,
    faceValue: summary.faceValue,
    marketPricePercent: summary.lastPricePercent ?? null,
    accruedInterest: accruedInScheduleMoney(bond, flows, now),
    purchasePrice: price,
    purchaseDate: now,
    categoryKey: summary.category ? summary.category.toLowerCase() : '',
    currencyCode: summary.currencyCode,
    issuerID: issuer?.id ?? '',
    issuerName: shortIssuerName(issuer?.name ?? ''),
    isGovernment: summary.category === 'GOVERNMENT',
    isFloating: summary.couponType === 'FLOATING' || summary.couponType === 'INDEXED',
    offerDate: summary.offerDate,
    buybackPrice: summary.buybackPrice,
  }
}

/** Legal forms ISS spells out in `emitent_title`, longest first. */
const LEGAL_FORMS = [
  'публичное акционерное общество', 'непубличное акционерное общество', 'открытое акционерное общество',
  'закрытое акционерное общество', 'акционерное общество', 'общество с ограниченной ответственностью',
  'государственная корпорация', 'пао', 'оао', 'зао', 'нао', 'ао', 'ооо',
]

/**
 * An issuer's name without its legal form and quotes: `открытое акционерное общество "Российские
 * железные дороги"` -> `Российские железные дороги`. Anything else stays as is.
 */
export function shortIssuerName(name: string): string {
  let rest = name.trim()
  const lower = rest.toLowerCase()
  const form = LEGAL_FORMS.find((f) => lower.startsWith(`${f} `) || lower.startsWith(`${f}"`) || lower.startsWith(`${f}«`))
  if (form) rest = rest.slice(form.length).trim()
  const quoted = /^["«“](.+)["»”]$/.exec(rest)
  if (quoted) rest = quoted[1].trim()
  return rest || name.trim()
}
