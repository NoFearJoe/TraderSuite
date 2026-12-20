import { useEffect, useState } from 'react'
import { Star } from 'lucide-react'
import { useLiveQuery } from 'dexie-react-hooks'
import { Temporal } from 'temporal-polyfill'
import type { ContractSpec } from '../../core/ContractSpec'
import { ZERO } from '../../core/decimal'
import { ExchangeID } from '../../exchange/ExchangeTypes'
import { Banner, IconButton, ResultRow, Section } from '../../ui/components'
import { useObservable } from '../../ui/Observable'
import { useStrings } from '../../ui/strings'
import { SpecProviderError } from '../AppEnvironment'
import { useEnvironment } from '../EnvironmentContext'
import { ExpirationPolicy } from '../Expiration'
import { formatDate, formatMoney, formatPrice } from '../Formatting'
import { InstrumentArtwork } from '../InstrumentArtwork'
import { InstrumentDetail, WatchlistViewModel } from '../ViewModels'
import { useFamilyDisplayName, useResolve } from './Common'
import { ExpirationBadge } from './FuturesCommon'
import './Futures.css'

/**
 * The current contract's info beside (or, on a narrow pane, below) the calculator: the content of
 * Android's `InstrumentInfoScreen` (description, expiration, the exchange's numeric spec, a watchlist
 * toggle) without its header and calculator buttons. Web: no reminder row (no reminders).
 */
export function InstrumentInfoPanel({ detail }: { detail: InstrumentDetail }) {
  const { t } = useStrings()
  const resolve = useResolve()
  const env = useEnvironment()
  const familyName = useFamilyDisplayName()
  const [model] = useState(() => new WatchlistViewModel(env.watchlist, env.registry))
  useObservable(model)
  const [spec, setSpec] = useState<ContractSpec | null>(null)
  const [isLoadingSpec, setLoadingSpec] = useState(true)
  const [specFailed, setSpecFailed] = useState(false)
  const info = ExchangeID.info(detail.exchange)
  const currency = info.currencyCode
  const artwork = InstrumentArtwork.forFamily(detail.family)

  const stored = useLiveQuery(() => env.watchlist.all(), [env])
  useEffect(() => { if (stored) void model.reload() }, [model, stored])
  const tracked = model.isWatchlist(detail.symbol, detail.exchange)

  useEffect(() => {
    let live = true
    env.specProvider.spec(detail.symbol, detail.exchange)
      .then((it) => { if (live) setSpec(it) })
      .catch((e: unknown) => {
        if (!(e instanceof SpecProviderError)) throw e
        if (live) setSpecFailed(true)
      })
      .finally(() => { if (live) setLoadingSpec(false) })
    return () => { live = false }
  }, [env, detail.symbol, detail.exchange])

  const toggle = async () => {
    if (tracked) await model.removeWatchlist(detail.symbol, detail.exchange)
    else await model.addContract(InstrumentDetail.asSummary(detail), detail.exchange)
  }

  return (
    <aside className="instrument-info" aria-label={familyName(detail.family)} data-testid="info">
      {model.errorMessage && <Banner onDismiss={() => model.setErrorMessage(null)}>{resolve(model.errorMessage)}</Banner>}
      <div className="instrument-info__hero">
        <p className="muted">{artwork.summary ? t(artwork.summary) : t('instrument_summary_fallback', detail.symbol)}</p>
      </div>
      <Section
        title={t('section_about_contract')}
        actions={
          <IconButton
            label={t(tracked ? 'action_remove_from_watchlist' : 'action_add_to_watchlist')}
            onClick={() => void toggle()}
            data-testid="info.watchlist"
          >
            <Star size={20} fill={tracked ? 'currentColor' : 'none'} className={tracked ? 'accent' : undefined} />
          </IconButton>
        }
      >
        <div className="result-block">
          <ResultRow label={t('field_identifier')} value={detail.symbol} />
          <ResultRow label={t('field_exchange')} value={info.displayName} />
          {detail.expiration && (
            <ResultRow
              label={t('field_expiration')}
              value={
                <span className="info-expiration">
                  <ExpirationBadge status={ExpirationPolicy.status(detail.expiration, Temporal.Now.instant(), undefined, info.zone)} />
                  {formatDate(detail.expiration, info.zone)}
                </span>
              }
            />
          )}
        </div>
      </Section>
      <Section title={t('section_exchange_data')}>
        <div className="result-block">
          {isLoadingSpec && (
            <div className="loading-row"><span className="muted">{t('loading_exchange_data')}</span><span className="spinner spinner--inline" /></div>
          )}
          {!isLoadingSpec && spec && (
            <>
              <ResultRow label={t('field_price_step')} value={formatPrice(spec.minStep, spec.minStep)} />
              <ResultRow label={t('field_step_value')} value={formatMoney(spec.stepPrice, currency)} />
              <ResultRow label={t('field_initial_margin')} value={formatMoney(spec.initialMargin, currency)} />
              <ResultRow label={t('field_exchange_fee')} value={formatMoney(spec.exchangeFeePerSide ?? ZERO, currency)} />
            </>
          )}
          {!isLoadingSpec && specFailed && <p className="muted small">{t('error_load_contract_spec')}</p>}
        </div>
      </Section>
    </aside>
  )
}
