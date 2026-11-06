package com.mesterra.tradersuite.core

sealed class CalculationError(message: String) : Exception(message) {
    /** Deposit must be strictly positive. */
    class NonPositiveDeposit : CalculationError("deposit must be > 0")

    /** minStep, stepPrice or initialMargin were non-positive. */
    class InvalidSpec(detail: String) : CalculationError(detail)

    /** The stop is not on the loss side of the entry (no risk to size against). */
    class StopOnWrongSide : CalculationError("stop is not on the loss side of the entry")

    /** Input outside the domain of a calculation (e.g. non-positive volatility). */
    class InvalidInput(detail: String) : CalculationError(detail)

    /** A numeric solver found no answer in its search interval. */
    class NoSolution(detail: String) : CalculationError(detail)
}
