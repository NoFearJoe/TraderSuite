import type { RouteObject } from 'react-router'
import { lazyScreen } from '../../ui/lazyScreen'

const FuturesLayout = lazyScreen(() => import('./Home').then((m) => m.FuturesLayout))
const FuturesResolveRoute = lazyScreen(() => import('./Home').then((m) => m.FuturesResolveRoute))
const FuturesWorkspaceRoute = lazyScreen(() => import('./Home').then((m) => m.FuturesWorkspaceRoute))
const FuturesJournalRoute = lazyScreen(() => import('./Trades').then((m) => m.FuturesJournalRoute))
const FuturesPlanningRoute = lazyScreen(() => import('./Trades').then((m) => m.FuturesPlanningRoute))

/**
 * The futures tab: ONE page, `/futures`, whose last path segment only switches the calculator (product
 * owner, 2026-11-18): `/futures/lot-calculator?exchange=moex&family=Si&contract=SiZ6`,
 * `/futures/averaging?…`. The favorites are the middle pane; the right pane always shows a calculator
 * for the current contract with the contract's info. `/futures` (or a calculator without a `contract`)
 * resolves to the remembered contract. On a phone the calculator is the screen and `?favorites` opens
 * the list. The journal and trade planning are per exchange (`/futures/journal?exchange=moex`,
 * `/futures/planning?…`, product owner 2026-11-21). The screens load on demand.
 */
export const futuresRoutes: RouteObject = {
  path: 'futures',
  element: <FuturesLayout />,
  children: [
    { index: true, element: <FuturesResolveRoute /> },
    { path: 'lot-calculator', element: <FuturesWorkspaceRoute calc="lot" /> },
    { path: 'averaging', element: <FuturesWorkspaceRoute calc="averaging" /> },
    { path: 'journal', element: <FuturesJournalRoute /> },
    { path: 'planning', element: <FuturesPlanningRoute /> },
  ],
}
