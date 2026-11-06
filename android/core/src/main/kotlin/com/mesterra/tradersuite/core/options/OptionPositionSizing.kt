package com.mesterra.tradersuite.core.options

import com.mesterra.tradersuite.core.CalculationError
import com.mesterra.tradersuite.core.DecimalMath
import com.mesterra.tradersuite.core.PositionSizeResult
import com.mesterra.tradersuite.core.over
import com.mesterra.tradersuite.core.toDecimal
import java.math.BigDecimal

/**
 * Risk-based contract sizing for options, mirroring futures `PositionSizing`.
 * All money values (premium, commission, margin) are per contract, in exchange currency.
 */
object OptionPositionSizing {

    /**
     * Sizing for BUYING options: the worst case is losing the whole premium,
     * so risk per contract = premium + round-trip commission.
     *
     * [marginPerContract] is the buyer's margin for margined (futures-style) options — MOEX
     * IMBUY. Pass 0 for premium-style options: the cash cap is then the premium itself.
     */
    fun long(
        deposit: BigDecimal,
        riskPercent: BigDecimal,
        premiumPerContract: BigDecimal,
        commissionRoundTripPerContract: BigDecimal = BigDecimal.ZERO,
        marginPerContract: BigDecimal = BigDecimal.ZERO,
    ): PositionSizeResult {
        if (deposit <= BigDecimal.ZERO) throw CalculationError.NonPositiveDeposit()
        if (premiumPerContract <= BigDecimal.ZERO) {
            throw CalculationError.InvalidInput("premiumPerContract must be > 0")
        }
        return result(
            deposit = deposit,
            riskPercent = riskPercent,
            riskPerContract = premiumPerContract + commissionRoundTripPerContract,
            cashPerContract = if (marginPerContract > BigDecimal.ZERO) marginPerContract else premiumPerContract,
        )
    }

    /**
     * Sizing for SELLING options with a stop on the premium: the position is closed if the premium
     * rises to [stopPremiumPerContract], so risk per contract = (stop premium − received premium)
     * + round-trip commission. The seller's margin (MOEX IMNP) is required — naked shorts are
     * always margin-capped.
     */
    fun short(
        deposit: BigDecimal,
        riskPercent: BigDecimal,
        premiumReceivedPerContract: BigDecimal,
        stopPremiumPerContract: BigDecimal,
        commissionRoundTripPerContract: BigDecimal = BigDecimal.ZERO,
        marginPerContract: BigDecimal,
    ): PositionSizeResult {
        if (deposit <= BigDecimal.ZERO) throw CalculationError.NonPositiveDeposit()
        if (marginPerContract <= BigDecimal.ZERO) {
            throw CalculationError.InvalidInput("marginPerContract must be > 0 for short options")
        }
        val adverse = stopPremiumPerContract - premiumReceivedPerContract
        if (adverse <= BigDecimal.ZERO) throw CalculationError.StopOnWrongSide()
        return result(
            deposit = deposit,
            riskPercent = riskPercent,
            riskPerContract = adverse + commissionRoundTripPerContract,
            cashPerContract = marginPerContract,
        )
    }

    private fun result(
        deposit: BigDecimal,
        riskPercent: BigDecimal,
        riskPerContract: BigDecimal,
        cashPerContract: BigDecimal,
    ): PositionSizeResult {
        val lotsByRisk = DecimalMath.floorLots((deposit * riskPercent) over riskPerContract)
        val lotsByMargin = DecimalMath.floorLots(deposit over cashPerContract)
        val recommended = minOf(lotsByRisk, lotsByMargin)
        return PositionSizeResult(
            lotsByRisk = lotsByRisk,
            lotsByMargin = lotsByMargin,
            recommendedLots = recommended,
            limitedByMargin = lotsByRisk > lotsByMargin,
            riskPerLot = riskPerContract,
            totalRisk = recommended.toDecimal() * riskPerContract,
        )
    }
}
