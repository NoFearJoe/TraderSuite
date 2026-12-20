/**
 * The purchase preview in the add-bond dialog (web, product owner 2026-12-06): what the portfolio's
 * yield, duration, current yield and largest issuer share become if this purchase is made.
 */
import { useEffect, useState } from 'react'
import { TriangleAlert } from 'lucide-react'
import type { AnalyticsPosition } from '../../core/bonds/PortfolioAnalytics'
import type { BondPrice, BondSummary } from '../../exchange/Capabilities'
import type { ExchangeID } from '../../exchange/ExchangeTypes'
import { useObservable } from '../../ui/Observable'
import { useStrings } from '../../ui/strings'
import { PurchasePreviewModel } from '../BondAnalytics'
import { useEnvironment } from '../EnvironmentContext'
import { pct, years as yrs } from './analyticsFormat'
import './BondAnalytics.css'

export function PurchasePreview({ summary, exchange, quantity, price, positions }: {
  summary: BondSummary
  exchange: ExchangeID
  quantity: string
  price: string
  positions: (prices: ReadonlyMap<string, BondPrice>) => AnalyticsPosition[]
}) {
  const env = useEnvironment()
  const { t } = useStrings()
  const model = useObservable(useState(() => new PurchasePreviewModel(env.registry, exchange, positions))[0])
  useEffect(() => { void model.select(summary) }, [model, summary])
  const impact = model.impact(quantity, price)
  if (!impact) return null
  const before = impact.before
  const row = (label: string, from: string | null, to: string) => (
    <div className="purchase-preview__row">
      <span>{label}</span>
      <span>{from != null && from !== to ? `${from} → ${to}` : to}</span>
    </div>
  )
  return (
    <div className="purchase-preview" data-testid="portfolio.add.preview">
      <span className="purchase-preview__title">{t(before ? 'web_preview_title' : 'web_preview_title_first')}</span>
      {row(t('web_preview_bond_yield'), null, `≈ ${pct(impact.candidateYield)}`)}
      {row(t('web_analytics_yield'), before ? `≈ ${pct(before.yield)}` : null, `≈ ${pct(impact.after.yield)}`)}
      {row(t('web_analytics_duration'), before ? yrs(before.macaulayYears) : null, t('web_analytics_years', yrs(impact.after.macaulayYears)))}
      {row(t('web_analytics_current_yield'), before ? pct(before.currentYield) : null, pct(impact.after.currentYield))}
      {row(t('web_preview_issuer_share'), null, pct(impact.issuerShareAfter))}
      {before && row(t('web_analytics_top_issuer'), pct(impact.topIssuerShareBefore), pct(impact.topIssuerShareAfter))}
      {impact.issuerOverweight && (
        <span className="warning-label"><TriangleAlert size={14} /> {t('web_preview_overweight', pct(impact.issuerShareAfter))}</span>
      )}
    </div>
  )
}
