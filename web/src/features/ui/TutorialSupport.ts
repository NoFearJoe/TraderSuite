import { useEffect, useState } from 'react'
import type { Decimal } from '../../core/decimal'
import type { AppEnvironment } from '../AppEnvironment'
import { formatMoney, parseDecimal } from '../Formatting'

/*
 * Helpers shared by the tutorials' stages and steps: the practice environment's lifetime, reading and
 * filling the stage's real fields.
 */

/** A practice environment made by [make], its database deleted when the tutorial closes. */
export function usePracticeEnvironment(make: () => Promise<AppEnvironment>, deps: readonly unknown[]): AppEnvironment | null {
  const [env, setEnv] = useState<AppEnvironment | null>(null)
  useEffect(() => {
    let created: AppEnvironment | null = null
    let live = true
    void make().then((it) => {
      created = it
      if (live) setEnv(it)
      else void it.database.delete()
    })
    return () => {
      live = false
      if (created) void created.database.delete()
    }
  }, deps) // eslint-disable-line react-hooks/exhaustive-deps
  return env
}

/** An element of the tutorial's stage. */
export const stageElement = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(`.tutorial ${selector}`)

/** A stage input by its test id. */
export const stageInput = (testId: string) => stageElement<HTMLInputElement>(`[data-testid="${testId}"]`)

/** True when the stage field [testId] holds [value] as a number (any formatting the parser accepts). */
export function fieldHolds(testId: string, value: string): boolean {
  const typed = parseDecimal(stageInput(testId)?.value ?? '')
  return typed != null && typed.eq(value)
}

/** Money for the copy: non-breaking group spaces, so a sum never wraps in the card's text. */
export function unbreakable(text: string): string {
  return text.replace(/[  ]/g, ' ')
}

export function moneyText(amount: Decimal, currency: string): string {
  return unbreakable(formatMoney(amount, currency))
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Lets React apply the last state change before the next simulated action. */
export const settle = () => pause(60)
