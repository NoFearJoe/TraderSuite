import { Observable } from './Observable'

class Counter extends Observable {
  count = 0
  increment() { this.count++; this.changed() }
}

describe('Observable', () => {
  it('notifies subscribers and bumps the snapshot', () => {
    const counter = new Counter()
    const seen: number[] = []
    const unsubscribe = counter.subscribe(() => seen.push(counter.count))
    counter.increment()
    unsubscribe()
    counter.increment()
    expect(seen).toEqual([1])
    expect(counter.snapshot()).toBe(2)
  })
})
