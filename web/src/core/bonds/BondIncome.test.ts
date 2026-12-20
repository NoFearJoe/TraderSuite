import { Temporal } from 'temporal-polyfill'
import { BondIncome, type BondIncomeCandidate } from './BondIncome'

const utc = 'UTC'

function date(year: number, month: number, day: number): Temporal.Instant {
  return Temporal.PlainDate.from({ year, month, day }).toZonedDateTime(utc).toInstant()
}

const sorted = (set: Set<number>) => [...set].sort((a, b) => a - b)

describe('BondIncome', () => {
  it('A semiannual payer covers two months, a quarterly one four', () => {
    expect(sorted(BondIncome.couponMonths(date(2026, 8, 15), 182, utc))).toEqual([2, 8])
    expect(sorted(BondIncome.couponMonths(date(2026, 1, 20), 91, utc))).toEqual([1, 4, 7, 10])

    const monthly = BondIncome.couponMonths(date(2026, 3, 1), 30, utc)
    expect(monthly.size).toBe(12)
    for (const m of [3, 4, 5, 6]) expect(monthly.has(m)).toBe(true)

    expect(BondIncome.couponMonths(date(2026, 3, 1), 0, utc).size).toBe(0)
  })

  it('Greedy cover picks the biggest gain first and reports coverage', () => {
    const c = (symbol: string, months: number[]): BondIncomeCandidate => ({ symbol, months: new Set(months) })
    const a = c('A', [1, 4, 7, 10]) // quarterly
    const b = c('B', [2, 8])
    const cc = c('C', [3, 9])
    const d = c('D', [5, 11])
    const e = c('E', [6, 12])
    const duplicate = c('F', [1, 7]) // adds nothing new

    const picked = BondIncome.greedyCover([b, duplicate, a, cc, d, e])
    expect(picked[0].symbol).toBe('A') // biggest gain first
    expect(picked.map((p) => p.symbol).sort()).toEqual(['A', 'B', 'C', 'D', 'E'])
    expect(sorted(BondIncome.coverage(picked))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
  })

  it('Impossible coverage stops without spinning', () => {
    const only: BondIncomeCandidate = { symbol: 'A', months: new Set([1, 7]) }
    const picked = BondIncome.greedyCover([only])
    expect(picked.map((p) => p.symbol)).toEqual(['A'])
    expect(sorted(BondIncome.coverage(picked))).toEqual([1, 7])
  })
})
