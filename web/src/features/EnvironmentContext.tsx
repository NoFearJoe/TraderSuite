import { createContext, useContext, type ReactNode } from 'react'
import { useObservable } from '../ui/Observable'
import type { AppEnvironment } from './AppEnvironment'

const EnvironmentContext = createContext<AppEnvironment | null>(null)

export function EnvironmentProvider({ environment, children }: { environment: AppEnvironment; children: ReactNode }) {
  return <EnvironmentContext.Provider value={environment}>{children}</EnvironmentContext.Provider>
}

/** The shared [AppEnvironment] (Android `LocalAppEnvironment`); re-renders when its selection changes. */
export function useEnvironment(): AppEnvironment {
  const environment = useContext(EnvironmentContext)
  if (!environment) throw new Error('useEnvironment outside EnvironmentProvider')
  return useObservable(environment)
}
