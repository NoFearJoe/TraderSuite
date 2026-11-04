import Foundation

/// Outcome math for a *closed* trade, mirroring the sizing model: price moves in
/// ticks (`stepPrice` money per `minStep` of price) and the round-trip commission
/// is paid once per lot.
public enum TradePerformance {

    /// Signed money result of a closed position, commission included.
    /// Positive means profit, negative means loss.
    public static func profit(
        direction: TradeDirection,
        entry: Decimal,
        exit: Decimal,
        lots: Int,
        minStep: Decimal,
        stepPrice: Decimal,
        commissionRoundTripPerLot: Decimal
    ) throws -> Decimal {
        guard minStep > 0, stepPrice > 0 else {
            throw CalculationError.invalidSpec("minStep and stepPrice must be > 0")
        }
        guard lots > 0 else {
            throw CalculationError.invalidSpec("lots must be > 0")
        }
        let favorableTicks: Decimal
        switch direction {
        case .long:  favorableTicks = (exit - entry) / minStep
        case .short: favorableTicks = (entry - exit) / minStep
        }
        return (favorableTicks * stepPrice - commissionRoundTripPerLot) * Decimal(lots)
    }

    /// R-multiple: the result expressed in units of the planned risk
    /// (profit / plannedRisk). `nil` when the planned risk is not positive —
    /// there is nothing to normalize by.
    public static func rMultiple(profit: Decimal, plannedRisk: Decimal) -> Decimal? {
        guard plannedRisk > 0 else { return nil }
        return profit / plannedRisk
    }
}
