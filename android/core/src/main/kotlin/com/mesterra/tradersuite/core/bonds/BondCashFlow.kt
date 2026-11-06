package com.mesterra.tradersuite.core.bonds

import java.math.BigDecimal
import java.time.Instant

/**
 * One future payment of a bond, per one bond (not per lot). Schedules come from an exchange
 * adapter (e.g. MOEX ISS `bondization`) or are generated locally; the math in [BondMath] is the
 * same either way.
 */
data class BondCashFlow(
    val date: Instant,
    /** Money paid per bond on [date], in the bond's currency. */
    val amount: BigDecimal,
    val kind: Kind,
    /**
     * True when the amount is an estimate — e.g. a floater coupon the exchange hasn't set yet,
     * projected from the last known one. Estimated flows keep yield math meaningful but must be
     * marked in the UI.
     */
    val isEstimated: Boolean = false,
) {
    enum class Kind {
        /** Coupon payment. */
        COUPON,

        /** Principal return: amortization, final redemption or an offer buyback. */
        PRINCIPAL,
    }
}
