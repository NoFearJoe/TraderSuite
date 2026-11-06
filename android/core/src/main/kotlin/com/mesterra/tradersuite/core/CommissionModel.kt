package com.mesterra.tradersuite.core

import java.math.BigDecimal

/**
 * Commission per contract. Exchange fee usually comes from the spec,
 * the broker fee is a user setting. Both are per side.
 */
data class CommissionModel(
    val exchangeFeePerSide: BigDecimal,
    val brokerFeePerSide: BigDecimal,
) {
    /** Convenience: take the exchange fee from the spec, add the user's broker fee. */
    constructor(spec: ContractSpec, brokerFeePerSide: BigDecimal) :
        this(spec.exchangeFeePerSide, brokerFeePerSide)

    /** Total commission to open AND close one lot (entry + exit). */
    val roundTripPerLot: BigDecimal
        get() = (exchangeFeePerSide + brokerFeePerSide) * 2.toDecimal()
}
