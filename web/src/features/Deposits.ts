import { type Decimal, d } from '../core/decimal'
import type { TradeEntity } from '../persistence/Entities'
import { randomUUID } from '../persistence/Entities'
import { parseDecimal } from './Formatting'

/*
 * Deposits on the web (product owner, 2026-11-22; reverses "no deposits" of 2026-11-17): some traders
 * keep their money on several accounts. A deposit is a name, a balance and an optional default risk,
 * per exchange (the futures tools). The calculators size from the selected one, and the journal and the
 * planning show the selected one's trades. They live in the preferences, as the typed amount did.
 */

export interface Deposit {
  readonly id: string
  /** As typed; empty = the default name ("Main account") in the UI language. */
  readonly name: string
  /** The balance as typed, in the exchange's currency; empty = not set yet. */
  readonly balanceText: string
  /** The default risk per trade in whole percent as typed ("1.5"); empty = none. */
  readonly riskText: string
}

/** What a deposit form may get wrong. */
export interface DepositProblems {
  readonly name?: 'empty'
  readonly balance?: 'invalid'
  readonly risk?: 'invalid'
}

export const Deposits = {
  make(init: Partial<Deposit> = {}): Deposit {
    return { id: randomUUID(), name: '', balanceText: '', riskText: '', ...init }
  },

  /** The stored list; anything unreadable is dropped. */
  decode(raw: string | null): Deposit[] {
    if (!raw) return []
    try {
      const list = JSON.parse(raw) as unknown
      if (!Array.isArray(list)) return []
      return list
        .filter((it): it is Record<string, unknown> => typeof it === 'object' && it != null && typeof (it as Record<string, unknown>).id === 'string')
        .map((it) => ({
          id: it.id as string,
          name: typeof it.name === 'string' ? it.name : '',
          balanceText: typeof it.balanceText === 'string' ? it.balanceText : '',
          riskText: typeof it.riskText === 'string' ? it.riskText : '',
        }))
    } catch {
      return []
    }
  },

  encode(list: readonly Deposit[]): string {
    return JSON.stringify(list.map(({ id, name, balanceText, riskText }) => ({ id, name, balanceText, riskText })))
  },

  /** The balance; null while empty, unreadable or not positive. */
  balance(deposit: Deposit): Decimal | null {
    const value = parseDecimal(deposit.balanceText)
    return value != null && value.gt(0) ? value : null
  },

  /** The default risk in whole percent; null without one. */
  riskPercent(deposit: Deposit): Decimal | null {
    const value = parseDecimal(deposit.riskText)
    return value != null && value.gt(0) && value.lte(100) ? value : null
  },

  /** A deposit form's problems: a name is required; a balance and a risk are optional but must read. */
  validate(form: Pick<Deposit, 'name' | 'balanceText' | 'riskText'>): DepositProblems {
    const problems: { name?: 'empty'; balance?: 'invalid'; risk?: 'invalid' } = {}
    if (form.name.trim() === '') problems.name = 'empty'
    if (form.balanceText.trim() !== '') {
      const value = parseDecimal(form.balanceText)
      if (value == null || value.lte(0)) problems.balance = 'invalid'
    }
    if (form.riskText.trim() !== '') {
      const value = parseDecimal(form.riskText)
      if (value == null || value.lte(0) || value.gt(d(100))) problems.risk = 'invalid'
    }
    return problems
  },

  /**
   * Whether [trade] belongs to [deposit] among [deposits]. Trades saved before deposits existed have
   * none and belong to the first deposit (the one the typed amount became).
   */
  owns(deposits: readonly Deposit[], deposit: Deposit, trade: TradeEntity): boolean {
    if (trade.depositID != null && deposits.some((it) => it.id === trade.depositID)) return trade.depositID === deposit.id
    return deposits[0]?.id === deposit.id
  },
}
