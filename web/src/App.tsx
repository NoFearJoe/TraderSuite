import { createBrowserRouter, Navigate, RouterProvider } from 'react-router'
import { AppShell, SELECTED_TAB_KEY } from './ui/shell'
import { StringsProvider, useStrings } from './ui/strings'
import { EmptyState, Page } from './ui/components'
import { EnvironmentProvider, useEnvironment } from './features/EnvironmentContext'
import type { AppEnvironment } from './features/AppEnvironment'
import { futuresRoutes } from './features/ui/FuturesRoutes'
import { bondsRoutes } from './features/ui/BondsRoutes'
import { optionsRoutes } from './features/ui/OptionsRoutes'

/** `/` opens the last-used section (Android `Router`), futures on a first visit. */
function LastSection() {
  const env = useEnvironment()
  const saved = env.preferences.getString(SELECTED_TAB_KEY)
  return <Navigate to={`/${saved === 'bonds' || saved === 'options' ? saved : 'futures'}`} replace />
}

function NotFound() {
  const { t } = useStrings()
  return <Page><EmptyState title={t('web_not_found')} /></Page>
}

const router = createBrowserRouter([
  {
    path: '/',
    element: <AppShell />,
    children: [
      { index: true, element: <LastSection /> },
      futuresRoutes,
      bondsRoutes,
      optionsRoutes,
      { path: '*', element: <NotFound /> },
    ],
  },
])

export default function App({ environment }: { environment: AppEnvironment }) {
  return (
    <StringsProvider>
      <EnvironmentProvider environment={environment}>
        <RouterProvider router={router} />
      </EnvironmentProvider>
    </StringsProvider>
  )
}
