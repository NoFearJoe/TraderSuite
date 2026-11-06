package com.mesterra.tradersuite.core.bonds

import com.mesterra.tradersuite.core.CalculationError
import com.mesterra.tradersuite.core.over
import com.mesterra.tradersuite.core.toModelDecimal
import java.math.BigDecimal
import java.time.Instant

/** Net result of buying a bond schedule at a dirty price and holding it to the last flow. */
data class BondHoldingResult(
    /** Everything the schedule pays minus what was paid for it, before tax. */
    val grossIncome: BigDecimal,
    val tax: BigDecimal,
    val netIncome: BigDecimal,
    /** Simple annual rate: netIncome / cost / years to the last flow. */
    val netAnnualYield: BigDecimal,
)

/**
 * After-tax holding math and the "bond vs bank deposit" comparison.
 *
 * Tax model (simplified, matches the common RU retail case): coupons are taxed in full at
 * `taxRate`; the principal gain — max(0, principal received − cost) — is taxed at the same rate at
 * redemption. Reliefs like ЛДВ are out of scope.
 */
object BondTax {

    fun holdingResult(
        purchaseDirtyPrice: BigDecimal,
        purchaseCommission: BigDecimal = BigDecimal.ZERO,
        flows: List<BondCashFlow>,
        settlement: Instant,
        taxRate: BigDecimal,
    ): BondHoldingResult {
        if (purchaseDirtyPrice <= BigDecimal.ZERO) {
            throw CalculationError.InvalidInput("purchaseDirtyPrice must be > 0")
        }
        if (taxRate < BigDecimal.ZERO || taxRate >= BigDecimal.ONE) {
            throw CalculationError.InvalidInput("taxRate must be within [0, 1)")
        }
        val future = BondMath.futureFlows(flows, settlement)
        val last = future.lastOrNull() ?: throw CalculationError.InvalidInput("no cash flows after settlement")

        val cost = purchaseDirtyPrice + purchaseCommission
        val coupons = future.filter { it.kind == BondCashFlow.Kind.COUPON }.sumOf { it.amount }
        val principal = future.filter { it.kind == BondCashFlow.Kind.PRINCIPAL }.sumOf { it.amount }

        val grossIncome = coupons + principal - cost
        val principalGain = (principal - cost).max(BigDecimal.ZERO)
        val tax = (coupons + principalGain) * taxRate
        val netIncome = grossIncome - tax

        val years = BondMath.yearFraction(settlement, last.date)
        if (years <= 0) throw CalculationError.InvalidInput("last flow is not in the future")

        return BondHoldingResult(
            grossIncome = grossIncome,
            tax = tax,
            netIncome = netIncome,
            netAnnualYield = (netIncome over cost) over years.toModelDecimal(),
        )
    }

    /**
     * Positive when the bond beats the deposit. Compare net vs net: bank deposit interest may
     * itself be taxed — pass the deposit's net rate.
     */
    fun advantageOverDeposit(netAnnualYield: BigDecimal, depositAnnualRate: BigDecimal): BigDecimal =
        netAnnualYield - depositAnnualRate
}
