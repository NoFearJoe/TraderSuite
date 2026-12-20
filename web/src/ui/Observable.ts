import { useSyncExternalStore } from 'react'

/**
 * The web counterpart of Compose state in Android view models: a view model extends this, keeps its
 * state in plain fields and calls [changed] after mutating them; components re-render through
 * [useObservable]. View models stay free of React, so they are unit-tested directly.
 */
export class Observable {
  private listeners = new Set<() => void>()
  private version = 0

  protected changed(): void {
    this.version++
    for (const listener of this.listeners) listener()
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  readonly snapshot = (): number => this.version
}

/** Re-renders the component whenever [model] calls `changed()`. */
export function useObservable<T extends Observable>(model: T): T {
  useSyncExternalStore(model.subscribe, model.snapshot, model.snapshot)
  return model
}
