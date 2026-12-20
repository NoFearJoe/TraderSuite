import type { RouteObject } from 'react-router'
import { lazyScreen } from '../../ui/lazyScreen'

const BondsHome = lazyScreen(() => import('./Bonds').then((m) => m.BondsHome))
const PortfolioToolRoute = lazyScreen(() => import('./BondPortfolio').then((m) => m.PortfolioToolRoute))
const PortfolioCalendarRoute = lazyScreen(() => import('./BondPortfolio').then((m) => m.PortfolioCalendarRoute))
const BondCardRoute = lazyScreen(() => import('./BondCard').then((m) => m.BondCardRoute))
const StrategiesToolRoute = lazyScreen(() => import('./BondStrategies').then((m) => m.StrategiesToolRoute))
const PortfolioAnalyticsRoute = lazyScreen(() => import('./BondAnalytics').then((m) => m.PortfolioAnalyticsRoute))
const ScreenerRoute = lazyScreen(() => import('./BondScreener').then((m) => m.ScreenerRoute))
const CompareRoute = lazyScreen(() => import('./BondScreener').then((m) => m.CompareRoute))

/**
 * The bonds tab: ONE page, `/bonds`, whose last path segment only switches the tool (product owner,
 * 2026-11-18): `/bonds/portfolio?exchange=moex&id=<id>`, `/bonds/calendar?…&id=<id>`,
 * `/bonds/bond?…&symbol=<secid>&portfolio=<id>` (the portfolio its Back returns to),
 * `/bonds/strategies?…&portfolio=<id>&kind=ladder|<kind>` (an editor; without them, create by strategy),
 * `/bonds/analytics?…&id=<id>`, `/bonds/screener?…`, `/bonds/compare?…&symbols=A,B,C` (web, 2026-12-06).
 * The master list (`BondsHome`: search + portfolios) stays on the left on a wide screen; the tool opens
 * in its detail pane, which always shows something: `/bonds` itself opens the last portfolio, or the
 * "no portfolio yet" screen. Query: `exchange`, `q` the master's search, `list=1` the master full screen
 * on a phone. The screens load on demand.
 */
export const bondsRoutes: RouteObject = {
  path: 'bonds',
  element: <BondsHome />,
  children: [
    { path: 'portfolio', element: <PortfolioToolRoute /> },
    { path: 'calendar', element: <PortfolioCalendarRoute /> },
    { path: 'bond', element: <BondCardRoute /> },
    { path: 'strategies', element: <StrategiesToolRoute /> },
    { path: 'analytics', element: <PortfolioAnalyticsRoute /> },
    { path: 'screener', element: <ScreenerRoute /> },
    { path: 'compare', element: <CompareRoute /> },
  ],
}
