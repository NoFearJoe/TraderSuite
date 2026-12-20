/**
 * The option card (Android `ui/OptionCard.kt`): reference data, the typed price and premium, the
 * model's estimates, a what-if and risk-based sizing against the options deposit typed for this exchange.
 * Inputs are drafted per symbol. The apps pass the option in the route; here the URL names it
 * (`/options/option?exchange=…&underlying=…&symbol=…&f=<price typed on the chain>`) and the card finds it in the chain.
 */
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import { CircleHelp } from 'lucide-react'
import { type Decimal, d } from '../../core/decimal'
import type { TradeDirection } from '../../core/TradeDirection'
import type { OptionSummary } from '../../exchange/Capabilities'
import { ExchangeID } from '../../exchange/ExchangeTypes'
import {
  Button, Dialog, EmptyState, IconButton, Page, PageHeader, ResultRow, Section, Segmented, Spinner,
  TextField,
} from '../../ui/components'
import { useObservable } from '../../ui/Observable'
import { useStrings } from '../../ui/strings'
import { RiskChoice } from '../Calculators'
import { useEnvironment } from '../EnvironmentContext'
import { formatDate, formatDecimal, formatMoney, formatPrice, formatStrike, parseDecimal } from '../Formatting'
import { OptionCardViewModel, displayCode } from '../Options'
import { profitTone, useResolve } from './Common'
import { optionsPath, steppedText, useChain, useOptionsExchange } from './Options'
import { OptionsHelp } from './OptionTutorials'

const HUNDRED = d(100)

/** Profit with its sign always shown; a true minus, as in the apps. */
export function signedText(value: Decimal, format: (value: Decimal) => string): string {
  return (value.lt(0) ? '−' : '+') + format(value.abs())
}

export function OptionCardScreen() {
  const exchange = useOptionsExchange()
  const [params] = useSearchParams()
  const family = params.get('underlying') ?? ''
  const symbol = params.get('symbol') ?? ''
  if (!exchange) return null
  return <CardLoader key={`${exchange}/${symbol}`} exchange={exchange} family={family} symbol={symbol} />
}

function CardLoader({ exchange, family, symbol }: { exchange: ExchangeID; family: string; symbol: string }) {
  const { t } = useStrings()
  const chain = useChain(exchange, family)
  const option = chain?.find((it) => it.symbol === symbol) ?? null
  const back = optionsPath(exchange, 'chain', { underlying: family })
  if (chain == null) {
    return (
      <Page className="opt-detail">
        <PageHeader title={symbol} back={back} backAlways />
        <div className="opt-loading"><Spinner label={t('options_loading')} /><span>{t('options_loading')}</span></div>
      </Page>
    )
  }
  if (!option) {
    return (
      <Page className="opt-detail">
        <PageHeader title={symbol} back={back} backAlways />
        <EmptyState title={t('web_not_found')} />
      </Page>
    )
  }
  return <CardContent option={option} exchange={exchange} back={back} />
}

function CardContent({ option, exchange, back }: { option: OptionSummary; exchange: ExchangeID; back: string }) {
  const env = useEnvironment()
  const { t } = useStrings()
  const [search] = useSearchParams()
  const [model] = useState(() => new OptionCardViewModel({ option, exchange, drafts: env.calcDrafts }))
  const [showInfo, setShowInfo] = useState(false)
  useObservable(model)

  // The price typed on the chain only seeds the card: `load` runs once.
  const prefilled = search.get('f') ?? ''
  useEffect(() => {
    let live = true
    ;(async () => {
      await model.load(prefilled)
      // Prefill from the exchange; manual input wins.
      const provider = env.registry.optionChainProvider(exchange)
      if (live && provider) await model.autoFillFuturesPrice(provider)
    })()
    return () => { live = false }
  }, [model, prefilled, env, exchange])

  // Keyboard first: B / S sets buy / sell outside the fields.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (event.metaKey || event.ctrlKey || event.altKey || target?.closest('input, textarea, select, dialog')) return
      const key = event.key.toLowerCase()
      if (key === 'b') model.edit({ direction: 'LONG' })
      else if (key === 's') model.edit({ direction: 'SHORT' })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [model])

  const draft = JSON.stringify(model.draft)
  useEffect(() => {
    model.persistDraft()
  }, [model, draft])

  return (
    <Page className="opt-detail">
      <PageHeader
        title={option.displayName}
        subtitle={`${t(option.type === 'CALL' ? 'option_type_call' : 'option_type_put')} ${formatStrike(option.strike)}`}
        back={back}
        backAlways
        actions={
          <>
            <IconButton label={t('option_info_title')} onClick={() => setShowInfo(true)}>
              <CircleHelp size={20} />
            </IconButton>
            <OptionsHelp tool="card" />
          </>
        }
      />
      <div className="opt-columns opt-columns--card">
        <div className="opt-column">
          <InputsSection model={model} />
          <div className="opt-about"><AboutSection model={model} /></div>
        </div>
        <div className="opt-column">
          <ModelSection model={model} />
          <WhatIfSection model={model} />
          <SizingSection model={model} />
        </div>
      </div>
      <OptionInfoDialog open={showInfo} onClose={() => setShowInfo(false)} />
    </Page>
  )
}

function AboutSection({ model }: { model: OptionCardViewModel }) {
  const { t } = useStrings()
  const option = model.option
  const info = ExchangeID.info(model.exchange)
  const money = (amount: Decimal) => formatMoney(amount, info.currencyCode)
  const days = model.daysToExpiry
  return (
    <Section title={t('section_about_contract')}>
      <ResultRow label={t('field_option_type')} value={t(option.type === 'CALL' ? 'option_type_call' : 'option_type_put')} />
      <ResultRow label={t('field_strike')} value={formatStrike(option.strike)} />
      <ResultRow label={t('field_underlying_futures')} value={displayCode(option.underlyingSymbol)} />
      {option.expiration && (
        <>
          <ResultRow label={t('field_expiration')} value={formatDate(option.expiration, info.zone)} />
          {days != null && days >= 0
            ? <ResultRow label={t('option_days_left')} value={String(days)} />
            : <p className="opt-error">{t('option_error_expired')}</p>}
        </>
      )}
      <ResultRow label={t('field_price_step')} value={formatPrice(option.minStep, option.minStep)} />
      <ResultRow label={t('field_step_value')} value={money(option.stepPrice)} />
      {option.marginBuy != null && <ResultRow label={t('field_margin_buy')} value={money(option.marginBuy)} />}
      {option.marginSell != null && <ResultRow label={t('field_margin_sell')} value={money(option.marginSell)} />}
      <ResultRow label={t('field_exchange_fee')} value={money(option.exchangeFeePerSide)} />
    </Section>
  )
}

function InputsSection({ model }: { model: OptionCardViewModel }) {
  const { t } = useStrings()
  const point = model.pointValue
  const premium = parseDecimal(model.premiumText)
  const tick = model.option.minStep.gt(0) ? model.option.minStep : d(1)
  return (
    <Section title={t('section_option_inputs')} footer={t('option_inputs_footer')}>
      <Segmented<TradeDirection>
        label={t('field_direction')}
        options={[{ value: 'LONG', label: t('trade_direction_buy') }, { value: 'SHORT', label: t('trade_direction_sell') }]}
        value={model.direction}
        onChange={(value) => { model.edit({ direction: value }) }}
        testIdPrefix="optionCard.direction."
      />
      <TextField
        label={t('option_chain_futures_price')}
        value={model.futuresPriceText}
        onChange={(value) => { model.edit({ futuresPriceText: value }) }}
        decimal
        testId="optionCard.futures"
      />
      <TextField
        label={t('field_premium_points')}
        value={model.premiumText}
        onChange={(value) => { model.edit({ premiumText: value }) }}
        decimal
        suffix={t('option_points_suffix')}
        onStep={(steps) => { model.edit({ premiumText: steppedText(model.premiumText, tick, steps) }) }}
        testId="optionCard.premium"
        hint={point && premium && premium.gt(0)
          ? t('option_premium_money_format', formatMoney(premium.times(point), ExchangeID.info(model.exchange).currencyCode))
          : undefined}
      />
    </Section>
  )
}

function ModelSection({ model }: { model: OptionCardViewModel }) {
  const { t } = useStrings()
  const resolve = useResolve()
  const currency = ExchangeID.info(model.exchange).currencyCode
  const point = model.pointValue ?? d(0)
  const analysis = model.analysis
  if (analysis.kind === 'empty') return null
  if (analysis.kind === 'invalid') {
    return <Section title={t('section_option_model')}><p className="opt-error">{resolve(analysis.message)}</p></Section>
  }
  const output = analysis.value
  // Margined and premium-style options settle differently: the disclaimer must match.
  const footer = t(model.option.marginBuy == null ? 'option_model_footer_premium' : 'option_model_footer')
  return (
    <div data-testid="optionCard.model">
      <Section title={t('section_option_model')} footer={footer}>
        <ResultRow label={t('field_implied_vol')} value={`${formatDecimal(output.impliedVol.times(HUNDRED))} %`} />
        <ResultRow label={t('field_delta')} value={formatDecimal(output.greeks.delta)} />
        <ResultRow label={t('field_theta_day')} value={formatMoney(output.greeks.thetaPerDay.times(point), currency)} />
        <ResultRow label={t('field_vega_point')} value={formatMoney(output.greeks.vega.div(100).times(point), currency)} />
        <ResultRow label={t('field_breakeven_expiry')} value={formatStrike(output.breakeven)} />
      </Section>
    </div>
  )
}

function WhatIfSection({ model }: { model: OptionCardViewModel }) {
  const { t } = useStrings()
  const resolve = useResolve()
  const analysis = model.analysis
  if (analysis.kind !== 'value') return null
  const whatIf = model.whatIf
  const currency = ExchangeID.info(model.exchange).currencyCode
  return (
    <Section title={t('section_what_if')} footer={t('option_whatif_footer')}>
      <TextField label={t('field_whatif_futures')} value={model.whatIfFuturesText} onChange={(v) => { model.edit({ whatIfFuturesText: v }) }} decimal testId="optionCard.whatIf.futures" />
      <div className="opt-controls">
        {/* The solved IV is what a blank field falls back to: show it, so the default is visible. */}
        <TextField
          label={t('field_whatif_vol')}
          value={model.whatIfVolText}
          onChange={(v) => { model.edit({ whatIfVolText: v }) }}
          decimal
          suffix="%"
          hint={`${t('field_implied_vol')}: ${formatDecimal(analysis.value.impliedVol.times(HUNDRED))} %`}
        />
        <TextField label={t('field_whatif_days')} value={model.whatIfDaysText} onChange={(v) => { model.edit({ whatIfDaysText: v }) }} decimal testId="optionCard.whatIf.days" />
      </div>
      {whatIf.kind === 'invalid' && <p className="opt-error">{resolve(whatIf.message)}</p>}
      {whatIf.kind === 'value' && (
        <ResultRow
          label={whatIf.value.remainingDays === 0 ? t('option_whatif_result_expiry') : t('option_whatif_result_days', whatIf.value.remainingDays)}
          value={signedText(whatIf.value.profitMoney, (it) => formatMoney(it, currency))}
          tone={profitTone(whatIf.value.profitMoney)}
        />
      )}
    </Section>
  )
}

function SizingSection({ model }: { model: OptionCardViewModel }) {
  const env = useEnvironment()
  const { t } = useStrings()
  const resolve = useResolve()
  const currency = ExchangeID.info(model.exchange).currencyCode
  // The options deposit as typed, remembered per exchange apart from the futures one.
  const [depositText, setDepositText] = useState(() => env.depositText(model.exchange, 'options'))
  const risk = model.riskChoice
  const sizing = model.sizing(parseDecimal(depositText))

  return (
    <Section title={t('section_position_sizing')} footer={t('option_sizing_footer')}>
      <TextField
        label={`${t('section_deposit')}, ${currency}`}
        value={depositText}
        onChange={(value) => {
          setDepositText(value)
          env.setDepositText(model.exchange, 'options', value)
        }}
        decimal
        testId="optionCard.deposit"
      />
      <Segmented<string>
        label={t('field_risk')}
        options={[
          ...RiskChoice.PRESETS.map((it) => ({ value: it.toString(), label: `${it.toString()} %` })),
          { value: 'custom', label: t('risk_custom') },
        ]}
        value={risk.kind === 'preset' ? risk.percent.toString() : 'custom'}
        onChange={(value) => { model.edit({ riskChoice: value === 'custom' ? RiskChoice.Custom : RiskChoice.Preset(d(value)) }) }}
        testIdPrefix="optionCard.risk."
      />
      {risk.kind === 'custom' && (
        <TextField label={t('field_risk_percent')} value={model.customRiskText} onChange={(v) => { model.edit({ customRiskText: v }) }} decimal autoFocus />
      )}
      {model.direction === 'SHORT' && (
        <TextField
          label={t('field_stop_premium')}
          value={model.stopPremiumText}
          onChange={(v) => { model.edit({ stopPremiumText: v }) }}
          decimal
          onStep={(steps) => { model.edit({ stopPremiumText: steppedText(model.stopPremiumText, model.option.minStep.gt(0) ? model.option.minStep : d(1), steps) }) }}
        />
      )}
      {sizing.kind === 'invalid' && <p className="opt-error">{resolve(sizing.message)}</p>}
      {sizing.kind === 'value' && (
        <>
          <ResultRow label={t('field_lots_count')} value={String(sizing.value.result.recommendedLots)} />
          <ResultRow label={t('field_total_risk')} value={formatMoney(sizing.value.result.totalRisk, currency)} />
          <ResultRow label={t('field_initial_margin')} value={formatMoney(sizing.value.totalMargin, currency)} />
          {sizing.value.result.limitedByMargin && <p className="opt-warning">{t('option_limited_by_margin')}</p>}
        </>
      )}
    </Section>
  )
}

/** A plain-language guide to the card, for users without an options background. */
function OptionInfoDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useStrings()
  const sections: [string, string][] = [
    ['option_info_overview_title', 'option_info_overview_body'],
    ['section_about_contract', 'option_info_contract_body'],
    ['section_option_inputs', 'option_info_inputs_body'],
    ['section_option_model', 'option_info_model_body'],
    ['section_what_if', 'option_info_whatif_body'],
    ['section_position_sizing', 'option_info_sizing_body'],
  ]
  return (
    <Dialog open={open} onClose={onClose} title={t('option_info_title')} wide
      actions={<Button variant="filled" onClick={onClose}>{t('action_close')}</Button>}>
      {sections.map(([title, body]) => (
        <div key={title}>
          <h3>{t(title)}</h3>
          <p>{t(body)}</p>
        </div>
      ))}
      <p className="opt-note">{t('option_info_disclaimer')}</p>
    </Dialog>
  )
}
