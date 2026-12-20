import Foundation

/// Result of pricing the risk of a given number of lots at a given stop.
public struct RiskForLotsResult: Sendable, Hashable {
    /// Money risked per lot if stopped out, incl. round-trip commission.
    public let riskPerLot: Decimal
    /// Total money at risk for the lots, commission included.
    public let totalRisk: Decimal
    /// Lots the deposit's margin allows.
    public let lotsByMargin: Int
    /// True when the deposit can't cover the initial margin (ГО) of the lots.
    public let exceedsMargin: Bool
}

/// Result of placing the stop for a given number of lots and risk.
public struct StopForRiskResult: Sendable, Hashable {
    /// The farthest whole tick from the entry whose loss stays within the risk.
    public let stop: Decimal
    /// Whole ticks between the entry and `stop`.
    public let adverseTicks: Int
    /// Money risked per lot at `stop`, incl. round-trip commission.
    public let riskPerLot: Decimal
    /// Total money at risk for the lots at `stop`: at most `deposit * riskPercent`.
    public let totalRisk: Decimal
    /// Lots the deposit's margin allows.
    public let lotsByMargin: Int
    /// True when the deposit can't cover the initial margin (ГО) of the lots.
    public let exceedsMargin: Bool
}

/// The lot calculator's two inverse modes (web 2026-11-28, iOS 2026-12-20): the risk of typed lots
/// at a typed stop, and the stop for typed lots within the chosen risk.
public enum InverseSizing {

    /// The inverse of `PositionSizing.calculate` for the risk: what `lots` lose at `stop`, commission
    /// included. The deposit only checks the margin; the risk is what it is, even over the deposit.
    public static func riskForLots(
        deposit: Decimal,
        direction: TradeDirection,
        entry: Decimal,
        stop: Decimal,
        lots: Int,
        spec: ContractSpec,
        commission: CommissionModel
    ) throws -> RiskForLotsResult {
        guard deposit > 0 else { throw CalculationError.nonPositiveDeposit }
        try requireSizingSpec(spec)
        try requireLots(lots)

        let adverse = direction.adverseTicks(entry: entry, stop: stop, minStep: spec.minStep)
        guard adverse > 0 else { throw CalculationError.stopOnWrongSide }

        let riskPerLot = adverse * spec.stepPrice + commission.roundTripPerLot
        let lotsByMargin = DecimalMath.floorLots(deposit / spec.initialMargin)
        return RiskForLotsResult(
            riskPerLot: riskPerLot,
            totalRisk: Decimal(lots) * riskPerLot,
            lotsByMargin: lotsByMargin,
            exceedsMargin: lots > lotsByMargin
        )
    }

    /// The inverse of `PositionSizing.calculate` for the stop: the farthest stop from `entry` at which
    /// `lots` lose at most `deposit * riskPercent`, commission included. Whole ticks, rounded toward
    /// the entry, so the loss never exceeds the risk; an entry off the tick grid keeps its offset.
    ///
    /// Throws `noSolution` when the risk doesn't cover even one tick past the commission, and
    /// `invalidInput` when a long's stop would not be above zero.
    public static func stopForRisk(
        deposit: Decimal,
        riskPercent: Decimal,
        direction: TradeDirection,
        entry: Decimal,
        lots: Int,
        spec: ContractSpec,
        commission: CommissionModel
    ) throws -> StopForRiskResult {
        guard deposit > 0 else { throw CalculationError.nonPositiveDeposit }
        try requireSizingSpec(spec)
        try requireLots(lots)

        let roundTrip = commission.roundTripPerLot
        let budgetPerLot = deposit * riskPercent / Decimal(lots) - roundTrip
        let ticks = DecimalMath.floorLots(budgetPerLot / spec.stepPrice)
        guard ticks >= 1 else {
            throw CalculationError.noSolution("the risk does not cover one tick past the commission")
        }

        let distance = Decimal(ticks) * spec.minStep
        let stop = direction == .long ? entry - distance : entry + distance
        guard stop > 0 else { throw CalculationError.invalidInput("the stop would not be above zero") }

        let riskPerLot = Decimal(ticks) * spec.stepPrice + roundTrip
        let lotsByMargin = DecimalMath.floorLots(deposit / spec.initialMargin)
        return StopForRiskResult(
            stop: stop,
            adverseTicks: ticks,
            riskPerLot: riskPerLot,
            totalRisk: Decimal(lots) * riskPerLot,
            lotsByMargin: lotsByMargin,
            exceedsMargin: lots > lotsByMargin
        )
    }

    private static func requireSizingSpec(_ spec: ContractSpec) throws {
        guard spec.minStep > 0, spec.stepPrice > 0, spec.initialMargin > 0 else {
            throw CalculationError.invalidSpec("minStep, stepPrice and initialMargin must be > 0")
        }
    }

    private static func requireLots(_ lots: Int) throws {
        guard lots > 0 else { throw CalculationError.invalidInput("lots must be a whole number > 0") }
    }
}
