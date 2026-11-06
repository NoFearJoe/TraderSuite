package com.mesterra.tradersuite.core

import java.math.BigDecimal

/** Result of sizing a single new position. */
data class PositionSizeResult(
    /** Lots allowed by the risk budget alone. */
    val lotsByRisk: Int,
    /** Lots allowed by available margin alone. */
    val lotsByMargin: Int,
    /** What you can actually take: min(lotsByRisk, lotsByMargin). */
    val recommendedLots: Int,
    /** True when margin — not risk — is the binding constraint. */
    val limitedByMargin: Boolean,
    /** Money risked per lot if stopped out, incl. round-trip commission. */
    val riskPerLot: BigDecimal,
    /** Total money at risk for [recommendedLots]. */
    val totalRisk: BigDecimal,
)

object PositionSizing {

    /**
     * Number of lots for a new trade so that the loss at the stop (including round-trip
     * commission) does not exceed `deposit * riskPercent`, also capped by available margin.
     *
     * @param deposit balance of the selected deposit, in exchange currency.
     * @param riskPercent fraction of the deposit to risk, e.g. 0.02 for 2%.
     */
    fun calculate(
        deposit: BigDecimal,
        riskPercent: BigDecimal,
        direction: TradeDirection,
        entry: BigDecimal,
        stop: BigDecimal,
        spec: ContractSpec,
        commission: CommissionModel,
    ): PositionSizeResult {
        if (deposit <= BigDecimal.ZERO) throw CalculationError.NonPositiveDeposit()
        if (spec.minStep <= BigDecimal.ZERO || spec.stepPrice <= BigDecimal.ZERO ||
            spec.initialMargin <= BigDecimal.ZERO
        ) {
            throw CalculationError.InvalidSpec("minStep, stepPrice and initialMargin must be > 0")
        }

        val adverse = direction.adverseTicks(entry, stop, spec.minStep)
        if (adverse <= BigDecimal.ZERO) throw CalculationError.StopOnWrongSide()

        val lossPerLot = adverse * spec.stepPrice
        val riskPerLot = lossPerLot + commission.roundTripPerLot
        val riskMoney = deposit * riskPercent

        val lotsByRisk = DecimalMath.floorLots(riskMoney over riskPerLot)
        val lotsByMargin = DecimalMath.floorLots(deposit over spec.initialMargin)
        val recommended = minOf(lotsByRisk, lotsByMargin)

        return PositionSizeResult(
            lotsByRisk = lotsByRisk,
            lotsByMargin = lotsByMargin,
            recommendedLots = recommended,
            limitedByMargin = lotsByRisk > lotsByMargin,
            riskPerLot = riskPerLot,
            totalRisk = recommended.toDecimal() * riskPerLot,
        )
    }
}
