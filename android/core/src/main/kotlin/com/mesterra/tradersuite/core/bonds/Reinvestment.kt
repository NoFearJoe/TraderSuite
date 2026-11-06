package com.mesterra.tradersuite.core.bonds

import com.mesterra.tradersuite.core.CalculationError
import com.mesterra.tradersuite.core.DecimalMath
import com.mesterra.tradersuite.core.MoneyContext
import com.mesterra.tradersuite.core.over
import com.mesterra.tradersuite.core.toDecimal
import com.mesterra.tradersuite.core.toModelDecimal
import java.math.BigDecimal
import java.time.Instant
import kotlin.math.pow

/** Outcome of holding a bond to the end of its schedule while every payout buys more of the same bond. */
data class BondReinvestmentResult(
    /** quantity × dirtyPrice — what the position cost on day one. */
    val initialInvestment: BigDecimal,
    /** Cash at the end of the schedule: redemptions plus uninvested remainder. */
    val finalCapital: BigDecimal,
    /** Bonds held at the end (initial + bought with coupons). */
    val finalQuantity: Int,
    /** How many bonds the coupons bought along the way. */
    val purchasedQuantity: Int,
    /** Annualized rate that turns the investment into [finalCapital] (model estimate — Double internals). */
    val effectiveAnnualYield: BigDecimal,
    /** Final capital if the payouts had just piled up as idle cash. */
    val finalCapitalWithoutReinvestment: BigDecimal,
)

/**
 * Simulation of coupon reinvestment INTO THE SAME BOND, walked through the bond's actual payment
 * schedule: each payout date adds `quantity × amount` of cash, and between payouts the cash buys
 * whole extra bonds at `dirtyPrice`. Assumes the purchase price stays constant — a deliberate
 * simplification the UI must disclose.
 */
object BondReinvestment {

    fun simulate(
        quantity: Int,
        dirtyPrice: BigDecimal,
        flows: List<BondCashFlow>,
        settlement: Instant,
    ): BondReinvestmentResult {
        if (quantity <= 0) throw CalculationError.InvalidInput("quantity must be > 0")
        if (dirtyPrice <= BigDecimal.ZERO) throw CalculationError.InvalidInput("dirtyPrice must be > 0")
        val future = BondMath.futureFlows(flows, settlement)
        val last = future.lastOrNull() ?: throw CalculationError.InvalidInput("no cash flows after settlement")

        // Payments on one date act together (coupon + redemption). `future` is sorted by date.
        val amountsPerBond = future
            .groupBy { it.date }
            .values
            .map { group -> group.sumOf { it.amount } }

        var held = quantity
        var cash = BigDecimal.ZERO
        amountsPerBond.forEachIndexed { index, amountPerBond ->
            cash += held.toDecimal() * amountPerBond
            // After the final date the bond is gone — nothing left to buy.
            if (index < amountsPerBond.lastIndex) {
                val bought = DecimalMath.floorLots(cash over dirtyPrice)
                if (bought > 0) {
                    held += bought
                    cash -= bought.toDecimal() * dirtyPrice
                }
            }
        }

        val initial = quantity.toDecimal() * dirtyPrice
        val years = BondMath.yearFraction(settlement, last.date)
        val ratio = cash.toDouble() / initial.toDouble()
        val effective = if (years > 0 && ratio > 0) {
            (ratio.pow(1 / years) - 1).toModelDecimal()
        } else {
            BigDecimal.ZERO
        }

        return BondReinvestmentResult(
            initialInvestment = initial,
            finalCapital = cash,
            finalQuantity = held,
            purchasedQuantity = held - quantity,
            effectiveAnnualYield = effective,
            finalCapitalWithoutReinvestment = future.sumOf { it.amount } * quantity.toDecimal(),
        )
    }
}

/**
 * Compound-interest math for "what if I reinvest the coupons" projections.
 * Exact decimal — the exponent is a whole number of periods.
 */
object Reinvestment {

    /** Future value after [periods] compounding periods at [ratePerPeriod]. */
    fun futureValue(principal: BigDecimal, ratePerPeriod: BigDecimal, periods: Int): BigDecimal {
        if (principal <= BigDecimal.ZERO) throw CalculationError.InvalidInput("principal must be > 0")
        if (periods < 0) throw CalculationError.InvalidInput("periods must be >= 0")
        if (ratePerPeriod <= (-1).toDecimal()) throw CalculationError.InvalidInput("rate must be > -100%")
        return principal * (BigDecimal.ONE + ratePerPeriod).pow(periods, MoneyContext)
    }

    /**
     * Convenience: an annual rate compounded [compoundingsPerYear] times (2 for the typical
     * semi-annual coupon) over a whole number of years.
     */
    fun futureValue(
        principal: BigDecimal,
        annualRate: BigDecimal,
        compoundingsPerYear: Int,
        years: Int,
    ): BigDecimal {
        if (compoundingsPerYear <= 0) {
            throw CalculationError.InvalidInput("compoundingsPerYear must be > 0")
        }
        return futureValue(
            principal = principal,
            ratePerPeriod = annualRate over compoundingsPerYear.toDecimal(),
            periods = compoundingsPerYear * years,
        )
    }
}
