import { useState } from 'react'
import { X } from 'lucide-react'
import { IconButton } from './components'
import { useStrings } from './strings'
import './AppPromo.css'

/** The apps' store pages. RuStore carries the free build for the Russian audience. */
export const STORE_URLS = {
  appStore: 'https://apps.apple.com/app/id6782816260',
  googlePlay: 'https://play.google.com/store/apps/details?id=com.mesterra.tradersuite',
  ruStore: 'https://www.rustore.ru/catalog/app/com.mesterra.tradersuite',
} as const

export type Platform = 'ios' | 'android' | 'desktop'

/** iPhone/iPad (iPadOS reports a Mac with touch), Android, or anything else. */
export function detectPlatform(userAgent = navigator.userAgent, maxTouchPoints = navigator.maxTouchPoints ?? 0): Platform {
  if (/iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)) return 'ios'
  if (/Android/i.test(userAgent)) return 'android'
  return 'desktop'
}

/**
 * Safari on iOS shows Apple's own Smart App Banner from the `apple-itunes-app` meta tag in
 * index.html, so the site's banner would be a duplicate there; other iOS browsers don't show Apple's.
 */
export function showsNativeBanner(userAgent = navigator.userAgent): boolean {
  return detectPlatform(userAgent) === 'ios' && /Safari/.test(userAgent) && !/CriOS|FxiOS|EdgiOS|OPiOS|YaBrowser/.test(userAgent)
}

const DISMISS_KEY = 'web.appBanner.dismissedAt'
const DISMISS_DAYS = 14

function dismissedRecently(): boolean {
  const at = Number(localStorage.getItem(DISMISS_KEY))
  return Number.isFinite(at) && Date.now() - at < DISMISS_DAYS * 86_400_000
}

/**
 * The "get the app" banner on phones and tablets, pointing at the device's store: App Store on iOS,
 * Google Play on Android (RuStore for Russian, where the app is free). Hidden for two weeks once
 * dismissed.
 */
export function AppBanner() {
  const { t, language } = useStrings()
  const [hidden, setHidden] = useState(() => dismissedRecently())
  const platform = detectPlatform()
  if (hidden || platform === 'desktop' || showsNativeBanner()) return null

  const store = platform === 'ios'
    ? { url: STORE_URLS.appStore, name: t('web_promo_store_app_store') }
    : language === 'ru'
      ? { url: STORE_URLS.ruStore, name: t('web_promo_store_rustore') }
      : { url: STORE_URLS.googlePlay, name: t('web_promo_store_google_play') }

  const dismiss = () => {
    localStorage.setItem(DISMISS_KEY, String(Date.now()))
    setHidden(true)
  }

  return (
    <div className="app-banner" role="complementary" aria-label={t('web_promo_title')}>
      <IconButton label={t('web_promo_dismiss')} className="app-banner__close" onClick={dismiss}>
        <X size={16} />
      </IconButton>
      <img src="/app-icon.png" alt="" width={44} height={44} className="app-banner__icon" />
      <div className="app-banner__text">
        <strong>TraderSuite</strong>
        <span>{t('web_promo_banner_subtitle')}</span>
        <span className="app-banner__store">{store.name}</span>
      </div>
      <a className="app-banner__get" href={store.url} target="_blank" rel="noopener">{t('web_promo_get')}</a>
    </div>
  )
}

/** The desktop promo card: every store, in the sidebar. RuStore is listed for Russian. */
export function AppPromoCard() {
  const { t, language } = useStrings()
  const stores = [
    { url: STORE_URLS.appStore, name: t('web_promo_store_app_store'), icon: <AppleGlyph /> },
    { url: STORE_URLS.googlePlay, name: t('web_promo_store_google_play'), icon: <PlayGlyph /> },
    ...(language === 'ru' ? [{ url: STORE_URLS.ruStore, name: t('web_promo_store_rustore'), icon: <RuStoreGlyph /> }] : []),
  ]
  return (
    <aside className="app-promo" aria-label={t('web_promo_title')}>
      <div className="app-promo__head">
        <img src="/app-icon.png" alt="" width={36} height={36} />
        <strong>{t('web_promo_title')}</strong>
      </div>
      <p>{t('web_promo_body')}</p>
      <div className="app-promo__stores">
        {stores.map((store) => (
          <a key={store.url} className="store-badge" href={store.url} target="_blank" rel="noopener">
            {store.icon}
            <span>{store.name}</span>
          </a>
        ))}
      </div>
    </aside>
  )
}

const AppleGlyph = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M16.37 12.6c-.02-2.2 1.8-3.26 1.88-3.31-1.03-1.5-2.62-1.7-3.18-1.72-1.35-.14-2.64.8-3.33.8-.69 0-1.74-.78-2.87-.76-1.47.02-2.83.86-3.59 2.18-1.53 2.66-.39 6.6 1.1 8.75.73 1.05 1.6 2.24 2.73 2.2 1.1-.05 1.51-.71 2.84-.71 1.32 0 1.7.71 2.86.69 1.18-.02 1.93-1.07 2.65-2.13.84-1.22 1.18-2.4 1.2-2.46-.03-.01-2.3-.88-2.32-3.5zM14.2 6.13c.6-.73 1.01-1.75.9-2.76-.87.04-1.92.58-2.54 1.31-.56.64-1.05 1.67-.92 2.66.97.08 1.96-.49 2.56-1.21z" />
  </svg>
)

const PlayGlyph = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M4 3.2v17.6c0 .3.3.5.6.4l9.6-9.2L4.6 2.8c-.3-.1-.6.1-.6.4z" fill="#00c3ff" />
    <path d="M17.6 8.6 14.2 12l3.4 3.3 3.8-2.2c.7-.4.7-1.4 0-1.8l-3.8-2.7z" fill="#ffd400" />
    <path d="M4.6 2.8 14.2 12l3.4-3.4L5.3 2.5c-.2-.1-.5-.1-.7.3z" fill="#00f076" />
    <path d="m4.6 21.2 9.6-9.2 3.4 3.3-12.3 6.2c-.2.1-.5 0-.7-.3z" fill="#ff3a44" />
  </svg>
)

const RuStoreGlyph = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
    <rect width="24" height="24" rx="6" fill="#0077ff" />
    <path d="M7 6.5h6.2c2.2 0 3.8 1.3 3.8 3.4 0 1.5-.8 2.6-2.1 3.1l2.6 4.5h-2.9l-2.3-4.1H9.6v4.1H7V6.5zm2.6 2.2v2.6h3.3c.9 0 1.4-.5 1.4-1.3s-.5-1.3-1.4-1.3H9.6z" fill="#fff" />
  </svg>
)
