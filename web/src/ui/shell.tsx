import { Fragment, useEffect, type ReactNode } from 'react'
import { Link, NavLink, Outlet, useLocation, useMatch } from 'react-router'
import { useEnvironment } from '../features/EnvironmentContext'
import { BookOpen, Calculator, ClipboardList, Moon, Sun } from 'lucide-react'
import { ExchangeID } from '../exchange/ExchangeTypes'
import { useObservable } from './Observable'
import { BondsIcon, FuturesIcon, OptionsIcon } from './icons'
import { LANGUAGES, type Language } from '../i18n/i18n'
import { AppBanner } from './AppPromo'
import { IconButton } from './components'
import { LANGUAGE_NAMES, useStrings } from './strings'
import { useTheme } from './theme'
import './shell.css'

/** The last-used section, so `/` reopens it (Android `Router`). */
export const SELECTED_TAB_KEY = 'app.selectedTab'

export const SUPPORT_EMAIL = 'mesterra.co@gmail.com'
/** The website's own policy (not the apps'), served next to the app. */
export const PRIVACY_URL = '/privacy.html'

const SECTIONS = [
  { to: '/futures', key: 'tab_futures', icon: FuturesIcon },
  { to: '/bonds', key: 'tab_bonds', icon: BondsIcon },
  { to: '/options', key: 'tab_options', icon: OptionsIcon },
] as const

/**
 * The futures pages, listed under "Futures" in the sidebar (product owner, 2026-11-21): the calculators
 * (with the favorites; `/futures` resolves to the remembered contract and calculator), the journal and
 * the planning, on the selected exchange. Mirrors `FuturesPages`, which the phone's picker uses.
 */
const FUTURES_PAGES = [
  { key: 'web_futures_calculators', icon: Calculator, path: '/futures', slugs: ['', 'lot-calculator', 'averaging'], testId: 'calculators' },
  { key: 'web_tool_journal', icon: BookOpen, path: '/futures/journal', slugs: ['journal'], testId: 'journal' },
  { key: 'web_tool_planning', icon: ClipboardList, path: '/futures/planning', slugs: ['planning'], testId: 'planning' },
] as const

function FuturesSubnav() {
  const { t } = useStrings()
  const env = useEnvironment()
  useObservable(env)
  const { pathname } = useLocation()
  const slug = pathname.startsWith('/futures') ? pathname.replace(/^\/futures\/?/, '').replace(/\/$/, '') : null
  const exchange = ExchangeID.info(env.selectedExchange).rawValue
  return (
    <div className="shell__subnav">
      {FUTURES_PAGES.map(({ key, icon: Icon, path, slugs, testId }) => {
        const active = slug != null && (slugs as readonly string[]).includes(slug)
        return (
          <Link
            key={key}
            to={`${path}?exchange=${exchange}`}
            className={active ? 'shell__subnav-item active' : 'shell__subnav-item'}
            aria-current={active ? 'page' : undefined}
            data-testid={`nav.futures.${testId}`}
          >
            <Icon size={18} />
            <span>{t(key)}</span>
          </Link>
        )
      })}
    </div>
  )
}

/**
 * The frame around every screen: a left sidebar on a wide screen, the apps' bottom tabs on a phone.
 * There is no settings section on the web: language and theme sit in the sidebar/header, support
 * and privacy in the footer.
 */
export function AppShell() {
  const { t } = useStrings()
  const env = useEnvironment()
  const { pathname } = useLocation()
  // The site reopens on the last-used section, as the apps reopen on the last tab.
  useEffect(() => {
    const section = SECTIONS.find(({ to }) => pathname === to || pathname.startsWith(`${to}/`))
    if (section) env.preferences.putString(SELECTED_TAB_KEY, section.to.slice(1))
  }, [pathname, env])

  return (
    <div className="shell">
      <aside className="shell__sidebar">
        <div className="shell__brand">
          <img src="/app-icon.png" alt="" width={28} height={28} />
          <span>TraderSuite</span>
        </div>
        <nav className="shell__nav" aria-label="TraderSuite">
          {SECTIONS.map(({ to, key, icon: Icon }) => (
            <Fragment key={to}>
              <NavLink to={to} className="shell__nav-item" data-testid={`tab.${to.slice(1)}`}>
                <Icon size={22} />
                <span>{t(key)}</span>
              </NavLink>
              {to === '/futures' && <FuturesSubnav />}
            </Fragment>
          ))}
        </nav>
        <div className="shell__sidebar-bottom">
          {/* The sidebar's app promo card (`AppPromoCard`) is hidden (product owner, 2026-11-17). */}
          <AdSlot placement="sidebar" />
          <Preferences />
          <FooterLinks />
        </div>
      </aside>
      <main className="shell__main">
        <AppBanner />
        <div className="shell__mobile-bar">
          <div className="shell__brand">
            <img src="/app-icon.png" alt="" width={24} height={24} />
            <span>TraderSuite</span>
          </div>
          <Preferences compact />
        </div>
        <Outlet />
        <footer className="shell__mobile-footer">
          <AdSlot placement="bottom" />
          <FooterLinks />
        </footer>
      </main>
      <nav className="shell__tabs" aria-label="TraderSuite">
        {SECTIONS.map(({ to, key, icon: Icon }) => (
          <NavLink key={to} to={to} className="shell__tab">
            <span className="shell__tab-icon"><Icon size={22} /></span>
            <span>{t(key)}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  )
}

function Preferences({ compact }: { compact?: boolean }) {
  const { t, language, setLanguage } = useStrings()
  const [theme, setTheme] = useTheme()
  return (
    <div className={compact ? 'prefs prefs--compact' : 'prefs'}>
      <label className="prefs__language">
        <span className="visually-hidden">{t('web_language')}</span>
        <select value={language} onChange={(e) => setLanguage(e.target.value as Language)} aria-label={t('web_language')}>
          {LANGUAGES.map((l) => <option key={l} value={l}>{compact ? l.toUpperCase() : LANGUAGE_NAMES[l]}</option>)}
        </select>
      </label>
      <IconButton label={t('web_theme_toggle')} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
        {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
      </IconButton>
    </div>
  )
}

function FooterLinks() {
  const { t } = useStrings()
  return (
    <div className="footer-links">
      <a href={`mailto:${SUPPORT_EMAIL}`}>{t('action_contact_support')}</a>
      <a href={PRIVACY_URL}>{t('action_privacy_policy')}</a>
      <p className="footer-links__disclaimer">{t('web_footer_disclaimer')}</p>
    </div>
  )
}

/**
 * Where ads go. The network is not chosen yet (RELEASE_TODO), so the slot renders nothing; screens
 * never place ads inside a calculator or between an input and its result, only in these slots.
 */
export function AdSlot(_: { placement: 'sidebar' | 'bottom' | 'list' }) {
  return null
}

/**
 * List + detail. On a wide screen [master] stays on the left and the matched child route renders on
 * the right ([placeholder] when none); on a phone the child route replaces the list, as a pushed
 * screen in the apps.
 */
export function MasterDetail({ master, placeholder, basePath, footer }: {
  master: ReactNode
  placeholder?: ReactNode
  /** Under the detail, whatever it shows (the section's explanation). */
  footer?: ReactNode
  /** The route that shows the list alone (e.g. `/futures`). */
  basePath: string
}) {
  const atBase = useMatch({ path: basePath, end: true }) != null
  return (
    <div className={atBase ? 'md md--base' : 'md md--detail'}>
      <div className="md__master">{master}</div>
      <div className="md__detail">{atBase ? placeholder : <Outlet />}{footer}</div>
    </div>
  )
}
