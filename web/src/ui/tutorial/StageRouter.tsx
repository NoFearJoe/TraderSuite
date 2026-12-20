import { useState, type ContextType } from 'react'
import { createMemoryRouter, RouterProvider, UNSAFE_LocationContext, UNSAFE_RouteContext, type RouteObject } from 'react-router'

export type StageRouterInstance = ReturnType<typeof createMemoryRouter>

/**
 * An in-memory router for a tutorial's stage: the real screens with their real routes (params,
 * search, navigation between screens) without touching the browser's URL or history. Created once per
 * tutorial; the caller may read `router.state.location` or call `router.navigate` from its steps.
 */
export function useStageRouter(routes: RouteObject[], initialEntry: string): StageRouterInstance {
  const [router] = useState(() => createMemoryRouter(routes, { initialEntries: [initialEntry] }))
  return router
}

/**
 * Renders [router] inside the app's own router. React Router forbids nesting routers, so the outer
 * location and route contexts are reset to their defaults first; the inner provider supplies every
 * routing context its screens read, so nothing leaks between the two.
 */
export function StageRouter({ router }: { router: StageRouterInstance }) {
  return (
    <UNSAFE_LocationContext.Provider value={null as unknown as ContextType<typeof UNSAFE_LocationContext>}>
      <UNSAFE_RouteContext.Provider value={ROOT_ROUTE}>
        <RouterProvider router={router} />
      </UNSAFE_RouteContext.Provider>
    </UNSAFE_LocationContext.Provider>
  )
}

const ROOT_ROUTE: ContextType<typeof UNSAFE_RouteContext> = { outlet: null, matches: [], isDataRoute: false }
