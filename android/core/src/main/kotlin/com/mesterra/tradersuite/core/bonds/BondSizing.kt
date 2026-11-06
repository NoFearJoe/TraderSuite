package com.mesterra.tradersuite.core.bonds

import com.mesterra.tradersuite.core.CalculationError
import com.mesterra.tradersuite.core.DecimalMath
import com.mesterra.tradersuite.core.over
import com.mesterra.tradersuite.core.toDecimal
import java.math.BigDecimal

/** How many bonds a budget buys, commission included. */
data class BondSizeResult(
    val quantity: Int,
    /** Dirty price plus commission, per bond. */
    val costPerBond: BigDecimal,
    val totalCost: BigDecimal,
    val remainingBudget: BigDecimal,
)

object BondSizing {

    /**
     * Bond commissions are a percentage of trade value (unlike per-contract futures fees), so
     * [commissionRate] is a fraction: 0.003 = 0.3%.
     */
    fun calculate(
        budget: BigDecimal,
        dirtyPrice: BigDecimal,
        commissionRate: BigDecimal = BigDecimal.ZERO,
    ): BondSizeResult {
        if (budget <= BigDecimal.ZERO) throw CalculationError.NonPositiveDeposit()
        if (dirtyPrice <= BigDecimal.ZERO) throw CalculationError.InvalidInput("dirtyPrice must be > 0")
        if (commissionRate < BigDecimal.ZERO) throw CalculationError.InvalidInput("commissionRate must be >= 0")

        val costPerBond = dirtyPrice * (BigDecimal.ONE + commissionRate)
        val quantity = DecimalMath.floorLots(budget over costPerBond)
        val totalCost = quantity.toDecimal() * costPerBond
        return BondSizeResult(
            quantity = quantity,
            costPerBond = costPerBond,
            totalCost = totalCost,
            remainingBudget = budget - totalCost,
        )
    }
}
