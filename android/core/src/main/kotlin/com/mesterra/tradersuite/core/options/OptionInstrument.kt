package com.mesterra.tradersuite.core.options

import com.mesterra.tradersuite.core.TradeDirection
import java.math.BigDecimal

/** Call or put. */
enum class OptionType { CALL, PUT }

/**
 * One leg of an option position or strategy.
 *
 * Prices, strikes and premiums are all in the same unit (price points of the underlying, or
 * money — the math does not care as long as they agree). For futures options in points, multiply
 * results by the contract's point value (stepPrice / minStep) to get money.
 */
data class OptionLeg(
    val kind: Kind,
    /** LONG = bought, SHORT = sold/written. */
    val side: TradeDirection,
    /** Premium per contract: paid when long, received when short. 0 for underlying legs. */
    val premium: BigDecimal,
    val quantity: Int,
) {
    sealed interface Kind {
        data class Option(val type: OptionType, val strike: BigDecimal) : Kind

        /**
         * The underlying itself (e.g. a futures contract) at its entry price —
         * lets strategies like a covered call include the base position.
         */
        data class Underlying(val entryPrice: BigDecimal) : Kind
    }
}
