import { Averaging, type ExistingPosition } from '../core/Averaging'
import { CommissionModel } from '../core/CommissionModel'
import type { ContractSpec } from '../core/ContractSpec'
import { CalculationError, type Decimal, ZERO, d, over } from '../core/decimal'
import { InverseSizing, PositionSizing } from '../core/PositionSizing'
import { TakeProfits, type TakeProfitPlan, type TakeProfitTarget } from '../core/TakeProfits'
import { adverseTicks, type TradeDirection } from '../core/TradeDirection'
import { parseDecimal } from './Formatting'

/*
 * Calculator inputs and their pure calculation (Android `Calculators.kt`). The inputs are plain
 * mutable classes; the screens' view models (`ViewModels.ts`) mutate them and notify.
 */

const HUNDRED = d(100)

/** The risk-per-trade choice: a standard preset (whole percent) or a custom value. */
export type RiskChoice = { readonly kind: 'preset'; readonly percent: Decimal } | { readonly kind: 'custom' }

/** The draft text of a choice: the preset's whole percent, null for a custom risk. */
export function toDraft(choice: RiskChoice): string | null {
  return choice.kind === 'preset' ? choice.percent.toString() : null
}

export function riskFromDraft(preset: string | null | undefined): RiskChoice {
  const percent = preset == null ? null : parseDecimal(preset)
  return percent == null ? RiskChoice.Custom : RiskChoice.Preset(percent)
}

export const RiskChoice = {
  Preset: (percent: Decimal): RiskChoice => ({ kind: 'preset', percent }),
  Custom: { kind: 'custom' } as RiskChoice,
  /** Standard risk presets, in whole percent. */
  PRESETS: [1, 2, 3, 5].map((it) => d(it)) as readonly Decimal[],
  DEFAULT: { kind: 'preset', percent: d(1) } as RiskChoice,
  /** Kotlin's `RiskChoice.toDraft()` extension. */
  toDraft,
  equals(a: RiskChoice, b: RiskChoice): boolean {
    if (a.kind === 'custom' || b.kind === 'custom') return a.kind === b.kind
    return a.percent.eq(b.percent)
  },
}

/** Which calculator a saved draft belongs to; the persisted `CalcDraftEntity.kindRaw`. */
export type CalcKind = 'lot' | 'averaging' | 'option'
export const CalcKind = {
  LOT: 'lot' as CalcKind,
  AVERAGING: 'averaging' as CalcKind,
  OPTION: 'option' as CalcKind,
  entries: ['lot', 'averaging', 'option'] as const,
}

/** Parse a draft payload; null when it isn't a JSON object (an unreadable draft is just no draft). */
export function decodeDraftJson(json: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(json)
    return value != null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

const str = (value: unknown, fallback: string): string => (typeof value === 'string' ? value : fallback)
const bool = (value: unknown, fallback: boolean): boolean => (typeof value === 'boolean' ? value : fallback)
/** The preset field: absent means the default ("1"), an explicit null means custom. */
const preset = (value: unknown): string | null => (value === null ? null : typeof value === 'string' ? value : '1')

/** One take-profit level as typed: a price, and lots (blank = an even share of the rest). */
export interface TakeProfitInput {
  readonly id: string
  readonly priceText: string
  readonly lotsText: string
}

/** A take-profit level in a saved draft. */
export interface TakeProfitDraft {
  readonly priceText: string
  readonly lotsText: string
}

export const TakeProfitInput = {
  make: (priceText = '', lotsText = ''): TakeProfitInput => ({ id: crypto.randomUUID(), priceText, lotsText }),
  /** The level to plan with; null while the price is unreadable or the lots aren't a whole number. */
  target(input: TakeProfitInput): TakeProfitTarget | null {
    const price = parseDecimal(input.priceText)
    if (price == null || price.lte(0)) return null
    if (input.lotsText.trim() === '') return { price, lots: null }
    const lots = parseLots(input.lotsText)
    return lots == null || lots <= 0 ? null : { price, lots }
  },
  fromDraft: (drafts: readonly TakeProfitDraft[]): TakeProfitInput[] =>
    drafts
      .filter((it) => it.priceText.trim() !== '' || it.lotsText.trim() !== '')
      .map((it) => TakeProfitInput.make(it.priceText, it.lotsText)),
  toDraft: (inputs: readonly TakeProfitInput[]): TakeProfitDraft[] =>
    inputs.map((it) => ({ priceText: it.priceText, lotsText: it.lotsText })),
  decodeDrafts(raw: unknown): TakeProfitDraft[] {
    return (Array.isArray(raw) ? raw : [])
      .filter((it): it is Record<string, unknown> => it != null && typeof it === 'object')
      .map((it) => ({ priceText: str(it.priceText, ''), lotsText: str(it.lotsText, '') }))
  },
}

/** The take-profit part of a calculator's result. */
export type TakeProfitDisplay =
  /** No level entered. */
  | { readonly kind: 'none' }
  /** A level is not filled in yet (or not a readable number). */
  | { readonly kind: 'incomplete' }
  /** A string key and its arguments. */
  | { readonly kind: 'invalid'; readonly message: string; readonly args: readonly unknown[] }
  | {
    readonly kind: 'plan'
    readonly plan: TakeProfitPlan
    /** Profit at every level over the loss at the stop; null without a loss to compare to. */
    readonly rewardToRisk: Decimal | null
  }

/** The levels typed in, parsed; null when one isn't readable. */
export function takeProfitTargets(inputs: readonly TakeProfitInput[]): TakeProfitTarget[] | null {
  const targets = inputs.map(TakeProfitInput.target)
  return targets.every((it) => it != null) ? (targets as TakeProfitTarget[]) : null
}

/** Plan [inputs] on a position of [lots] at [entry] that loses [risk] at the stop. */
export function takeProfitDisplay(args: {
  inputs: readonly TakeProfitInput[]
  direction: TradeDirection
  entry: Decimal
  lots: number
  risk: Decimal
  spec: ContractSpec
}): TakeProfitDisplay {
  const { inputs, direction, entry, lots, risk, spec } = args
  // Nothing to take profit on: a lot count the levels exceed would only be noise.
  if (inputs.length === 0 || lots <= 0) return { kind: 'none' }
  const targets = takeProfitTargets(inputs)
  if (targets == null) return { kind: 'incomplete' }
  const outcome = TakeProfits.plan({
    direction,
    entry,
    lots,
    targets,
    minStep: spec.minStep,
    stepPrice: spec.stepPrice,
    commissionRoundTripPerLot: CommissionModel.roundTripPerLot(CommissionModel.fromSpec(spec, ZERO)),
  })
  if (outcome.kind === 'invalid') {
    const problem = outcome.problem
    return problem.kind === 'wrongSide'
      ? { kind: 'invalid', message: direction === 'LONG' ? 'web_error_tp_below_entry_long' : 'web_error_tp_above_entry_short', args: [problem.index + 1] }
      : { kind: 'invalid', message: 'web_error_tp_too_many_lots', args: [lots] }
  }
  return { kind: 'plan', plan: outcome.plan, rewardToRisk: TakeProfits.rewardToRisk(outcome.plan.totalProfit, risk) }
}

/** What the take-profit dialog shows while a level is typed: its profit, and the lots "all" puts in. */
export interface TakeProfitPreview {
  /** The position's lots; null until the calculator sizes it. */
  readonly positionLots: number | null
  /** The position's lots less the ones other levels name: what "all lots" fills in. */
  readonly freeLots: number | null
  /** The levels planned with the edited one in place ('none' without a price). */
  readonly display: TakeProfitDisplay
  /** The edited level's place in [display]'s legs. */
  readonly index: number
}

/**
 * [levels] with level [id] (a new one when null) typed as [priceText] × [lotsText], planned by [run]: the
 * calculator's lots and take-profit display for a set of levels, or null while it doesn't size.
 */
export function previewTakeProfit(
  levels: readonly TakeProfitInput[],
  id: string | null,
  priceText: string,
  lotsText: string,
  run: (levels: readonly TakeProfitInput[]) => { lots: number; takeProfit: TakeProfitDisplay } | null,
): TakeProfitPreview {
  const found = id == null ? -1 : levels.findIndex((it) => it.id === id)
  const edited: TakeProfitInput = { id: id ?? 'preview', priceText: priceText.trim(), lotsText: lotsText.trim() }
  const next = found < 0 ? [...levels, edited] : levels.map((it, i) => (i === found ? edited : it))
  const index = found < 0 ? levels.length : found
  const result = run(next)
  if (result == null) return { positionLots: null, freeLots: null, display: { kind: 'none' }, index }
  const named = levels
    .filter((it) => it.id !== id)
    .reduce((sum, it) => sum + (TakeProfitInput.target(it)?.lots ?? 0), 0)
  return {
    positionLots: result.lots,
    freeLots: Math.max(0, result.lots - named),
    display: edited.priceText === '' ? { kind: 'none' } : result.takeProfit,
    index,
  }
}

/**
 * What the lot calculator solves for (web, product owner 2026-11-28): the lots from the risk and the
 * stop (the default), the risk from the lots and the stop, or the stop from the lots and the risk.
 */
export type LotCalcMode = 'lots' | 'risk' | 'stop'
export const LOT_CALC_MODES = ['lots', 'risk', 'stop'] as const satisfies readonly LotCalcMode[]

const mode = (value: unknown): LotCalcMode =>
  typeof value === 'string' && (LOT_CALC_MODES as readonly string[]).includes(value) ? (value as LotCalcMode) : 'lots'

/** A snapshot of the lot-sizing screen's input fields, persisted between visits. */
export interface LotCalcDraft {
  readonly isLong: boolean
  /** Web: what the calculator solves for. */
  readonly mode: LotCalcMode
  readonly entryText: string
  readonly stopText: string
  /** Web: the typed lots, an input of the risk and stop modes. */
  readonly lotsText: string
  /** The preset's whole percent; null for a custom risk. */
  readonly riskPreset: string | null
  readonly customRiskText: string
  /** Web: the take-profit levels. */
  readonly takeProfits: readonly TakeProfitDraft[]
}

export function LotCalcDraft(init: Partial<LotCalcDraft> = {}): LotCalcDraft {
  return {
    isLong: true, mode: 'lots', entryText: '', stopText: '', lotsText: '', riskPreset: '1', customRiskText: '', takeProfits: [], ...init,
  }
}

/** Nothing worth restoring: the price and lot fields are blank and no take-profit is typed. */
LotCalcDraft.isEmpty = (draft: LotCalcDraft): boolean =>
  draft.entryText.trim() === '' && draft.stopText.trim() === '' && draft.lotsText.trim() === '' &&
  draft.takeProfits.every(isBlankTakeProfit)

LotCalcDraft.encode = (draft: LotCalcDraft): string => JSON.stringify(draft)

/** Null when unreadable; unknown keys are ignored, missing ones take the defaults. */
LotCalcDraft.decode = (json: string): LotCalcDraft | null => {
  const raw = decodeDraftJson(json)
  if (raw == null) return null
  return {
    isLong: bool(raw.isLong, true),
    mode: mode(raw.mode),
    entryText: str(raw.entryText, ''),
    stopText: str(raw.stopText, ''),
    lotsText: str(raw.lotsText, ''),
    riskPreset: preset(raw.riskPreset),
    customRiskText: str(raw.customRiskText, ''),
    takeProfits: TakeProfitInput.decodeDrafts(raw.takeProfits),
  }
}

function isBlankTakeProfit(draft: TakeProfitDraft): boolean {
  return draft.priceText.trim() === '' && draft.lotsText.trim() === ''
}

/** Display-ready result of the lot-sizing calculation, in any [LotCalcMode]. */
export interface LotCalcResult {
  readonly lots: number
  /** The stop: typed, or found in the stop mode. */
  readonly stop: Decimal
  /** Ticks from the entry to [stop]. */
  readonly adverseTicks: Decimal
  /** Money lost at the stop for [lots], commission included. */
  readonly lossAtStop: Decimal
  /** [lossAtStop] as a fraction of the deposit (0.0192 = 1.92 %). */
  readonly riskShare: Decimal
  /** Total initial margin (ГО) for [lots]. */
  readonly margin: Decimal
  /** Position notional for [lots]: entry price converted to money. */
  readonly positionValue: Decimal
  /** Lots mode: the margin, not the risk, capped [lots]. */
  readonly limitedByMargin: boolean
  /** Risk and stop modes: the deposit can't cover the margin of the typed lots. */
  readonly exceedsMargin: boolean
  /**
   * Risk mode: how the found risk compares with the risk chosen in the chip (whole percent), when it
   * says something. `roundedDown`: under it only because the lots are the most the chosen risk allows,
   * rounded down to a whole lot (what the lots mode sized); `over`: above it. Null otherwise.
   */
  readonly setRisk: { readonly percent: Decimal; readonly relation: 'roundedDown' | 'over' } | null
  /** Web: the profit at the take-profit levels. */
  readonly takeProfit: TakeProfitDisplay
}

/** The outcome of a calculation over the current inputs. */
export type CalcOutcome<T> =
  /** Not enough input yet. */
  | { readonly kind: 'empty' }
  /** A message to show: a string key. */
  | { readonly kind: 'invalid'; readonly message: string }
  | { readonly kind: 'value'; readonly value: T }

export const CalcOutcome = {
  Empty: { kind: 'empty' } as CalcOutcome<never>,
  Invalid: (message: string): CalcOutcome<never> => ({ kind: 'invalid', message }),
  Value: <T>(value: T): CalcOutcome<T> => ({ kind: 'value', value }),
  valueOf: <T>(outcome: CalcOutcome<T>): T | null => (outcome.kind === 'value' ? outcome.value : null),
}

function riskWholePercentOf(choice: RiskChoice, customRiskText: string): Decimal | null {
  return choice.kind === 'preset' ? choice.percent : parseDecimal(customRiskText)
}

function messageFor(e: CalculationError, direction: TradeDirection, long: string, short: string): string {
  switch (e.kind) {
    case 'stopOnWrongSide':
      return direction === 'LONG' ? long : short
    case 'nonPositiveDeposit':
      return 'error_deposit_balance_positive'
    case 'invalidSpec':
      return 'error_invalid_contract_params'
    case 'noSolution':
      return 'web_error_risk_below_tick'
    default:
      return 'error_calculation_failed'
  }
}

/** The lot-sizing screen's inputs and pure calculation. */
export class LotCalcInputs {
  direction: TradeDirection = 'LONG'
  mode: LotCalcMode = 'lots'
  entryText = ''
  stopText = ''
  lotsText = ''
  riskChoice: RiskChoice = RiskChoice.DEFAULT
  customRiskText = ''
  takeProfits: readonly TakeProfitInput[] = []

  /** Effective risk as a whole percent (e.g. 2 for 2%), or null if unset/invalid. */
  get riskWholePercent(): Decimal | null {
    return riskWholePercentOf(this.riskChoice, this.customRiskText)
  }

  get draft(): LotCalcDraft {
    return {
      isLong: this.direction === 'LONG',
      mode: this.mode,
      entryText: this.entryText,
      stopText: this.stopText,
      lotsText: this.lotsText,
      riskPreset: toDraft(this.riskChoice),
      customRiskText: this.customRiskText,
      takeProfits: TakeProfitInput.toDraft(this.takeProfits),
    }
  }

  apply(draft: LotCalcDraft): void {
    this.direction = draft.isLong ? 'LONG' : 'SHORT'
    this.mode = draft.mode
    this.entryText = draft.entryText
    this.stopText = draft.stopText
    this.lotsText = draft.lotsText
    this.riskChoice = riskFromDraft(draft.riskPreset)
    this.customRiskText = draft.customRiskText
    this.takeProfits = TakeProfitInput.fromDraft(draft.takeProfits)
  }

  /** Update the level [id], or add one when null; a level cleared of both fields is removed. */
  commitTakeProfit(id: string | null, priceText: string, lotsText: string): void {
    this.takeProfits = commitTakeProfit(this.takeProfits, id, priceText, lotsText)
  }

  removeTakeProfit(id: string): void {
    this.takeProfits = this.takeProfits.filter((it) => it.id !== id)
  }

  /** Blank every field; the mode stays, it is a choice of screen, not an input. */
  clear(): void {
    this.apply(LotCalcDraft({ mode: this.mode }))
  }

  /**
   * Solve for [next] instead, keeping the trade the user typed (product owner, 2026-11-28): the lots
   * leaving the lots mode become the typed lots (they follow from the typed stop), but the stop the stop
   * mode found fills the stop field only while it is empty. A typed stop is never replaced: the found
   * one uses the whole risk, so it would quietly move the user's stop. The risk is not carried: the risk
   * chip holds the chosen budget.
   */
  switchMode(next: LotCalcMode, current: LotCalcResult | null): void {
    if (next === this.mode) return
    if (current != null && this.mode === 'lots' && current.lots > 0) this.lotsText = String(current.lots)
    if (current != null && this.mode === 'stop' && parseDecimal(this.stopText) == null) {
      const plain = current.stop.toFixed()
      this.stopText = this.entryText.includes(',') ? plain.replace('.', ',') : plain
    }
    this.mode = next
  }

  /** [LotCalcResult.setRisk] of the risk mode's [risk] for [lots]. */
  private setRisk(
    whole: Decimal | null, risk: Decimal, deposit: Decimal, entry: Decimal, stop: Decimal, lots: number, spec: ContractSpec,
  ): LotCalcResult['setRisk'] {
    if (whole == null || whole.lte(0)) return null
    const budget = deposit.times(whole).div(HUNDRED)
    if (risk.gt(budget)) return { percent: whole, relation: 'over' }
    if (risk.eq(budget)) return null
    const sized = PositionSizing.calculate({
      deposit, riskPercent: over(whole, HUNDRED), direction: this.direction, entry, stop, spec,
      commission: CommissionModel.fromSpec(spec, ZERO),
    })
    return sized.lotsByRisk === lots ? { percent: whole, relation: 'roundedDown' } : null
  }

  /** The take-profit dialog's preview of level [id] (a new one when null) typed as [priceText] × [lotsText]. */
  takeProfitPreview(id: string | null, priceText: string, lotsText: string, depositBalance: Decimal | null | undefined, spec: ContractSpec | null | undefined): TakeProfitPreview {
    return previewTakeProfit(this.takeProfits, id, priceText, lotsText, (levels) => {
      const value = CalcOutcome.valueOf(this.outcome(depositBalance, spec, levels))
      return value && { lots: value.lots, takeProfit: value.takeProfit }
    })
  }

  /** Compute the sizing outcome from the inputs plus the typed deposit and the loaded spec ([takeProfits] in place of the typed ones). */
  outcome(
    depositBalance: Decimal | null | undefined,
    spec: ContractSpec | null | undefined,
    takeProfits: readonly TakeProfitInput[] = this.takeProfits,
  ): CalcOutcome<LotCalcResult> {
    if (spec == null) return CalcOutcome.Empty // spec still loading
    if (depositBalance == null) return CalcOutcome.Invalid('web_error_enter_deposit')
    const whole = this.riskWholePercent
    // The risk mode finds the risk: the chosen one doesn't matter there.
    if (this.mode !== 'risk' && (whole == null || whole.lte(0))) return CalcOutcome.Invalid('error_enter_risk')
    const entry = parseDecimal(this.entryText)
    if (entry == null) return CalcOutcome.Empty
    const stop = this.mode === 'stop' ? null : parseDecimal(this.stopText)
    if (this.mode !== 'stop' && stop == null) return CalcOutcome.Empty
    let lots: number | null = null
    if (this.mode !== 'lots') {
      if (this.lotsText.trim() === '') return CalcOutcome.Empty
      lots = parseLots(this.lotsText)
      if (lots == null || lots <= 0) return CalcOutcome.Invalid('web_error_enter_lots')
    }
    const commission = CommissionModel.fromSpec(spec, ZERO)
    const value = (fields: Omit<LotCalcResult, 'riskShare' | 'margin' | 'positionValue' | 'takeProfit' | 'setRisk'> & { setRisk?: LotCalcResult['setRisk'] }): CalcOutcome<LotCalcResult> => {
      const lotCount = d(fields.lots)
      return CalcOutcome.Value({
        setRisk: null,
        ...fields,
        riskShare: over(fields.lossAtStop, depositBalance),
        margin: lotCount.times(spec.initialMargin),
        // Notional: entry in points × the point's money value per lot.
        positionValue: over(lotCount.times(entry).times(spec.stepPrice), spec.minStep),
        takeProfit: takeProfitDisplay({
          inputs: takeProfits, direction: this.direction, entry, lots: fields.lots, risk: fields.lossAtStop, spec,
        }),
      })
    }
    try {
      if (this.mode === 'risk') {
        const result = InverseSizing.riskForLots({
          deposit: depositBalance, direction: this.direction, entry, stop: stop as Decimal, lots: lots as number, spec, commission,
        })
        return value({
          setRisk: this.setRisk(whole, result.totalRisk, depositBalance, entry, stop as Decimal, lots as number, spec),
          lots: lots as number,
          stop: stop as Decimal,
          adverseTicks: adverseTicks({ direction: this.direction, entry, stop: stop as Decimal, minStep: spec.minStep }),
          lossAtStop: result.totalRisk,
          limitedByMargin: false,
          exceedsMargin: result.exceedsMargin,
        })
      }
      if (this.mode === 'stop') {
        const result = InverseSizing.stopForRisk({
          deposit: depositBalance,
          riskPercent: over(whole as Decimal, HUNDRED),
          direction: this.direction,
          entry,
          lots: lots as number,
          spec,
          commission,
        })
        return value({
          lots: lots as number,
          stop: result.stop,
          adverseTicks: d(result.adverseTicks),
          lossAtStop: result.totalRisk,
          limitedByMargin: false,
          exceedsMargin: result.exceedsMargin,
        })
      }
      const result = PositionSizing.calculate({
        deposit: depositBalance,
        riskPercent: over(whole as Decimal, HUNDRED),
        direction: this.direction,
        entry,
        stop: stop as Decimal,
        spec,
        commission,
      })
      return value({
        lots: result.recommendedLots,
        stop: stop as Decimal,
        adverseTicks: adverseTicks({ direction: this.direction, entry, stop: stop as Decimal, minStep: spec.minStep }),
        lossAtStop: result.totalRisk,
        limitedByMargin: result.limitedByMargin,
        exceedsMargin: false,
      })
    } catch (e) {
      if (!(e instanceof CalculationError)) throw e
      // Only the stop mode's long stop below zero is an invalid input the user can fix.
      if (e.kind === 'invalidInput' && this.mode === 'stop') return CalcOutcome.Invalid('web_error_stop_not_positive')
      return CalcOutcome.Invalid(messageFor(e, this.direction, 'error_stop_below_entry_long', 'error_stop_above_entry_short'))
    }
  }
}

/** One existing leg in a saved averaging draft. */
export interface AveragingLegDraft {
  readonly entryText: string
  readonly lotsText: string
}

/** A snapshot of the averaging screen's input fields, persisted between visits. */
export interface AveragingCalcDraft {
  readonly isLong: boolean
  readonly legs: readonly AveragingLegDraft[]
  readonly newEntryText: string
  readonly stopText: string
  readonly riskPreset: string | null
  readonly customRiskText: string
  /** Web: the take-profit levels of the whole position. */
  readonly takeProfits: readonly TakeProfitDraft[]
}

export function AveragingCalcDraft(init: Partial<AveragingCalcDraft> = {}): AveragingCalcDraft {
  return { isLong: true, legs: [], newEntryText: '', stopText: '', riskPreset: '1', customRiskText: '', takeProfits: [], ...init }
}

/** Nothing worth restoring: no new entry, no stop, and no filled legs. */
AveragingCalcDraft.isEmpty = (draft: AveragingCalcDraft): boolean =>
  draft.newEntryText.trim() === '' &&
  draft.stopText.trim() === '' &&
  draft.legs.every((it) => it.entryText.trim() === '' && it.lotsText.trim() === '') &&
  draft.takeProfits.every(isBlankTakeProfit)

AveragingCalcDraft.encode = (draft: AveragingCalcDraft): string => JSON.stringify(draft)

AveragingCalcDraft.decode = (json: string): AveragingCalcDraft | null => {
  const raw = decodeDraftJson(json)
  if (raw == null) return null
  const legs = Array.isArray(raw.legs) ? raw.legs : []
  return {
    isLong: bool(raw.isLong, true),
    legs: legs
      .filter((it): it is Record<string, unknown> => it != null && typeof it === 'object')
      .map((it) => ({ entryText: str(it.entryText, ''), lotsText: str(it.lotsText, '') })),
    newEntryText: str(raw.newEntryText, ''),
    stopText: str(raw.stopText, ''),
    riskPreset: preset(raw.riskPreset),
    customRiskText: str(raw.customRiskText, ''),
    takeProfits: TakeProfitInput.decodeDrafts(raw.takeProfits),
  }
}

/** Display-ready result of the averaging calculation. */
export interface AveragingDisplay {
  readonly newLots: number
  readonly totalLots: number
  /** Lots per position: each existing leg, then the new leg last. */
  readonly perPositionLots: readonly number[]
  readonly averagePrice: Decimal
  /** Total money at the common stop, commission included. */
  readonly lossAtStop: Decimal
  /** Total initial margin (ГО) for all lots. */
  readonly margin: Decimal
  readonly canAdd: boolean
  readonly limitedByMargin: boolean
  /** Money the NEW leg loses at the common stop, commission included: its planned risk in the journal. */
  readonly newLegRisk: Decimal
  /** Web: the profit of the whole position (all lots, from the average price) at the take-profit levels. */
  readonly takeProfit: TakeProfitDisplay
}

/** One already-open leg: an entry price and a (whole) lot count. */
export interface AveragingLeg {
  readonly id: string
  readonly entryText: string
  readonly lotsText: string
}

/** Kotlin's `toIntOrNull` on trimmed text. */
function parseLots(text: string): number | null {
  const trimmed = text.trim()
  return /^[+-]?\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) : null
}

export const AveragingLeg = {
  make: (entryText = '', lotsText = ''): AveragingLeg => ({ id: crypto.randomUUID(), entryText, lotsText }),
  /** Filled: a valid entry price and a positive lot count. */
  isFilled: (leg: AveragingLeg): boolean => parseDecimal(leg.entryText) != null && (parseLots(leg.lotsText) ?? 0) > 0,
}

/**
 * The averaging screen's inputs and pure calculation: existing legs (entry + lots) plus a new leg
 * entry, a common stop and a per-position risk feed the `Averaging` engine. No open positions is a
 * valid state, it shows only the "+" chip.
 */
export class AveragingCalcInputs {
  direction: TradeDirection = 'LONG'
  legs: readonly AveragingLeg[] = []
  newEntryText = ''
  stopText = ''
  riskChoice: RiskChoice = RiskChoice.DEFAULT
  customRiskText = ''
  takeProfits: readonly TakeProfitInput[] = []

  get riskWholePercent(): Decimal | null {
    return riskWholePercentOf(this.riskChoice, this.customRiskText)
  }

  get draft(): AveragingCalcDraft {
    return {
      isLong: this.direction === 'LONG',
      legs: this.legs.map((it) => ({ entryText: it.entryText, lotsText: it.lotsText })),
      newEntryText: this.newEntryText,
      stopText: this.stopText,
      riskPreset: toDraft(this.riskChoice),
      customRiskText: this.customRiskText,
      takeProfits: TakeProfitInput.toDraft(this.takeProfits),
    }
  }

  apply(draft: AveragingCalcDraft): void {
    this.direction = draft.isLong ? 'LONG' : 'SHORT'
    this.legs = draft.legs
      .filter((it) => !(it.entryText.trim() === '' && it.lotsText.trim() === ''))
      .map((it) => AveragingLeg.make(it.entryText, it.lotsText))
    this.newEntryText = draft.newEntryText
    this.stopText = draft.stopText
    this.riskChoice = riskFromDraft(draft.riskPreset)
    this.customRiskText = draft.customRiskText
    this.takeProfits = TakeProfitInput.fromDraft(draft.takeProfits)
  }

  clear(): void {
    this.apply(AveragingCalcDraft())
  }

  commitTakeProfit(id: string | null, priceText: string, lotsText: string): void {
    this.takeProfits = commitTakeProfit(this.takeProfits, id, priceText, lotsText)
  }

  removeTakeProfit(id: string): void {
    this.takeProfits = this.takeProfits.filter((it) => it.id !== id)
  }

  /** Update the leg [id], or add a new one when null. Adding blank input is a no-op. */
  commitLeg(id: string | null, entryText: string, lotsText: string): void {
    const entry = entryText.trim()
    const lots = lotsText.trim()
    if (id != null) {
      this.legs = this.legs.map((it) => (it.id === id ? { ...it, entryText: entry, lotsText: lots } : it))
    } else if (entry !== '' || lots !== '') {
      this.legs = [...this.legs, AveragingLeg.make(entry, lots)]
    }
  }

  removeLeg(id: string): void {
    this.legs = this.legs.filter((it) => it.id !== id)
  }

  /** The take-profit dialog's preview: the levels close the whole position, so "all" is its total lots. */
  takeProfitPreview(id: string | null, priceText: string, lotsText: string, depositBalance: Decimal | null | undefined, spec: ContractSpec | null | undefined): TakeProfitPreview {
    return previewTakeProfit(this.takeProfits, id, priceText, lotsText, (levels) => {
      const value = CalcOutcome.valueOf(this.outcome(depositBalance, spec, levels))
      return value && { lots: value.totalLots, takeProfit: value.takeProfit }
    })
  }

  outcome(
    depositBalance: Decimal | null | undefined,
    spec: ContractSpec | null | undefined,
    takeProfits: readonly TakeProfitInput[] = this.takeProfits,
  ): CalcOutcome<AveragingDisplay> {
    if (spec == null) return CalcOutcome.Empty
    if (depositBalance == null) return CalcOutcome.Invalid('web_error_enter_deposit')
    const whole = this.riskWholePercent
    if (whole == null || whole.lte(0)) return CalcOutcome.Invalid('error_enter_risk')
    const newEntry = parseDecimal(this.newEntryText)
    if (newEntry == null) return CalcOutcome.Empty
    const stop = parseDecimal(this.stopText)
    if (stop == null) return CalcOutcome.Empty

    // Existing legs must all be fully filled before we can size the new one.
    if (!this.legs.every(AveragingLeg.isFilled)) return CalcOutcome.Empty
    const existing: ExistingPosition[] = this.legs.map((it) => ({
      entry: parseDecimal(it.entryText) as Decimal,
      lots: parseLots(it.lotsText) as number,
    }))

    try {
      const result = Averaging.calculate({
        deposit: depositBalance,
        riskPercentPerPosition: over(whole, HUNDRED),
        direction: this.direction,
        existing,
        newEntry,
        newStop: stop,
        spec,
        commission: CommissionModel.fromSpec(spec, ZERO),
      })
      return CalcOutcome.Value({
        newLots: result.newLots,
        totalLots: result.totalLots,
        perPositionLots: [...existing.map((it) => it.lots), result.newLots],
        averagePrice: result.newAveragePrice,
        lossAtStop: result.totalRiskAtStop,
        margin: d(result.totalLots).times(spec.initialMargin),
        canAdd: result.canAdd,
        limitedByMargin: result.limitedByMargin,
        newLegRisk: result.totalRiskAtStop.minus(result.existingRisk),
        takeProfit: takeProfitDisplay({
          inputs: takeProfits,
          direction: this.direction,
          entry: result.newAveragePrice,
          lots: result.totalLots,
          risk: result.totalRiskAtStop,
          spec,
        }),
      })
    } catch (e) {
      if (!(e instanceof CalculationError)) throw e
      return CalcOutcome.Invalid(
        messageFor(e, this.direction, 'error_stop_below_entry_new_long', 'error_stop_above_entry_new_short'),
      )
    }
  }
}

/** Shared by both calculators: [commitLeg]'s rules for a take-profit level. */
function commitTakeProfit(
  levels: readonly TakeProfitInput[],
  id: string | null,
  priceText: string,
  lotsText: string,
): readonly TakeProfitInput[] {
  const price = priceText.trim()
  const lots = lotsText.trim()
  if (id == null) return price === '' && lots === '' ? levels : [...levels, TakeProfitInput.make(price, lots)]
  if (price === '' && lots === '') return levels.filter((it) => it.id !== id)
  return levels.map((it) => (it.id === id ? { ...it, priceText: price, lotsText: lots } : it))
}
