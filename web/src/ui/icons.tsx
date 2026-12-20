/** The apps' own tab glyphs (from the iOS asset catalog), drawn in the current text color. */
import type { ReactNode } from 'react'
type IconProps = { size?: number }

const frame = (size: number, children: ReactNode) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" stroke="currentColor" strokeWidth={1.8}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
)

export const FuturesIcon = ({ size = 24 }: IconProps) => frame(size, <>
  <path d="M9.1 9 V12.5 M9.1 20 V23.5 M18.9 4.5 V7 M18.9 14.5 V18" />
  <rect x="6.6" y="12.5" width="5" height="7.5" rx="1.4" />
  <rect x="16.4" y="7" width="5" height="7.5" rx="1.4" />
</>)

export const BondsIcon = ({ size = 24 }: IconProps) => frame(size, <>
  <rect x="4.5" y="4.8" width="12" height="4.8" rx="2.4" />
  <rect x="4.5" y="11.6" width="15.5" height="4.8" rx="2.4" />
  <rect x="4.5" y="18.4" width="19" height="4.8" rx="2.4" />
</>)

export const OptionsIcon = ({ size = 24 }: IconProps) => frame(size, <>
  <path d="M4 19.5 H9.3" />
  <circle cx="12.5" cy="19.5" r="2.3" />
  <path d="M14.8 17.2 L23.6 8.4" />
  <path d="M23.6 8.4 V12.4 M23.6 8.4 H19.6" />
</>)
