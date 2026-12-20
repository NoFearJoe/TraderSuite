import { type Decimal, ZERO } from './decimal'
import type { ContractSpec } from './ContractSpec'

/**
 * Commission per contract. Exchange fee usually comes from the spec,
 * the broker fee is a user setting. Both are per side.
 */
export interface CommissionModel {
  readonly exchangeFeePerSide: Decimal
  readonly brokerFeePerSide: Decimal
}

export const CommissionModel = {
  of(exchangeFeePerSide: Decimal, brokerFeePerSide: Decimal): CommissionModel {
    return { exchangeFeePerSide, brokerFeePerSide }
  },

  /** Convenience: take the exchange fee from the spec, add the user's broker fee. */
  fromSpec(spec: ContractSpec, brokerFeePerSide: Decimal): CommissionModel {
    return { exchangeFeePerSide: spec.exchangeFeePerSide ?? ZERO, brokerFeePerSide }
  },

  /** Total commission to open AND close one lot (entry + exit). */
  roundTripPerLot(model: CommissionModel): Decimal {
    return model.exchangeFeePerSide.plus(model.brokerFeePerSide).times(2)
  },
}
