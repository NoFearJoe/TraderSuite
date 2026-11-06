package com.mesterra.tradersuite.core

import java.math.BigDecimal

/** One already-open leg of the position being averaged. */
data class ExistingPosition(val entry: BigDecimal, val lots: Int)

data class AveragingResult(
    /** Lots to add now (0 if the budget is already exhausted). */
    val newLots: Int,
    /** Total lots after adding. */
    val totalLots: Int,
    /** New volume-weighted average entry price. */
    val newAveragePrice: BigDecimal,
    /** Price at which the combined position breaks even (covers all commissions). */
    val breakeven: BigDecimal,
    /** Risk budget = deposit * riskPercentPerPosition * (legs incl. the new one). */
    val riskBudget: BigDecimal,
    /** Net risk of the existing legs at the common stop (profitable legs offset). */
    val existingRisk: BigDecimal,
    /** Total money at risk at the common stop after adding [newLots]. */
    val totalRiskAtStop: BigDecimal,
    /** True when margin — not risk — is the binding constraint on [newLots]. */
    val limitedByMargin: Boolean,
    /** False when existing legs already exceed the budget (newLots == 0). */
    val canAdd: Boolean,
)

object Averaging {

    /**
     * Lots to add when averaging, such that the total loss at a single common stop (applied to
     * all legs, including the new one) does not exceed
     * `deposit * riskPercentPerPosition * numberOfPositions`.
     *
     * ASSUMPTION: `numberOfPositions` counts ALL legs including the new one (existing.size + 1).
     * Unconfirmed with the product owner — flag before changing it.
     */
    fun calculate(
        deposit: BigDecimal,
        riskPercentPerPosition: BigDecimal,
        direction: TradeDirection,
        existing: List<ExistingPosition>,
        newEntry: BigDecimal,
        newStop: BigDecimal,
        spec: ContractSpec,
        commission: CommissionModel,
    ): AveragingResult {
        if (deposit <= BigDecimal.ZERO) throw CalculationError.NonPositiveDeposit()
        if (spec.minStep <= BigDecimal.ZERO || spec.stepPrice <= BigDecimal.ZERO ||
            spec.initialMargin <= BigDecimal.ZERO
        ) {
            throw CalculationError.InvalidSpec("minStep, stepPrice and initialMargin must be > 0")
        }

        // The new leg must carry real risk: stop on its loss side.
        val newAdverse = direction.adverseTicks(newEntry, newStop, spec.minStep)
        if (newAdverse <= BigDecimal.ZERO) throw CalculationError.StopOnWrongSide()

        val rt = commission.roundTripPerLot

        val positionCount = existing.size + 1
        val riskBudget = deposit * riskPercentPerPosition * positionCount.toDecimal()

        // Aggregate existing legs at the common stop.
        var existingRisk = BigDecimal.ZERO // net (profitable legs offset)
        var existingMarginUsed = BigDecimal.ZERO
        var weightedEntry = BigDecimal.ZERO
        var existingLots = 0
        for (leg in existing) {
            val lots = leg.lots.toDecimal()
            val adverse = direction.adverseTicks(leg.entry, newStop, spec.minStep)
            existingRisk += adverse * spec.stepPrice * lots + rt * lots
            existingMarginUsed += spec.initialMargin * lots
            weightedEntry += leg.entry * lots
            existingLots += leg.lots
        }

        val remaining = riskBudget - existingRisk
        val riskPerNewLot = newAdverse * spec.stepPrice + rt

        // Budget already blown by existing legs — cannot add.
        if (remaining <= BigDecimal.ZERO) {
            val average = if (existingLots > 0) weightedEntry over existingLots.toDecimal() else newEntry
            return AveragingResult(
                newLots = 0,
                totalLots = existingLots,
                newAveragePrice = average,
                breakeven = breakeven(direction, average, rt, spec),
                riskBudget = riskBudget,
                existingRisk = existingRisk,
                totalRiskAtStop = existingRisk,
                limitedByMargin = false,
                canAdd = false,
            )
        }

        val lotsByRisk = DecimalMath.floorLots(remaining over riskPerNewLot)
        val remainingMargin = deposit - existingMarginUsed
        val lotsByMargin = DecimalMath.floorLots(remainingMargin over spec.initialMargin)
        val newLots = minOf(lotsByRisk, lotsByMargin)

        val totalLots = existingLots + newLots
        val average = if (totalLots > 0) {
            (weightedEntry + newEntry * newLots.toDecimal()) over totalLots.toDecimal()
        } else {
            newEntry
        }

        return AveragingResult(
            newLots = newLots,
            totalLots = totalLots,
            newAveragePrice = average,
            breakeven = breakeven(direction, average, rt, spec),
            riskBudget = riskBudget,
            existingRisk = existingRisk,
            totalRiskAtStop = existingRisk + newLots.toDecimal() * riskPerNewLot,
            limitedByMargin = lotsByRisk > lotsByMargin,
            canAdd = true,
        )
    }

    /**
     * Price that covers round-trip commission on the whole position.
     * For a long it sits above the average, for a short below it.
     */
    private fun breakeven(
        direction: TradeDirection,
        average: BigDecimal,
        roundTripPerLot: BigDecimal,
        spec: ContractSpec,
    ): BigDecimal {
        // Per-lot commission expressed in price = (rt / stepPrice) * minStep.
        val shift = (roundTripPerLot over spec.stepPrice) * spec.minStep
        return when (direction) {
            TradeDirection.LONG -> average + shift
            TradeDirection.SHORT -> average - shift
        }
    }
}
