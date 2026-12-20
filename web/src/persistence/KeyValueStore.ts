/**
 * Small persistent settings, behind a seam so tests don't touch the browser (Android's
 * `KeyValueStore` in `features/AppEnvironment.kt`).
 */
export interface KeyValueStore {
  getString(key: string): string | null
  /** A null value removes the key. */
  putString(key: string, value: string | null): void
}

/**
 * `localStorage`, under a prefix so this app's keys don't collide with others on a shared origin.
 * Storage failures (private mode, quota) degrade to "not saved" instead of throwing.
 */
export class LocalStorageKeyValueStore implements KeyValueStore {
  private readonly storage: Storage
  private readonly prefix: string

  constructor(storage: Storage = globalThis.localStorage, prefix = 'tradersuite.') {
    this.storage = storage
    this.prefix = prefix
  }

  getString(key: string): string | null {
    try {
      return this.storage.getItem(this.prefix + key)
    } catch {
      return null
    }
  }

  putString(key: string, value: string | null): void {
    try {
      if (value == null) this.storage.removeItem(this.prefix + key)
      else this.storage.setItem(this.prefix + key, value)
    } catch {
      // Quota exceeded or storage disabled: the setting just isn't persisted.
    }
  }

}

export class InMemoryKeyValueStore implements KeyValueStore {
  private readonly values = new Map<string, string>()

  getString(key: string): string | null {
    return this.values.get(key) ?? null
  }

  putString(key: string, value: string | null): void {
    if (value == null) this.values.delete(key)
    else this.values.set(key, value)
  }
}
