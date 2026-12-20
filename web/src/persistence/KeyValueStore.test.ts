import { describe, expect, it } from 'vitest'
import { InMemoryKeyValueStore, type KeyValueStore, LocalStorageKeyValueStore } from './KeyValueStore'

/** A minimal `Storage` (vitest runs in node, without `localStorage`). */
class FakeStorage implements Storage {
  private readonly values = new Map<string, string>()
  get length() {
    return this.values.size
  }
  clear() {
    this.values.clear()
  }
  getItem(key: string) {
    return this.values.get(key) ?? null
  }
  key(index: number) {
    return [...this.values.keys()][index] ?? null
  }
  removeItem(key: string) {
    this.values.delete(key)
  }
  setItem(key: string, value: string) {
    this.values.set(key, value)
  }
}

function contract(name: string, make: () => KeyValueStore) {
  describe(name, () => {
    it('stores, overwrites and removes with null', () => {
      const store = make()
      expect(store.getString('tab')).toBeNull()
      store.putString('tab', 'bonds')
      store.putString('tab', 'options')
      expect(store.getString('tab')).toBe('options')
      store.putString('tab', null)
      expect(store.getString('tab')).toBeNull()
    })
  })
}

contract('InMemoryKeyValueStore', () => new InMemoryKeyValueStore())
contract('LocalStorageKeyValueStore', () => new LocalStorageKeyValueStore(new FakeStorage()))

describe('LocalStorageKeyValueStore scoping', () => {
  it('stores under its prefix', () => {
    const storage = new FakeStorage()
    storage.setItem('someOtherApp', 'x')
    const store = new LocalStorageKeyValueStore(storage)
    store.putString('language', 'de')
    expect(storage.getItem('tradersuite.language')).toBe('de')
    expect(store.getString('someOtherApp')).toBeNull()
  })

  it('degrades to not-saved when storage throws', () => {
    const broken = new FakeStorage()
    broken.setItem = () => {
      throw new Error('QuotaExceededError')
    }
    const store = new LocalStorageKeyValueStore(broken)
    expect(() => store.putString('a', '1')).not.toThrow()
    expect(store.getString('a')).toBeNull()
  })
})
