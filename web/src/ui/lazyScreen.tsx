import { Suspense, lazy, type ComponentType } from 'react'
import { Spinner } from './components'

/**
 * A route's screen loaded on demand, with a spinner while its chunk downloads: each tab ships its own
 * code, so a page loads only what it shows (page speed counts for search ranking).
 */
export function lazyScreen<P extends object>(load: () => Promise<ComponentType<P>>): ComponentType<P> {
  const Lazy = lazy(async () => ({ default: await load() }))
  return function LazyScreen(props: P) {
    return <Suspense fallback={<Spinner />}><Lazy {...props} /></Suspense>
  }
}
