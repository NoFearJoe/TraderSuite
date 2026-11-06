package com.mesterra.tradersuite.features

import androidx.annotation.StringRes
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.mesterra.tradersuite.core.Averaging
import com.mesterra.tradersuite.core.CalculationError
import com.mesterra.tradersuite.core.CommissionModel
import com.mesterra.tradersuite.core.ContractSpec
import com.mesterra.tradersuite.core.ExistingPosition
import com.mesterra.tradersuite.core.PositionSizing
import com.mesterra.tradersuite.core.TradeDirection
import com.mesterra.tradersuite.core.over
import com.mesterra.tradersuite.core.toDecimal
import java.math.BigDecimal
import java.util.UUID
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

private val HUNDRED = BigDecimal(100)

/** The risk-per-trade choice: a standard preset (whole percent) or a custom value. */
sealed interface RiskChoice {
    data class Preset(val percent: BigDecimal) : RiskChoice
    data object Custom : RiskChoice

    companion object {
        /** Standard risk presets, in whole percent. */
        val PRESETS: List<BigDecimal> = listOf(1, 2, 3, 5).map { BigDecimal(it) }
        val DEFAULT: RiskChoice = Preset(BigDecimal.ONE)
    }
}

/** Which calculator a saved draft belongs to; the persisted `CalcDraftEntity.kindRaw`. */
enum class CalcKind(val rawValue: String) { LOT("lot"), AVERAGING("averaging"), OPTION("option") }

internal val DraftJson = Json { ignoreUnknownKeys = true }

internal fun RiskChoice.toDraft(): String? = (this as? RiskChoice.Preset)?.percent?.toPlainString()

internal fun riskFromDraft(preset: String?): RiskChoice =
    preset?.toBigDecimalOrNull()?.let { RiskChoice.Preset(it) } ?: RiskChoice.Custom

/** A snapshot of the lot-sizing screen's input fields, persisted between visits. */
@Serializable
data class LotCalcDraft(
    val isLong: Boolean = true,
    val entryText: String = "",
    val stopText: String = "",
    /** The preset's whole percent; null for a custom risk. */
    val riskPreset: String? = "1",
    val customRiskText: String = "",
) {
    /** Nothing worth restoring: the price fields are blank. */
    val isEmpty: Boolean get() = entryText.isBlank() && stopText.isBlank()
}

/** Display-ready result of the lot-sizing calculation. */
data class LotCalcResult(
    val lots: Int,
    /** Money lost at the stop for [lots], commission included. */
    val lossAtStop: BigDecimal,
    /** Total initial margin (ГО) for [lots]. */
    val margin: BigDecimal,
    /** Position notional for [lots]: entry price converted to money. */
    val positionValue: BigDecimal,
    val limitedByMargin: Boolean,
)

/** The outcome of a calculation over the current inputs. */
sealed interface CalcOutcome<out T> {
    /** Not enough input yet. */
    data object Empty : CalcOutcome<Nothing>

    /** A message to show. */
    data class Invalid(@param:StringRes val message: Int) : CalcOutcome<Nothing>
    data class Value<T>(val value: T) : CalcOutcome<T>
}

/** The lot-sizing screen's inputs and pure calculation. The screen's state lives in snapshot state. */
class LotCalcInputs {
    var direction by mutableStateOf(TradeDirection.LONG)
    var entryText by mutableStateOf("")
    var stopText by mutableStateOf("")
    var riskChoice by mutableStateOf(RiskChoice.DEFAULT)
    var customRiskText by mutableStateOf("")

    /** Effective risk as a whole percent (e.g. 2 for 2%), or null if unset/invalid. */
    val riskWholePercent: BigDecimal?
        get() = when (val choice = riskChoice) {
            is RiskChoice.Preset -> choice.percent
            RiskChoice.Custom -> parseDecimal(customRiskText)
        }

    val draft: LotCalcDraft
        get() = LotCalcDraft(direction == TradeDirection.LONG, entryText, stopText, riskChoice.toDraft(), customRiskText)

    fun apply(draft: LotCalcDraft) {
        direction = if (draft.isLong) TradeDirection.LONG else TradeDirection.SHORT
        entryText = draft.entryText
        stopText = draft.stopText
        riskChoice = riskFromDraft(draft.riskPreset)
        customRiskText = draft.customRiskText
    }

    fun clear() = apply(LotCalcDraft())

    /** Compute the sizing outcome from the inputs plus the selected deposit and the loaded spec. */
    fun outcome(depositBalance: BigDecimal?, spec: ContractSpec?): CalcOutcome<LotCalcResult> {
        if (spec == null) return CalcOutcome.Empty // spec still loading
        if (depositBalance == null) return CalcOutcome.Invalid(R.string.error_select_deposit)
        val whole = riskWholePercent?.takeIf { it.signum() > 0 }
            ?: return CalcOutcome.Invalid(R.string.error_enter_risk)
        val entry = parseDecimal(entryText) ?: return CalcOutcome.Empty
        val stop = parseDecimal(stopText) ?: return CalcOutcome.Empty
        return try {
            val result = PositionSizing.calculate(
                deposit = depositBalance,
                riskPercent = whole over HUNDRED,
                direction = direction,
                entry = entry,
                stop = stop,
                spec = spec,
                commission = CommissionModel(spec, BigDecimal.ZERO),
            )
            val lots = result.recommendedLots.toDecimal()
            CalcOutcome.Value(
                LotCalcResult(
                    lots = result.recommendedLots,
                    lossAtStop = result.totalRisk,
                    margin = lots * spec.initialMargin,
                    // Notional: entry in points × the point's money value per lot.
                    positionValue = (lots * entry * spec.stepPrice) over spec.minStep,
                    limitedByMargin = result.limitedByMargin,
                ),
            )
        } catch (e: CalculationError) {
            CalcOutcome.Invalid(
                messageFor(e, direction, R.string.error_stop_below_entry_long, R.string.error_stop_above_entry_short),
            )
        }
    }
}

@StringRes
private fun messageFor(e: CalculationError, direction: TradeDirection, @StringRes long: Int, @StringRes short: Int): Int =
    when (e) {
        is CalculationError.StopOnWrongSide -> if (direction == TradeDirection.LONG) long else short
        is CalculationError.NonPositiveDeposit -> R.string.error_deposit_balance_positive
        is CalculationError.InvalidSpec -> R.string.error_invalid_contract_params
        else -> R.string.error_calculation_failed
    }

/** One existing leg in a saved averaging draft. */
@Serializable
data class AveragingLegDraft(val entryText: String = "", val lotsText: String = "")

/** A snapshot of the averaging screen's input fields, persisted between visits. */
@Serializable
data class AveragingCalcDraft(
    val isLong: Boolean = true,
    val legs: List<AveragingLegDraft> = emptyList(),
    val newEntryText: String = "",
    val stopText: String = "",
    val riskPreset: String? = "1",
    val customRiskText: String = "",
) {
    /** Nothing worth restoring: no new entry, no stop, and no filled legs. */
    val isEmpty: Boolean
        get() = newEntryText.isBlank() && stopText.isBlank() && legs.all { it.entryText.isBlank() && it.lotsText.isBlank() }
}

/** Display-ready result of the averaging calculation. */
data class AveragingDisplay(
    val newLots: Int,
    val totalLots: Int,
    /** Lots per position: each existing leg, then the new leg last. */
    val perPositionLots: List<Int>,
    val averagePrice: BigDecimal,
    /** Total money at the common stop, commission included. */
    val lossAtStop: BigDecimal,
    /** Total initial margin (ГО) for all lots. */
    val margin: BigDecimal,
    val canAdd: Boolean,
    val limitedByMargin: Boolean,
)

/**
 * The averaging screen's inputs and pure calculation: existing legs (entry + lots) plus a new leg
 * entry, a common stop and a per-position risk feed the `Averaging` engine. No open positions is a
 * valid state, it shows only the "+" chip.
 */
class AveragingCalcInputs {
    /** One already-open leg: an entry price and a (whole) lot count. */
    data class Leg(val id: UUID = UUID.randomUUID(), val entryText: String = "", val lotsText: String = "") {
        /** Filled: a valid entry price and a positive lot count. */
        val isFilled: Boolean
            get() = parseDecimal(entryText) != null && (lotsText.trim().toIntOrNull() ?: 0) > 0
    }

    var direction by mutableStateOf(TradeDirection.LONG)
    var legs by mutableStateOf(emptyList<Leg>())
    var newEntryText by mutableStateOf("")
    var stopText by mutableStateOf("")
    var riskChoice by mutableStateOf(RiskChoice.DEFAULT)
    var customRiskText by mutableStateOf("")

    val riskWholePercent: BigDecimal?
        get() = when (val choice = riskChoice) {
            is RiskChoice.Preset -> choice.percent
            RiskChoice.Custom -> parseDecimal(customRiskText)
        }

    val draft: AveragingCalcDraft
        get() = AveragingCalcDraft(
            isLong = direction == TradeDirection.LONG,
            legs = legs.map { AveragingLegDraft(it.entryText, it.lotsText) },
            newEntryText = newEntryText,
            stopText = stopText,
            riskPreset = riskChoice.toDraft(),
            customRiskText = customRiskText,
        )

    fun apply(draft: AveragingCalcDraft) {
        direction = if (draft.isLong) TradeDirection.LONG else TradeDirection.SHORT
        legs = draft.legs
            .filterNot { it.entryText.isBlank() && it.lotsText.isBlank() }
            .map { Leg(entryText = it.entryText, lotsText = it.lotsText) }
        newEntryText = draft.newEntryText
        stopText = draft.stopText
        riskChoice = riskFromDraft(draft.riskPreset)
        customRiskText = draft.customRiskText
    }

    fun clear() = apply(AveragingCalcDraft())

    /** Update the leg [id], or add a new one when null. Adding blank input is a no-op. */
    fun commitLeg(id: UUID?, entryText: String, lotsText: String) {
        val entry = entryText.trim()
        val lots = lotsText.trim()
        legs = when {
            id != null -> legs.map { if (it.id == id) it.copy(entryText = entry, lotsText = lots) else it }
            entry.isEmpty() && lots.isEmpty() -> legs
            else -> legs + Leg(entryText = entry, lotsText = lots)
        }
    }

    fun removeLeg(id: UUID) {
        legs = legs.filterNot { it.id == id }
    }

    fun outcome(depositBalance: BigDecimal?, spec: ContractSpec?): CalcOutcome<AveragingDisplay> {
        if (spec == null) return CalcOutcome.Empty
        if (depositBalance == null) return CalcOutcome.Invalid(R.string.error_select_deposit)
        val whole = riskWholePercent?.takeIf { it.signum() > 0 }
            ?: return CalcOutcome.Invalid(R.string.error_enter_risk)
        val newEntry = parseDecimal(newEntryText) ?: return CalcOutcome.Empty
        val stop = parseDecimal(stopText) ?: return CalcOutcome.Empty

        // Existing legs must all be fully filled before we can size the new one.
        if (!legs.all { it.isFilled }) return CalcOutcome.Empty
        val existing = legs.map { ExistingPosition(parseDecimal(it.entryText)!!, it.lotsText.trim().toInt()) }

        return try {
            val result = Averaging.calculate(
                deposit = depositBalance,
                riskPercentPerPosition = whole over HUNDRED,
                direction = direction,
                existing = existing,
                newEntry = newEntry,
                newStop = stop,
                spec = spec,
                commission = CommissionModel(spec, BigDecimal.ZERO),
            )
            CalcOutcome.Value(
                AveragingDisplay(
                    newLots = result.newLots,
                    totalLots = result.totalLots,
                    perPositionLots = existing.map { it.lots } + result.newLots,
                    averagePrice = result.newAveragePrice,
                    lossAtStop = result.totalRiskAtStop,
                    margin = result.totalLots.toDecimal() * spec.initialMargin,
                    canAdd = result.canAdd,
                    limitedByMargin = result.limitedByMargin,
                ),
            )
        } catch (e: CalculationError) {
            CalcOutcome.Invalid(
                messageFor(e, direction, R.string.error_stop_below_entry_new_long, R.string.error_stop_above_entry_new_short),
            )
        }
    }
}
