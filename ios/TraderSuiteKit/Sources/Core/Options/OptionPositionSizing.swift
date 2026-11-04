import Foundation

/// Risk-based contract sizing for options, mirroring futures `PositionSizing`.
/// All money values (premium, commission, margin) are per contract, in
/// exchange currency.
public enum OptionPositionSizing {

    /// Sizing for BUYING options: the worst case is losing the whole premium,
    /// so risk per contract = premium + round-trip commission.
    ///
    /// `marginPerContract` is the buyer's margin for margined (futures-style)
    /// options — MOEX IMBUY. Pass 0 for premium-style options: the cash cap is
    /// then the premium itself.
    public static func long(
        deposit: Decimal,
        riskPercent: Decimal,
        premiumPerContract: Decimal,
        commissionRoundTripPerContract: Decimal = 0,
        marginPerContract: Decimal = 0
    ) throws -> PositionSizeResult {
        guard deposit > 0 else { throw CalculationError.nonPositiveDeposit }
        guard premiumPerContract > 0 else {
            throw CalculationError.invalidInput("premiumPerContract must be > 0")
        }
        let riskPerContract = premiumPerContract + commissionRoundTripPerContract
        let cashPerContract = marginPerContract > 0 ? marginPerContract : premiumPerContract
        return result(
            deposit: deposit,
            riskPercent: riskPercent,
            riskPerContract: riskPerContract,
            cashPerContract: cashPerContract
        )
    }

    /// Sizing for SELLING options with a stop on the premium: the position is
    /// closed if the premium rises to `stopPremiumPerContract`, so risk per
    /// contract = (stop premium − received premium) + round-trip commission.
    /// The seller's margin (MOEX IMNP) is required — naked shorts are always
    /// margin-capped.
    public static func short(
        deposit: Decimal,
        riskPercent: Decimal,
        premiumReceivedPerContract: Decimal,
        stopPremiumPerContract: Decimal,
        commissionRoundTripPerContract: Decimal = 0,
        marginPerContract: Decimal
    ) throws -> PositionSizeResult {
        guard deposit > 0 else { throw CalculationError.nonPositiveDeposit }
        guard marginPerContract > 0 else {
            throw CalculationError.invalidInput("marginPerContract must be > 0 for short options")
        }
        let adverse = stopPremiumPerContract - premiumReceivedPerContract
        guard adverse > 0 else { throw CalculationError.stopOnWrongSide }
        return result(
            deposit: deposit,
            riskPercent: riskPercent,
            riskPerContract: adverse + commissionRoundTripPerContract,
            cashPerContract: marginPerContract
        )
    }

    private static func result(
        deposit: Decimal,
        riskPercent: Decimal,
        riskPerContract: Decimal,
        cashPerContract: Decimal
    ) -> PositionSizeResult {
        let lotsByRisk = DecimalMath.floorLots(deposit * riskPercent / riskPerContract)
        let lotsByMargin = DecimalMath.floorLots(deposit / cashPerContract)
        let recommended = min(lotsByRisk, lotsByMargin)
        return PositionSizeResult(
            lotsByRisk: lotsByRisk,
            lotsByMargin: lotsByMargin,
            recommendedLots: recommended,
            limitedByMargin: lotsByRisk > lotsByMargin,
            riskPerLot: riskPerContract,
            totalRisk: Decimal(recommended) * riskPerContract
        )
    }
}
