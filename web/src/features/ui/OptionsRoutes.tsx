import type { RouteObject } from 'react-router'
import { lazyScreen } from '../../ui/lazyScreen'

const OptionsHome = lazyScreen(() => import('./Options').then((m) => m.OptionsHome))
const OptionChainScreen = lazyScreen(() => import('./Options').then((m) => m.OptionChainScreen))
const OptionCardScreen = lazyScreen(() => import('./OptionCard').then((m) => m.OptionCardScreen))
const OptionStrategyEditorScreen = lazyScreen(() => import('./OptionStrategies').then((m) => m.OptionStrategyEditorScreen))

/**
 * The options tab: ONE page, `/options`, whose last path segment only switches the tool (product owner,
 * 2026-11-18): `/options/chain?exchange=moex&underlying=Si`, `/options/option?…&underlying=Si&symbol=…`
 * (`f=` the price typed on the chain), `/options/strategy?…&id=<id>`. The board is the master list;
 * `/options` itself opens the last selected underlying's chain (or the board's first), and on a phone
 * `?list=1` shows the board full screen.
 */
export const optionsRoutes: RouteObject = {
  path: 'options',
  element: <OptionsHome />,
  children: [
    { path: 'chain', element: <OptionChainScreen /> },
    { path: 'option', element: <OptionCardScreen /> },
    { path: 'strategy', element: <OptionStrategyEditorScreen /> },
  ],
}
