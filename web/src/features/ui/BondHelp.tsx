import { lazy, Suspense, useState } from 'react'
import { HowToButton } from '../../ui/tutorial/Tutorial'
import type { BondTutorialKind } from './BondTutorials'

// Loaded on demand: the tutorials carry their own copy of the bonds routes and the practice market.
const BondTutorial = lazy(() => import('./BondTutorials'))

/**
 * "How do I use this?" on a bonds screen: the portfolio, the bond card or the strategies tutorial.
 * Always the last header action, top right (icon-only on a phone).
 */
export function BondHelp({ kind }: { kind: BondTutorialKind }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <HowToButton onClick={() => setOpen(true)} compact />
      {open && (
        <Suspense fallback={null}>
          <BondTutorial kind={kind} onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </>
  )
}
