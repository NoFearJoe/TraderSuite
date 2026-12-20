/**
 * The bond card (Android `ui/BondCard.kt`): reference data on top, then the user types the price and
 * the card computes everything from the cached schedule: yields, duration, the after-tax result vs a
 * deposit, coupon reinvestment, and the bond's position in a manual portfolio. On the web the bond is
 * resolved from the URL's exchange + symbol (the store, the session's market list, or one request); it
 * takes the detail pane for a while and Back returns to the portfolio in `?portfolio=<id>`.
 */
import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import { RefreshCw } from 'lucide-react'
import {
  Banner, EmptyState, IconButton, Page, PageHeader, ResultRow, Section, Segmented, SelectChip, Spinner, TextField,
} from '../../ui/components'
import { useObservable } from '../../ui/Observable'
import { useStrings } from '../../ui/strings'
import { BondDetailViewModel, BondReliability, resolveBondDetail, type BondDetail, type PriceInputMode } from '../Bonds'
import { useEnvironment } from '../EnvironmentContext'
import { formatDate, formatDecimal } from '../Formatting'
import { profitTone, useResolve } from './Common'
import { BondHelp } from './BondHelp'
import { ReliabilityStars, WarningLabel, bondsPath, rate, signedRate, useMoney, useRouteBondsExchange } from './BondCommon'
import type { ExchangeID } from '../../exchange/ExchangeTypes'

/** Where the card's Back goes: the portfolio it was opened over (else the tab's default), keeping the search. */
function useBackPath(exchange: ExchangeID | null): string {
  const [params] = useSearchParams()
  if (!exchange) return '/bonds'
  // Web: opened from the screener or the compare screen, Back returns there.
  const from = params.get('from')
  if (from === 'screener') return bondsPath(exchange, 'screener')
  if (from === 'compare') return bondsPath(exchange, 'compare', { symbols: params.get('symbols') })
  const portfolio = params.get('portfolio')
  return portfolio ? bondsPath(exchange, 'portfolio', { id: portfolio, q: params.get('q') }) : bondsPath(exchange, undefined, { q: params.get('q') })
}

/** `/bonds/bond?exchange=…&symbol=<secid>&portfolio=<id>` */
export function BondCardRoute() {
  const exchange = useRouteBondsExchange()
  const [params] = useSearchParams()
  const symbol = params.get('symbol') ?? ''
  const env = useEnvironment()
  const { t } = useStrings()
  const [state, setState] = useState<{ key: string; detail: BondDetail | null } | null>(null)
  const key = `${exchange}/${symbol}`
  const back = useBackPath(exchange)
  useEffect(() => {
    if (!exchange) return
    let live = true
    void resolveBondDetail({ exchange, symbol, store: env.bonds, registry: env.registry }).then((detail) => {
      if (live) setState({ key, detail })
    })
    return () => { live = false }
  }, [exchange, symbol, env, key])
  if (!exchange) return null
  if (state?.key !== key) return <Page><Spinner /></Page>
  if (!state.detail) {
    return (
      <Page>
        <PageHeader back={back} backAlways title={symbol} />
        <EmptyState title={t('web_not_found')} />
      </Page>
    )
  }
  return <BondCardScreen key={key} initial={state.detail} back={back} />
}

function BondCardScreen({ initial, back }: { initial: BondDetail; back: string }) {
  const env = useEnvironment()
  const { t } = useStrings()
  const resolve = useResolve()
  const model = useObservable(useState(() => new BondDetailViewModel(initial, env.bonds, env.portfolios, env.registry, env.calcDrafts))[0])
  const [refreshing, setRefreshing] = useState(false)
  const detail = model.detail
  const money = useMoney(detail.currencyCode)
  const output = model.output()
  const started = useRef(false)

  useEffect(() => {
    if (started.current) return
    started.current = true
    void model.load()
  }, [model])
  const draft = model.draft
  const draftKey = JSON.stringify(draft)
  useEffect(() => { void model.onInputsChanged() }, [model, draftKey])

  const refresh = async () => {
    setRefreshing(true)
    await model.refresh()
    setRefreshing(false)
  }
  const stars = BondReliability.stars(detail.listingLevel)
  const reinvestment = output?.reinvestment ?? null

  return (
    <Page>
      <PageHeader
        back={back}
        backAlways
        title={detail.displayName}
        subtitle={[detail.isin, detail.symbol !== detail.isin ? detail.symbol : null].filter(Boolean).join(' · ')}
        actions={
          <>
            <IconButton label={t('action_retry')} onClick={() => void refresh()} disabled={refreshing}>
              <RefreshCw size={20} className={refreshing ? 'spin' : undefined} />
            </IconButton>
            <BondHelp kind="card" />
          </>
        }
      />
      {model.errorMessage && <Banner>{resolve(model.errorMessage)}</Banner>}
      <div className="bcols">
        <div>
          <Section title={t('bond_section_reference')} testId="bond.reference">
            <div className="bpad">
              <ResultRow label={t('bond_face_value')} value={money(detail.faceValue)} />
              {detail.couponValue && (
                <ResultRow
                  label={t('bond_coupon')}
                  value={detail.couponPercent ? `${money(detail.couponValue)} (${formatDecimal(detail.couponPercent)} %)` : money(detail.couponValue)}
                />
              )}
              {!detail.couponValue && detail.couponPercent && <ResultRow label={t('bond_coupon')} value={`${formatDecimal(detail.couponPercent)} %`} />}
              {detail.couponPeriodDays != null && <ResultRow label={t('bond_coupon_period')} value={t('bond_days_format', detail.couponPeriodDays)} />}
              {detail.nextCouponDate && <ResultRow label={t('bond_next_coupon')} value={formatDate(detail.nextCouponDate)} />}
              {detail.maturityDate && <ResultRow label={t('bond_maturity')} value={formatDate(detail.maturityDate)} />}
              {detail.offerDate && <ResultRow label={t('bond_offer')} value={formatDate(detail.offerDate)} />}
              {stars != null && <ResultRow label={t('bond_reliability')} value={<ReliabilityStars stars={stars} />} />}
            </div>
          </Section>
          <Section title={t('bond_section_inputs')}>
            <div className="bfields">
              <Segmented<PriceInputMode>
                label={t('bond_price_mode')}
                value={model.priceMode}
                onChange={(mode) => model.setPriceMode(mode)}
                options={[
                  { value: 'MONEY', label: t('bond_price_mode_money') },
                  { value: 'PERCENT', label: t('bond_price_mode_percent') },
                ]}
              />
              <TextField
                label={model.priceMode === 'MONEY' ? t('bond_price_money', detail.currencyCode) : t('bond_price_percent')}
                value={model.priceText}
                onChange={(text) => model.setPriceText(text)}
                decimal
                testId="bond.price"
              />
              <TextField label={t('bond_commission_percent')} value={model.commissionText} onChange={(text) => model.setCommissionText(text)} decimal />
              <TextField label={t('bond_tax_percent')} value={model.taxRateText} onChange={(text) => model.setTaxRateText(text)} decimal testId="bond.tax" />
            </div>
          </Section>
          <PortfolioSection model={model} />
        </div>
        <div>
          <Section
            title={t('bond_section_yield')}
            footer={model.yieldCompounding === 'SEMIANNUAL' ? t('bond_ytm_semiannual_note') : undefined}
            testId="bond.yield"
          >
            <div className="bpad">
              {model.hasUndeterminedCoupons && <WarningLabel>{t('bond_floater_warning')}</WarningLabel>}
              {model.isLoadingFlows ? (
                <div className="muted" style={{ padding: '8px 0' }}>{t('bond_schedule_loading')}</div>
              ) : output ? (
                <>
                  <ResultRow label={t('bond_accrued')} value={money(output.accrued)} />
                  <ResultRow label={t('bond_dirty_price')} value={money(output.dirtyPrice)} />
                  {output.yieldToMaturity && <ResultRow label={t('bond_ytm')} value={rate(output.yieldToMaturity)} />}
                  {output.yieldToOffer && <ResultRow label={t('bond_yield_to_offer')} value={rate(output.yieldToOffer)} />}
                  {output.currentYield && <ResultRow label={t('bond_current_yield')} value={rate(output.currentYield)} />}
                  {output.macaulayYears && <ResultRow label={t('bond_duration')} value={t('bond_years_format', formatDecimal(output.macaulayYears))} />}
                  {output.priceChangePlus1pp && <ResultRow label={t('bond_price_change')} value={money(output.priceChangePlus1pp)} />}
                </>
              ) : (
                <p className="muted" style={{ margin: '8px 0' }}>{t('bond_enter_price_hint')}</p>
              )}
            </div>
          </Section>
          <Section title={t('bond_section_deposit')} footer={t('bond_tax_disclaimer')} testId="bond.deposit">
            <div className="bfields">
              <TextField label={t('bond_deposit_rate')} value={model.depositRateText} onChange={(text) => model.setDepositRateText(text)} decimal testId="bond.depositRate" />
            </div>
            {(output?.taxAmount || output?.netAnnualYield || output?.advantageOverDeposit) && (
              <div className="bpad">
                {output.taxAmount && <ResultRow label={t('bond_tax_amount')} value={money(output.taxAmount)} />}
                {output.netAnnualYield && <ResultRow label={t('bond_net_yield')} value={rate(output.netAnnualYield)} />}
                {output.advantageOverDeposit && (
                  <ResultRow label={t('bond_advantage')} value={signedRate(output.advantageOverDeposit)} tone={profitTone(output.advantageOverDeposit)} />
                )}
              </div>
            )}
          </Section>
          <Section title={t('bond_section_reinvest')} footer={t('bond_reinvest_assumption')}>
            <div className="bfields">
              <TextField
                label={t('bond_reinvest_quantity')}
                value={model.reinvestQuantityText}
                onChange={(text) => model.setReinvestQuantityText(text)}
                decimal
                error={model.reinvestQuantityText.trim() && !reinvestment
                  ? t(output ? 'bond_reinvest_error_quantity' : 'bond_reinvest_error_price')
                  : null}
              />
            </div>
            {reinvestment && (
              <div className="bpad">
                <ResultRow label={t('bond_reinvest_investment')} value={money(reinvestment.initialInvestment)} />
                <ResultRow label={t('bond_reinvest_final')} value={money(reinvestment.finalCapital)} />
                <ResultRow
                  label={t('bond_reinvest_quantity_final')}
                  value={t('bond_reinvest_quantity_change', reinvestment.finalQuantity, reinvestment.purchasedQuantity)}
                />
                <ResultRow label={t('bond_reinvest_yield')} value={rate(reinvestment.effectiveAnnualYield)} />
                <ResultRow label={t('bond_reinvest_idle')} value={money(reinvestment.finalCapitalWithoutReinvestment)} />
              </div>
            )}
          </Section>
        </div>
      </div>
    </Page>
  )
}

/** The bond's position in one of the manual portfolios: the chip chooses which, the field edits its quantity. */
function PortfolioSection({ model }: { model: BondDetailViewModel }) {
  const { t } = useStrings()
  return (
    <Section title={t('bond_section_portfolio')} footer={t('web_bond_portfolio_footer')}>
      <div className="bfields">
        {model.portfolios.length > 1 && (
          <SelectChip
            label={t('bond_portfolio_picker')}
            value={model.selectedPortfolioID ?? ''}
            onChange={(id) => void model.selectPortfolio(id)}
            options={model.portfolios.map((p) => ({ value: p.id, label: p.name }))}
          />
        )}
        <TextField
          label={t('bond_portfolio_quantity')}
          value={model.portfolioQuantityText}
          onChange={(text) => void model.setPortfolioQuantity(text, t('portfolio_default_name'))}
          decimal
          testId="bond.portfolioQuantity"
        />
      </div>
    </Section>
  )
}

