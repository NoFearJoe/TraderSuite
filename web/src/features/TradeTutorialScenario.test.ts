import { TradeEntity } from '../persistence/Entities'
import { expectDec } from '../test/support'
import { LotTutorialScenario } from './LotCalcTutorialScenario'
import { PlanningBoard, PlanningScope } from './TradeJournal'
import { TradeTutorialScenario } from './TradeTutorialScenario'

describe('TradeTutorialScenario', () => {
  for (const language of ['ru', 'en']) {
    it(`${language}: the practice trades size, and the journal gets one of each status with a result`, async () => {
      const scenario = TradeTutorialScenario.forLanguage(language)
      const detail = LotTutorialScenario.detail(scenario.base)
      expect(TradeTutorialScenario.plan(scenario, detail, scenario.addEntry, scenario.addStop).lots).toBeGreaterThan(0)

      const planning = await TradeTutorialScenario.makeEnvironment(scenario, detail, false)
      const board = PlanningBoard.build({ exchange: detail.exchange, trades: await planning.trades.all(), watchlist: await planning.watchlist.all(), scope: PlanningScope.DEFAULT })
      expect(board.columns.map((it) => it.symbol)).toEqual([detail.symbol])
      expect(board.columns[0].trades).toHaveLength(1)
      expect(board.totals.rewardToRisk).not.toBeNull()
      await planning.database.delete()

      const journal = await TradeTutorialScenario.makeEnvironment(scenario, detail, true)
      const trades = await journal.trades.all()
      expect(trades.map(TradeEntity.status).sort()).toEqual(['closed', 'open', 'planned'])
      const closed = trades.find((it) => it.statusRaw === 'closed')!
      expectDec(closed.exitPrice!, scenario.openEntry)
      expect(closed.profit!.gt(0)).toBe(true)
      await journal.database.delete()
    })
  }
})
