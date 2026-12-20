import {
  createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject,
} from 'react'
import { GraduationCap, X } from 'lucide-react'
import { Button, IconButton, InlineDialogsContext } from '../components'
import { useStrings } from '../strings'
import './Tutorial.css'

/**
 * One step of an interactive tutorial: a coach mark pointing at [target] (a CSS selector inside the
 * tutorial's stage; none = a centred card). A step with [isDone] waits for the user to do something
 * on the real UI (Next stays disabled until it returns true); [doIt] performs it for them.
 */
export interface TutorialStep {
  readonly id: string
  readonly target?: string
  readonly title: string
  readonly body: ReactNode
  readonly isDone?: () => boolean
  readonly doIt?: () => void
}

/** True inside a tutorial's stage: the tool's own "How do I use this?" buttons hide there. */
const TutorialStageContext = createContext(false)

/**
 * A full-screen tutorial: [stage] is a live, sandboxed copy of the tool (practice data), and the
 * coach marks walk through it, spotlighting one element at a time. Esc or the close button ends it.
 * Dialogs the stage opens are non-modal (see `InlineDialogsContext`), so the coach mark stays usable
 * over them and a step may point inside one. [note] replaces the bar's default practice-data note.
 */
export function Tutorial({ title, stage, steps, onClose, note }: {
  title: string
  stage: ReactNode
  steps: readonly TutorialStep[]
  onClose: () => void
  note?: string
}) {
  const { t } = useStrings()
  const [index, setIndex] = useState(0)
  const stageRef = useRef<HTMLDivElement>(null)
  const [cardHeight, setCardHeight] = useState(260)
  const cardObserver = useRef<ResizeObserver | null>(null)
  // The card's real height decides where it fits next to the target (a long step is taller).
  const cardRef = useCallback((card: HTMLDivElement | null) => {
    cardObserver.current?.disconnect()
    if (!card) return
    cardObserver.current = new ResizeObserver(() => setCardHeight(card.offsetHeight))
    cardObserver.current.observe(card)
  }, [])
  const step = steps[index]
  const rect = useTargetRect(stageRef, step.target)
  const done = useCondition(step.isDone)
  const isLast = index === steps.length - 1

  useEffect(() => {
    // Esc in a dialog of the stage (a leg editor, a picker) closes that dialog, not the tutorial.
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !document.querySelector('dialog[open]')) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // Bring the step's element into view and, for a field the user has to fill, focus it. On a phone the
  // card docks to the bottom, so the element goes to the top of the stage, clear of it.
  useEffect(() => {
    if (!step.target) return
    const element = stageRef.current?.querySelector<HTMLElement>(step.target)
    const docked = window.matchMedia('(max-width: 1023px)').matches
    element?.scrollIntoView({ block: docked ? 'start' : 'center', behavior: 'smooth' })
    if (step.isDone && element instanceof HTMLInputElement) element.focus({ preventScroll: true })
  }, [step])

  return (
    <div className="tutorial" role="dialog" aria-modal="true" aria-label={title}>
      <header className="tutorial__bar">
        <GraduationCap size={20} />
        <strong>{title}</strong>
        <span className="tutorial__note">{note ?? t('web_tutorial_demo_note')}</span>
        <IconButton label={t('web_tutorial_close')} onClick={onClose} data-testid="tutorial.close">
          <X size={20} />
        </IconButton>
      </header>
      <div className="tutorial__stage" ref={stageRef}>
        <TutorialStageContext.Provider value={true}>
          <InlineDialogsContext.Provider value={true}>{stage}</InlineDialogsContext.Provider>
        </TutorialStageContext.Provider>
        {rect && <div className="tutorial__spotlight" style={spotlightStyle(rect, stageRef.current)} aria-hidden="true" />}
      </div>
      {!rect && <div className="tutorial__scrim" aria-hidden="true" />}
      <div
        ref={cardRef}
        className={rect ? 'tutorial__card' : 'tutorial__card tutorial__card--center'}
        style={rect ? cardPosition(rect, cardHeight) : undefined}
        role="status"
        data-testid={`tutorial.step.${step.id}`}
      >
        <div className="tutorial__counter">{t('web_tutorial_step', index + 1, steps.length)}</div>
        <h2>{step.title}</h2>
        <div className="tutorial__body">{step.body}</div>
        <div className="tutorial__actions">
          {index > 0 && <Button variant="text" onClick={() => setIndex(index - 1)}>{t('web_tutorial_back')}</Button>}
          <span className="tutorial__spacer" />
          {step.doIt && !done && <Button variant="outlined" onClick={step.doIt} data-testid="tutorial.doIt">{t('web_tutorial_do_it')}</Button>}
          <Button
            variant="filled"
            disabled={!done}
            onClick={() => (isLast ? onClose() : setIndex(index + 1))}
            data-testid="tutorial.next"
          >
            {t(isLast ? 'web_tutorial_finish' : 'web_tutorial_next')}
          </Button>
        </div>
      </div>
    </div>
  )
}

/** Polls a step's condition: the user acts on the real UI, which the tutorial doesn't own. */
function useCondition(isDone: (() => boolean) | undefined): boolean {
  const [done, setDone] = useState(() => isDone?.() ?? true)
  useEffect(() => {
    if (!isDone) { setDone(true); return }
    setDone(isDone())
    const timer = setInterval(() => setDone(isDone()), 250)
    return () => clearInterval(timer)
  }, [isDone])
  return done
}

/** The target's box in viewport coordinates, followed through scrolling, resizing and re-layout. */
function useTargetRect(stage: RefObject<HTMLDivElement | null>, selector: string | undefined): DOMRect | null {
  const [rect, setRect] = useState<DOMRect | null>(null)
  const measure = useCallback(() => {
    const element = selector ? stage.current?.querySelector<HTMLElement>(selector) : null
    const next = element?.getBoundingClientRect() ?? null
    setRect((previous) => (sameRect(previous, next) ? previous : next))
  }, [stage, selector])
  useLayoutEffect(() => {
    measure()
    let frame = 0
    const loop = () => { measure(); frame = requestAnimationFrame(loop) }
    frame = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(frame)
  }, [measure])
  return rect
}

function sameRect(a: DOMRect | null, b: DOMRect | null): boolean {
  if (a == null || b == null) return a === b
  return a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height
}

const PAD = 6

/** The spotlight is a hole in a huge shadow, positioned in the stage's scrolled coordinates. */
function spotlightStyle(rect: DOMRect, stage: HTMLDivElement | null): CSSProperties {
  const box = stage?.getBoundingClientRect()
  const top = rect.top - (box?.top ?? 0) + (stage?.scrollTop ?? 0) - PAD
  const left = rect.left - (box?.left ?? 0) + (stage?.scrollLeft ?? 0) - PAD
  return { top, left, width: rect.width + PAD * 2, height: rect.height + PAD * 2 }
}

const CARD_WIDTH = 380
const GAP = 14

/**
 * Next to the target on a wide screen: below it when the card fits there, else above, else beside it
 * (kept inside the viewport). [cardHeight]: the card's measured height. On a phone the card docks to
 * the bottom (CSS), so this position is ignored there.
 */
function cardPosition(rect: DOMRect, cardHeight: number): CSSProperties {
  const viewportWidth = window.innerWidth
  const viewportHeight = window.innerHeight
  const needed = cardHeight + GAP + 16
  const left = Math.min(Math.max(rect.left, 16), viewportWidth - CARD_WIDTH - 16)
  if (viewportHeight - rect.bottom >= needed) return { top: rect.bottom + GAP, left }
  if (rect.top - 72 >= needed) return { bottom: viewportHeight - rect.top + GAP, left }
  const besideLeft = rect.right + GAP + CARD_WIDTH < viewportWidth ? rect.right + GAP : Math.max(16, rect.left - GAP - CARD_WIDTH)
  return { top: Math.max(72, Math.min(rect.top, viewportHeight - cardHeight - 16)), left: besideLeft }
}

/**
 * Types [value] into a React-controlled input the way a user would, so the component's onChange runs.
 * Used by the steps' "do it for me".
 */
export function typeInto(input: HTMLInputElement | null, value: string): void {
  if (!input) return
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

/**
 * The "How do I use this?" button a tool shows when it has a tutorial. [compact]: icon only on a phone
 * (for a crowded header), the full label on wider screens. Hidden inside a tutorial's own stage.
 */
export function HowToButton({ onClick, compact }: { onClick: () => void; compact?: boolean }) {
  const { t } = useStrings()
  const inStage = useContext(TutorialStageContext)
  if (inStage) return null
  const label = t('web_tutorial_how_to')
  return (
    <Button
      variant="text"
      icon={<GraduationCap size={18} />}
      onClick={onClick}
      className={compact ? 'how-to how-to--compact' : 'how-to'}
      title={compact ? label : undefined}
      aria-label={compact ? label : undefined}
      data-testid="tutorial.open"
    >
      {label}
    </Button>
  )
}

/** Waits until [selector] matches inside the tutorial's stage (a "do it for me" crossing screens and dialogs). */
export async function waitForStage<E extends Element = HTMLElement>(selector: string, timeoutMs = 4000): Promise<E | null> {
  const started = performance.now()
  for (;;) {
    const found = document.querySelector<E>(`.tutorial__stage ${selector}`)
    if (found) return found
    if (performance.now() - started > timeoutMs) return null
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}
