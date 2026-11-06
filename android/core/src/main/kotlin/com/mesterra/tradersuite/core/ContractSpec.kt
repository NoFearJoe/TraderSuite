package com.mesterra.tradersuite.core

import java.math.BigDecimal

/**
 * The subset of a futures contract specification needed for sizing math.
 * Populated from an exchange adapter (e.g. MOEX ISS API) and cached.
 */
data class ContractSpec(
    /** Instrument symbol, e.g. "Si-3.25". */
    val symbol: String,
    /** Minimum price increment, in price points (MOEX: MINSTEP). */
    val minStep: BigDecimal,
    /** Currency value of one [minStep] (MOEX: STEPPRICE), in exchange currency. */
    val stepPrice: BigDecimal,
    /** Initial margin / guarantee (ГО) required per contract, in exchange currency. */
    val initialMargin: BigDecimal,
    /** Exchange commission per contract, per side, in exchange currency. */
    val exchangeFeePerSide: BigDecimal = BigDecimal.ZERO,
)
