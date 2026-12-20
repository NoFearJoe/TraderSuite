import { type Decimal, ONE } from '../core/decimal'
import { ExchangeID } from '../exchange/ExchangeTypes'
import { TradeEntity, TradeStatus } from '../persistence/Entities'
import { formatDecimal, formatMoney, formatPrice, formatSignedMoney } from './Formatting'
import { type PlanningScope, PnLSimulation, TradeDirections, TradeFigures, TradeTotals } from './TradeJournal'

/*
 * "Prompt for AI" on the planning screen (product owner, 2026-11-22): the planned trades as a text the
 * user copies into a chatbot of their choice, asking it to analyse them. The site sends nothing
 * anywhere: the text is only shown and copied. In the UI language, from the same figures as the board.
 */

/** What the builder needs of the strings: the UI's `t` and `plural`. */
export interface PromptStrings {
  t(key: string, ...args: unknown[]): string
  plural(key: string, count: number, ...args: unknown[]): string
}

export const TradePrompt = {
  build(args: {
    strings: PromptStrings
    exchange: ExchangeID
    currency: string
    deposit: Decimal | null
    scope: PlanningScope
    /** The trades the sums count, in the board's order (`PnLSimulation.trades`). */
    trades: readonly TradeEntity[]
    /** The contract family's display name ("Доллар / рубль"). */
    familyName: (family: string) => string
  }): string {
    const { strings: { t, plural }, currency, deposit, trades } = args
    const money = (amount: Decimal) => formatMoney(amount, currency)
    const share = (amount: Decimal) =>
      deposit == null || deposit.lte(0) ? '' : ` (${t('web_planning_share_of_deposit', `${formatDecimal(amount.times(100).div(deposit).toDecimalPlaces(2))} %`)})`
    const ratio = (value: Decimal) => `1 : ${formatDecimal(value.toDecimalPlaces(2))}`
    const line = (label: string, value: string) => `   - ${label}: ${value}`

    const out: string[] = []
    out.push(t('web_ai_prompt_intro', ExchangeID.info(args.exchange).displayName), '')
    out.push(deposit == null || deposit.lte(0) ? t('web_ai_prompt_deposit_unknown') : t('web_ai_prompt_deposit', money(deposit)))
    out.push(t(args.scope === 'all' ? 'web_ai_prompt_scope_all' : 'web_ai_prompt_scope_open'))
    out.push(t('web_ai_prompt_method'), '')

    out.push(t('web_ai_prompt_trades'))
    trades.forEach((trade, index) => {
      const figures = TradeFigures.of(trade)
      const tick = trade.minStep.gt(0) ? trade.minStep : ONE
      const price = (value: Decimal) => formatPrice(value, tick)
      const direction = t(TradeDirections.of(trade) === 'LONG' ? 'trade_direction_buy' : 'trade_direction_sell')
      const status = t(TradeEntity.status(trade) === TradeStatus.OPEN ? 'web_trade_status_open' : 'web_trade_status_planned')
      out.push(`${index + 1}. ${args.familyName(trade.family)} (${trade.symbol}) · ${direction} · ${status}`)
      out.push(line(t('field_lots'), figures.lots === trade.lots ? String(trade.lots) : t('web_ai_prompt_closed_part', figures.lots, trade.lots)))
      out.push(line(t('field_entry_price'), price(trade.entryPrice)))
      out.push(line(t('field_stop_loss_price'), figures.atBreakeven
        ? t('web_ai_prompt_stop_breakeven', price(trade.entryPrice), price(trade.stopPrice))
        : price(trade.stopPrice)))
      out.push(line(t('field_risk'), money(figures.risk) + share(figures.risk)))
      out.push(line(t('field_margin_short'), money(figures.margin) + share(figures.margin)))
      if (figures.takeProfit) {
        const levels = figures.takeProfit.legs.map((it) => t('web_ai_prompt_take_profit_level', price(it.price), plural('lots_count_format', it.lots)))
        out.push(line(t('web_take_profits'), levels.join(', ')))
        out.push(line(t('web_field_profit_at_take_profits'), formatSignedMoney(figures.takeProfit.totalProfit, currency)))
        if (figures.rewardToRisk) out.push(line(t('web_field_reward_to_risk'), ratio(figures.rewardToRisk)))
      } else {
        out.push(line(t('web_take_profits'), t('web_ai_prompt_no_take_profit')))
      }
    })
    out.push('')

    const totals = TradeTotals.of(trades)
    out.push(t('web_ai_prompt_totals'))
    out.push(line(t('web_field_risk_at_stops'), money(totals.risk) + share(totals.risk)))
    out.push(line(t('field_margin_short'), money(totals.margin) + share(totals.margin)))
    if (totals.count > totals.withoutTakeProfit) {
      out.push(line(t('web_field_profit_at_take_profits'), formatSignedMoney(totals.takeProfit, currency)))
      if (totals.rewardToRisk) out.push(line(t('web_field_reward_to_risk'), ratio(totals.rewardToRisk)))
    }
    if (deposit != null && deposit.gt(0)) {
      const stopped = PnLSimulation.run(deposit, trades, new Set(trades.map((it) => it.id)))
      const won = PnLSimulation.run(deposit, trades, new Set())
      out.push(line(t('web_ai_prompt_outcomes_label'), t('web_ai_prompt_outcomes', money(stopped.end), money(won.end))))
    }
    out.push('', t('web_ai_prompt_tasks'))
    return out.join('\n')
  },
}
