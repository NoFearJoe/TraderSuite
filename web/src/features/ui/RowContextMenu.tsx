import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'

export interface MenuItem {
  readonly label: string
  readonly icon?: ReactNode
  readonly destructive?: boolean
  readonly onSelect: () => void
}

/**
 * A right-click menu for list rows: the desktop counterpart of the apps' swipe and long-press actions.
 * `const menu = useRowContextMenu()`, then `onContextMenu={menu.open(items)}` on a row and
 * `{menu.element}` once in the screen.
 */
export function useRowContextMenu(): {
  open: (items: readonly MenuItem[]) => (event: MouseEvent) => void
  element: ReactNode
} {
  const [state, setState] = useState<{ x: number; y: number; items: readonly MenuItem[] } | null>(null)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!state) return
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key !== 'Escape') return
      if (event.type === 'pointerdown' && ref.current?.contains(event.target as Node)) return
      setState(null)
    }
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', close)
    window.addEventListener('blur', close)
    window.addEventListener('scroll', close, true)
    ref.current?.querySelector('button')?.focus()
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', close)
      window.removeEventListener('blur', close)
      window.removeEventListener('scroll', close, true)
    }
  }, [state])

  const open = (items: readonly MenuItem[]) => (event: MouseEvent) => {
    event.preventDefault()
    const height = items.length * 40 + 8
    let x = event.clientX
    let y = event.clientY
    if (event.type !== 'contextmenu') {
      // Opened by a button (mouse or keyboard): anchor under it, or above when there's no room.
      const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
      x = rect.left
      y = rect.bottom + 4 + height > window.innerHeight ? rect.top - height - 4 : rect.bottom + 4
    }
    setState({ x: Math.max(8, Math.min(x, window.innerWidth - 228)), y: Math.max(8, Math.min(y, window.innerHeight - height - 8)), items })
  }

  const element = state && (
    <div ref={ref} className="context-menu" role="menu" style={{ left: state.x, top: state.y }}>
      {state.items.map((item, index) => (
        <button
          key={`${index}:${item.label}`}
          type="button"
          role="menuitem"
          className={item.destructive ? 'context-menu__item sell' : 'context-menu__item'}
          onClick={() => {
            setState(null)
            item.onSelect()
          }}
        >
          {item.icon}
          <span>{item.label}</span>
        </button>
      ))}
    </div>
  )
  return { open, element }
}
