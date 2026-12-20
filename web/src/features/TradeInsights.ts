import type { Temporal } from 'temporal-polyfill'
import type { TradeDirection } from '../core/TradeDirection'
import { type Decimal, ZERO, d, over } from '../core/decimal'
import { ExchangeID } from '../exchange/ExchangeTypes'
import type { TradeEntity } from '../persistence/Entities'
import { ExpirationPolicy } from './Expiration'
import { parseDecimal } from './Formatting'
import { type PlanningBoard, type PlanningScope, PnLSimulation, TradeDirections, TradeFigures } from './TradeJournal'

/*
 * The planning screen's insights (product owner, 2026-11-22): what is worth a second look in the trades
 * the sums count. Plain rules over the trades' own figures and the typed deposit; no network, no AI.
 * Each insight names the trades it is about, so the screen can say which ones. Thresholds are the
 * usual risk-management rules of thumb, kept here in one place.
 */

/**
 * Contracts whose prices tend to move together, so the same direction on several of them is one bet:
 * the stops are likely to be hit at once. Coarse on purpose.
 */
export type AssetGroup =
  | 'rubFx' | 'usdFx' | 'preciousMetals' | 'baseMetals' | 'oil' | 'gas'
  | 'ruEquity' | 'usEquity' | 'euEquity' | 'usRates' | 'deRates' | 'crypto' | 'grains'

const GROUPS = new Map<string, AssetGroup>()
const group = (asset: AssetGroup, codes: string[]) => codes.forEach((it) => GROUPS.set(it, asset))
// The ruble against other currencies (MOEX): a long on any of them bets on a weaker ruble.
group('rubFx', ['SI', 'EU', 'CNY', 'CR', 'JP', 'USDRUBF', 'EURRUBF', 'CNYRUBF', 'USD', 'USDRUB', 'EURRUB', 'CNYRUB'])
// Other currencies against the US dollar.
group('usdFx', ['6E', '6B', '6J', 'ED', 'GBPU'])
group('preciousMetals', ['GC', 'GOLD', 'GLDRUBF', 'GL', 'SILV', 'SV', 'PLT', 'PL', 'PLD', 'PA'])
group('baseMetals', ['HG', 'CU', 'FEF'])
group('oil', ['BR', 'CL', 'BRM'])
group('gas', ['NG'])
group('ruEquity', [
  'RTS', 'RTSM', 'RI', 'MIX', 'MXI', 'MX', 'IMOEXF', 'SBRF', 'SBPR', 'GAZR', 'LKOH', 'ROSN', 'VTBR', 'GMKN', 'MGNT', 'MTSI',
  'AFLT', 'YNDX', 'YDEX', 'TATN', 'NLMK', 'SNGR', 'SNGP', 'ALRS', 'CHMF', 'MOEX', 'PLZL', 'NOTK', 'RUAL', 'MAGN', 'IRAO',
  'HYDR', 'FEES', 'TRNF', 'POLY', 'OZON', 'VKCO', 'PIKK', 'SMLT', 'AFKS', 'PHOR', 'SPBE', 'T',
])
group('usEquity', ['ES', 'MES', 'NQ', 'MNQ', 'RTY', 'YM'])
group('euEquity', ['FESX', 'FDAX', 'FDXS'])
group('usRates', ['ZB', 'ZN'])
group('deRates', ['FGBL', 'FGBM', 'FGBS'])
group('crypto', ['BTC', 'MBT', 'ETH', 'MET'])
group('grains', ['ZW', 'ZC', 'W'])

export const AssetGroups = {
  /** The group of a contract family on an exchange; null when it moves on its own or is unknown. */
  of(exchangeIDRaw: string, family: string): AssetGroup | null {
    const code = family.toUpperCase()
    // "SI" is USD/RUB on MOEX but silver on CME.
    if (code === 'SI' && exchangeIDRaw !== 'moex') return 'preciousMetals'
    return GROUPS.get(code) ?? null
  },
}

export type InsightSeverity = 'critical' | 'warning' | 'info'

export type Insight =
  /** Every stop hit at once takes [share] % of the deposit. */
  | { readonly kind: 'totalRisk'; readonly severity: InsightSeverity; readonly risk: Decimal; readonly share: Decimal }
  /** The margin (ГО) of the trades takes [share] % of the deposit. */
  | { readonly kind: 'margin'; readonly severity: InsightSeverity; readonly share: Decimal }
  /** One trade risks more than [InsightThresholds.tradeRisk] % of the deposit. */
  | { readonly kind: 'tradeRisk'; readonly severity: InsightSeverity; readonly trade: TradeEntity; readonly share: Decimal }
  /** A trade risks [times] the typical (median) risk of the others. */
  | { readonly kind: 'riskOutlier'; readonly severity: InsightSeverity; readonly trade: TradeEntity; readonly times: Decimal; readonly typical: Decimal }
  /** A trade's take-profits make less than its stop loses. */
  | { readonly kind: 'lowRewardToRisk'; readonly severity: InsightSeverity; readonly trade: TradeEntity; readonly ratio: Decimal }
  /** Trades without take-profits: their profit and reward/risk are unknown. */
  | { readonly kind: 'noTakeProfit'; readonly severity: InsightSeverity; readonly trades: readonly TradeEntity[] }
  /** Several trades on contracts that move together, the same way: [share] % of the risk is one bet. */
  | {
    readonly kind: 'concentration'
    readonly severity: InsightSeverity
    readonly group: AssetGroup
    readonly direction: TradeDirection
    readonly trades: readonly TradeEntity[]
    readonly share: Decimal
  }
  /** Opposite directions on contracts that move together: they partly cancel out. */
  | { readonly kind: 'offsetting'; readonly severity: InsightSeverity; readonly group: AssetGroup; readonly trades: readonly TradeEntity[] }
  /** A contract with counted trades expires soon ([daysLeft]) or has expired (null). */
  | { readonly kind: 'expiring'; readonly severity: InsightSeverity; readonly symbol: string; readonly daysLeft: number | null; readonly trades: readonly TradeEntity[] }

const RANK: Record<InsightSeverity, number> = { critical: 0, warning: 1, info: 2 }

const percentOf = (amount: Decimal, deposit: Decimal) => over(amount.times(100), deposit)

function median(values: readonly Decimal[]): Decimal {
  const sorted = [...values].sort((a, b) => a.comparedTo(b))
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle] : over(sorted[middle - 1].plus(sorted[middle]), d(2))
}

/**
 * The limits the insights fire at (product owner, 2026-11-22: the user may change them on the
 * planning screen; kept in the preferences). Shares are percent; the defaults are the usual risk-
 * management rules of thumb.
 */
export interface InsightThresholds {
  /** One trade's risk above this share of the deposit (the classic 2 % rule). */
  readonly tradeRisk: Decimal
  /** Every stop at once: a warning above this share of the deposit, critical above [totalRiskCritical]. */
  readonly totalRiskWarning: Decimal
  readonly totalRiskCritical: Decimal
  /** Margin (ГО): a warning above this share of the deposit, critical above [marginCritical]. */
  readonly marginWarning: Decimal
  readonly marginCritical: Decimal
  /** A trade's risk this many times the median of the others' is out of line. */
  readonly outlierTimes: Decimal
  /** Reward/risk under 1 : this is too low. */
  readonly lowRewardToRisk: Decimal
  /** Same-direction trades on one group: a warning from this share of the total risk (info below). */
  readonly concentrationShare: Decimal
  /** A contract this many days or fewer from expiration is expiring soon. */
  readonly expiringDays: number
}

export type InsightThresholdKey = keyof InsightThresholds

/** Why a threshold can't be used: not a positive number, or a critical level not above its warning. */
export type InsightThresholdProblem = { readonly kind: 'invalid' } | { readonly kind: 'notAbove'; readonly other: InsightThresholdKey }

export const InsightThresholds = {
  DEFAULTS: {
    tradeRisk: d(2),
    totalRiskWarning: d(6),
    totalRiskCritical: d(10),
    marginWarning: d(50),
    marginCritical: d(80),
    outlierTimes: d(2),
    lowRewardToRisk: d(1),
    concentrationShare: d(50),
    expiringDays: 5,
  } as InsightThresholds,

  keys: [
    'tradeRisk', 'totalRiskWarning', 'totalRiskCritical', 'marginWarning', 'marginCritical',
    'outlierTimes', 'lowRewardToRisk', 'concentrationShare', 'expiringDays',
  ] as const satisfies readonly InsightThresholdKey[],

  /** The stored text: only the values that differ from the defaults; null when none do. */
  encode(value: InsightThresholds): string | null {
    const changed: Record<string, string> = {}
    for (const key of InsightThresholds.keys) {
      const raw = value[key]
      if (!d(raw).eq(d(InsightThresholds.DEFAULTS[key]))) changed[key] = d(raw).toString()
    }
    return Object.keys(changed).length === 0 ? null : JSON.stringify(changed)
  },

  /** Back from [encode]; anything missing or unreadable is the default. */
  decode(raw: string | null): InsightThresholds {
    if (!raw) return InsightThresholds.DEFAULTS
    let stored: Record<string, unknown>
    try {
      stored = JSON.parse(raw) as Record<string, unknown>
    } catch {
      return InsightThresholds.DEFAULTS
    }
    const texts: Partial<Record<InsightThresholdKey, string>> = {}
    for (const key of InsightThresholds.keys) if (typeof stored[key] === 'string') texts[key] = stored[key] as string
    const parsed = InsightThresholds.parse(texts)
    return parsed.kind === 'value' ? parsed.value : InsightThresholds.DEFAULTS
  },

  /**
   * Typed texts to thresholds: blank or missing is the default. Every value must be a positive number
   * (whole days for [expiringDays], a ratio of at least 1 for [outlierTimes]); a critical level must be
   * above its warning.
   */
  parse(texts: Partial<Record<InsightThresholdKey, string>>):
    | { kind: 'value'; value: InsightThresholds }
    | { kind: 'invalid'; problems: Partial<Record<InsightThresholdKey, InsightThresholdProblem>> } {
    const problems: Partial<Record<InsightThresholdKey, InsightThresholdProblem>> = {}
    const read = (key: InsightThresholdKey): Decimal => {
      const text = texts[key]?.trim() ?? ''
      if (text === '') return d(InsightThresholds.DEFAULTS[key])
      const value = parseDecimal(text)
      const valid = value != null && value.gt(0) &&
        (key !== 'expiringDays' || value.isInteger()) && (key !== 'outlierTimes' || value.gt(1))
      if (!valid) {
        problems[key] = { kind: 'invalid' }
        return d(InsightThresholds.DEFAULTS[key])
      }
      return value
    }
    const value: InsightThresholds = {
      tradeRisk: read('tradeRisk'),
      totalRiskWarning: read('totalRiskWarning'),
      totalRiskCritical: read('totalRiskCritical'),
      marginWarning: read('marginWarning'),
      marginCritical: read('marginCritical'),
      outlierTimes: read('outlierTimes'),
      lowRewardToRisk: read('lowRewardToRisk'),
      concentrationShare: read('concentrationShare'),
      expiringDays: read('expiringDays').toNumber(),
    }
    if (!problems.totalRiskCritical && !problems.totalRiskWarning && value.totalRiskCritical.lte(value.totalRiskWarning)) {
      problems.totalRiskCritical = { kind: 'notAbove', other: 'totalRiskWarning' }
    }
    if (!problems.marginCritical && !problems.marginWarning && value.marginCritical.lte(value.marginWarning)) {
      problems.marginCritical = { kind: 'notAbove', other: 'marginWarning' }
    }
    return Object.keys(problems).length === 0 ? { kind: 'value', value } : { kind: 'invalid', problems }
  },
}

export const TradeInsights = {
  /**
   * The insights on the trades the board's sums count under [scope], most severe first. Deposit-based
   * ones need a deposit; [now] dates the expirations.
   */
  of(args: {
    exchange: ExchangeID
    board: PlanningBoard
    scope: PlanningScope
    deposit: Decimal | null
    now: Temporal.Instant
    thresholds?: InsightThresholds
  }): Insight[] {
    const { board, deposit } = args
    const limits = args.thresholds ?? InsightThresholds.DEFAULTS
    const trades = PnLSimulation.trades(board, args.scope)
    if (trades.length === 0) return []
    const figures = new Map(trades.map((it) => [it.id, TradeFigures.of(it)]))
    const risk = (trade: TradeEntity) => figures.get(trade.id)!.risk
    const totalRisk = trades.reduce((sum, it) => sum.plus(risk(it)), ZERO)
    const insights: Insight[] = []
    const hasDeposit = deposit != null && deposit.gt(0)

    if (hasDeposit) {
      const share = percentOf(totalRisk, deposit)
      if (share.gt(limits.totalRiskWarning)) {
        insights.push({ kind: 'totalRisk', severity: share.gt(limits.totalRiskCritical) ? 'critical' : 'warning', risk: totalRisk, share })
      }
      const margin = trades.reduce((sum, it) => sum.plus(figures.get(it.id)!.margin), ZERO)
      const marginShare = percentOf(margin, deposit)
      if (marginShare.gt(limits.marginWarning)) {
        insights.push({ kind: 'margin', severity: marginShare.gt(limits.marginCritical) ? 'critical' : 'warning', share: marginShare })
      }
      for (const trade of trades) {
        const tradeShare = percentOf(risk(trade), deposit)
        if (tradeShare.gt(limits.tradeRisk)) insights.push({ kind: 'tradeRisk', severity: 'warning', trade, share: tradeShare })
      }
    }

    // Out of line with the others: against the median, so one big trade doesn't hide another. A trade
    // with its stop at breakeven risks next to nothing: it is neither measured nor a measure.
    const atRisk = trades.filter((it) => !figures.get(it.id)!.atBreakeven)
    if (atRisk.length >= 2) {
      for (const trade of atRisk) {
        const others = atRisk.filter((it) => it.id !== trade.id).map(risk).filter((it) => it.gt(0))
        if (others.length === 0) continue
        const typical = median(others)
        const times = over(risk(trade), typical)
        if (times.gte(limits.outlierTimes)) insights.push({ kind: 'riskOutlier', severity: 'warning', trade, times, typical })
      }
    }

    for (const trade of trades) {
      const ratio = figures.get(trade.id)!.rewardToRisk
      if (ratio != null && ratio.lt(limits.lowRewardToRisk)) insights.push({ kind: 'lowRewardToRisk', severity: 'warning', trade, ratio })
    }

    const byGroup = new Map<AssetGroup, TradeEntity[]>()
    for (const trade of trades) {
      const asset = AssetGroups.of(trade.exchangeIDRaw, trade.family)
      if (asset) byGroup.set(asset, [...(byGroup.get(asset) ?? []), trade])
    }
    for (const [asset, members] of byGroup) {
      // Different contracts only: several trades on one contract are averaging, not a correlated bet.
      if (new Set(members.map((it) => it.symbol)).size < 2) continue
      const directions: TradeDirection[] = ['LONG', 'SHORT']
      for (const direction of directions) {
        const same = members.filter((it) => TradeDirections.of(it) === direction)
        if (same.length < 2 || new Set(same.map((it) => it.symbol)).size < 2 || totalRisk.lte(0)) continue
        // Always worth knowing; a warning once it is most of the risk.
        const share = percentOf(same.reduce((sum, it) => sum.plus(risk(it)), ZERO), totalRisk)
        const severity = share.gte(limits.concentrationShare) ? 'warning' : 'info'
        insights.push({ kind: 'concentration', severity, group: asset, direction, trades: same, share })
      }
      const longs = members.filter((it) => TradeDirections.of(it) === 'LONG')
      const shorts = members.filter((it) => TradeDirections.of(it) === 'SHORT')
      if (longs.length > 0 && shorts.length > 0) insights.push({ kind: 'offsetting', severity: 'info', group: asset, trades: members })
    }

    const zone = ExchangeID.info(args.exchange).zone
    for (const column of board.columns) {
      const counted = column.trades.filter((it) => figures.has(it.id))
      if (counted.length === 0) continue
      const status = ExpirationPolicy.status(column.expiration, args.now, limits.expiringDays, zone)
      if (status.kind === 'expired') insights.push({ kind: 'expiring', severity: 'critical', symbol: column.symbol, daysLeft: null, trades: counted })
      if (status.kind === 'expiringSoon') {
        insights.push({ kind: 'expiring', severity: 'warning', symbol: column.symbol, daysLeft: status.daysLeft, trades: counted })
      }
    }

    const without = trades.filter((it) => figures.get(it.id)!.takeProfit == null)
    if (without.length > 0) insights.push({ kind: 'noTakeProfit', severity: 'info', trades: without })

    return insights
      .map((it, index) => ({ it, index }))
      .sort((a, b) => RANK[a.it.severity] - RANK[b.it.severity] || a.index - b.index)
      .map(({ it }) => it)
  },
}

/** The insights about one trade alone. */
export type TradeInsight = Extract<Insight, { kind: 'tradeRisk' | 'riskOutlier' | 'lowRewardToRisk' }> | {
  readonly kind: 'noTakeProfit'
  readonly severity: InsightSeverity
  readonly trade: TradeEntity
}

/** What the panel lists: a trade with everything about it, or an insight about the plan as a whole. */
export type InsightEntry =
  | { readonly kind: 'trade'; readonly severity: InsightSeverity; readonly trade: TradeEntity; readonly insights: readonly TradeInsight[] }
  | { readonly kind: 'general'; readonly severity: InsightSeverity; readonly insight: Insight }

export const InsightEntries = {
  /**
   * The insights grouped by trade (product owner, 2026-11-22): one entry per trade with all its
   * findings, at its most severe one's level. A missing take-profit joins the trade's entry when the
   * trade has other findings; the trades with nothing else stay together in one general entry. Most
   * severe first, then in the insights' order.
   */
  of(insights: readonly Insight[]): InsightEntry[] {
    const byTrade = new Map<string, { trade: TradeEntity; insights: TradeInsight[]; first: number }>()
    const general: { insight: Insight; first: number }[] = []
    insights.forEach((insight, index) => {
      if (insight.kind === 'tradeRisk' || insight.kind === 'riskOutlier' || insight.kind === 'lowRewardToRisk') {
        const entry = byTrade.get(insight.trade.id) ?? { trade: insight.trade, insights: [], first: index }
        entry.insights.push(insight)
        byTrade.set(insight.trade.id, entry)
      }
    })
    insights.forEach((insight, index) => {
      if (insight.kind !== 'noTakeProfit') {
        if (!(insight.kind === 'tradeRisk' || insight.kind === 'riskOutlier' || insight.kind === 'lowRewardToRisk')) general.push({ insight, first: index })
        return
      }
      const rest: TradeEntity[] = []
      for (const trade of insight.trades) {
        const entry = byTrade.get(trade.id)
        if (entry) entry.insights.push({ kind: 'noTakeProfit', severity: insight.severity, trade })
        else rest.push(trade)
      }
      if (rest.length > 0) general.push({ insight: { ...insight, trades: rest }, first: index })
    })
    const worst = (list: readonly { severity: InsightSeverity }[]) =>
      list.reduce<InsightSeverity>((max, it) => (RANK[it.severity] < RANK[max] ? it.severity : max), 'info')
    const entries: { entry: InsightEntry; first: number }[] = [
      ...[...byTrade.values()].map((it) => ({
        entry: { kind: 'trade' as const, severity: worst(it.insights), trade: it.trade, insights: it.insights },
        first: it.first,
      })),
      ...general.map((it) => ({ entry: { kind: 'general' as const, severity: it.insight.severity, insight: it.insight }, first: it.first })),
    ]
    return entries
      .sort((a, b) => RANK[a.entry.severity] - RANK[b.entry.severity] || a.first - b.first)
      .map((it) => it.entry)
  },
}
