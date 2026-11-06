package com.mesterra.tradersuite.features

import com.mesterra.tradersuite.core.TradeDirection
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue

class LotCalcInputsTest {
    private fun inputs(entry: String, stop: String, risk: String = "2") = LotCalcInputs().apply {
        direction = TradeDirection.LONG
        riskChoice = RiskChoice.Preset(d(risk))
        entryText = entry
        stopText = stop
    }

    @Test
    fun sizesALongTradeCappedByMargin() {
        val outcome = assertIs<CalcOutcome.Value<LotCalcResult>>(inputs("100", "90").outcome(d("100000"), spec()))
        val result = outcome.value
        assertEquals(20, result.lots) // min(risk 200, margin 20)
        assertDec("200", result.lossAtStop) // 20 lots * 10 loss/lot
        assertDec("100000", result.margin) // 20 lots * 5000 ГО
        assertDec("2000", result.positionValue) // 20 lots * entry 100 * (1/1)
        assertTrue(result.limitedByMargin)
    }

    @Test
    fun aStopOnTheWrongSideIsReported() {
        val outcome = inputs("100", "110", "1").outcome(d("100000"), spec())
        assertEquals(CalcOutcome.Invalid(R.string.error_stop_below_entry_long), outcome)
        val short = inputs("100", "90", "1").apply { direction = TradeDirection.SHORT }.outcome(d("100000"), spec())
        assertEquals(CalcOutcome.Invalid(R.string.error_stop_above_entry_short), short)
    }

    @Test
    fun noPricesYetIsEmptyWithNoError() {
        assertEquals(CalcOutcome.Empty, LotCalcInputs().outcome(d("100000"), spec()))
    }

    @Test
    fun noSpecYetIsEmptyWhileItLoads() {
        assertEquals(CalcOutcome.Empty, inputs("100", "90").outcome(d("100000"), null))
    }

    @Test
    fun aMissingDepositOrRiskAsksForIt() {
        assertEquals(CalcOutcome.Invalid(R.string.error_select_deposit), inputs("100", "90").outcome(null, spec()))
        val noRisk = inputs("100", "90").apply { riskChoice = RiskChoice.Custom }
        assertEquals(CalcOutcome.Invalid(R.string.error_enter_risk), noRisk.outcome(d("100000"), spec()))
    }

    @Test
    fun aDecimalCommaAndGroupingSpacesAreAccepted() {
        val result = assertIs<CalcOutcome.Value<LotCalcResult>>(inputs("85 000,5", "84 500,5").outcome(d("100000"), spec("X", "100"))).value
        assertEquals(4, result.lots) // 2 000 risk / 500 per lot
    }

    @Test
    fun draftRoundTripsThroughApply() {
        val model = LotCalcInputs().apply {
            direction = TradeDirection.SHORT
            entryText = "100,5"
            stopText = "98"
            riskChoice = RiskChoice.Custom
            customRiskText = "2.5"
        }
        val restored = LotCalcInputs().apply { apply(model.draft) }
        assertEquals(TradeDirection.SHORT, restored.direction)
        assertEquals("100,5", restored.entryText)
        assertEquals("98", restored.stopText)
        assertEquals(RiskChoice.Custom, restored.riskChoice)
        assertEquals("2.5", restored.customRiskText)
    }

    @Test
    fun draftSurvivesJsonIncludingAPreset() {
        val model = inputs("100", "", "3")
        val decoded = DraftJson.decodeFromString<LotCalcDraft>(DraftJson.encodeToString(model.draft))
        assertEquals(model.draft, decoded)
        assertEquals(RiskChoice.Preset(d("3")), LotCalcInputs().apply { apply(decoded) }.riskChoice)
    }

    @Test
    fun clearingResetsEveryFieldAndMarksTheDraftEmpty() {
        val model = inputs("100", "90")
        assertFalse(model.draft.isEmpty)
        model.clear()
        assertTrue(model.draft.isEmpty)
        assertEquals("", model.entryText)
        assertEquals(TradeDirection.LONG, model.direction)
        assertEquals(RiskChoice.DEFAULT, model.riskChoice)
    }
}

class AveragingCalcInputsTest {
    private fun model() = AveragingCalcInputs().apply {
        direction = TradeDirection.LONG
        riskChoice = RiskChoice.Preset(d("2"))
        commitLeg(null, "100", "3")
        newEntryText = "90"
        stopText = "80"
    }

    @Test
    fun sizesTheNewLegAndReportsPerPositionLots() {
        // budget = 100_000 * 2% * 2 legs = 4000
        // existing leg risk at stop 80: (100-80)*1*3 = 60
        // remaining = 3940; risk/new lot = (90-80)*1 = 10  => 394 by risk
        // margin: remaining margin (100_000 - 3*1000)=97_000 / 1000 = 97 => margin binds
        val display = assertIs<CalcOutcome.Value<AveragingDisplay>>(model().outcome(d("100000"), spec("X", "1000"))).value
        assertEquals(97, display.newLots)
        assertEquals(listOf(3, 97), display.perPositionLots)
        assertEquals(100, display.totalLots)
        assertTrue(display.limitedByMargin)
        assertTrue(display.canAdd)
    }

    @Test
    fun incompleteLegsKeepTheOutcomeEmpty() {
        val model = model().apply { legs = listOf(AveragingCalcInputs.Leg(entryText = "100", lotsText = "")) }
        assertEquals(CalcOutcome.Empty, model.outcome(d("100000"), spec("X", "1000")))
    }

    @Test
    fun noOpenPositionsIsAValidState() {
        val model = model().apply { legs = emptyList() }
        assertIs<CalcOutcome.Value<AveragingDisplay>>(model.outcome(d("100000"), spec("X", "1000")))
    }

    @Test
    fun aWrongSideStopIsReported() {
        val model = model().apply { stopText = "95" }
        assertEquals(CalcOutcome.Invalid(R.string.error_stop_below_entry_new_long), model.outcome(d("100000"), spec("X", "1000")))
    }

    @Test
    fun legsAreAddedEditedAndRemovedThroughThePopupRules() {
        val model = AveragingCalcInputs()
        model.commitLeg(null, "  ", "") // blank input adds nothing
        assertTrue(model.legs.isEmpty())

        model.commitLeg(null, " 100 ", "2")
        val leg = model.legs.single()
        assertEquals("100", leg.entryText)
        assertTrue(leg.isFilled)

        model.commitLeg(leg.id, "95", "")
        assertEquals("95", model.legs.single().entryText)
        assertFalse(model.legs.single().isFilled)

        model.removeLeg(leg.id)
        assertTrue(model.legs.isEmpty())
    }

    @Test
    fun draftRoundTripsLegsAndDropsBlankOnes() {
        val model = model().apply { commitLeg(null, "95", "1") }
        val restored = AveragingCalcInputs().apply {
            apply(DraftJson.decodeFromString<AveragingCalcDraft>(DraftJson.encodeToString(model.draft)))
        }
        assertEquals(listOf("100", "95"), restored.legs.map { it.entryText })
        assertEquals(listOf("3", "1"), restored.legs.map { it.lotsText })
        assertEquals("90", restored.newEntryText)
        assertEquals("80", restored.stopText)

        val blank = AveragingCalcInputs().apply { apply(AveragingCalcDraft(legs = listOf(AveragingLegDraft()))) }
        assertTrue(blank.legs.isEmpty())
    }

    @Test
    fun clearResetsToNoLegs() {
        val model = model().apply { clear() }
        assertTrue(model.legs.isEmpty())
        assertTrue(model.draft.isEmpty)
    }
}
