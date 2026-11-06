package com.mesterra.tradersuite.core.options

import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.floor

/**
 * Complementary error function. The JVM has none, and Black-76's normal CDF needs one accurate in
 * the tails, where `1 - erf` would cancel to nothing. W. J. Cody's rational Chebyshev
 * approximations (CALERF, Math. Comp. 1969); checked against libm in `ErfcTest`.
 */
internal fun erfc(x: Double): Double {
    if (x.isNaN()) return x
    val y = abs(x)

    if (y <= 0.46875) {
        val ysq = if (y > 1.11e-16) y * y else 0.0
        var num = ErfcCoefficients.A[4] * ysq
        var den = ysq
        for (i in 0..2) {
            num = (num + ErfcCoefficients.A[i]) * ysq
            den = (den + ErfcCoefficients.B[i]) * ysq
        }
        return 1.0 - x * (num + ErfcCoefficients.A[3]) / (den + ErfcCoefficients.B[3])
    }

    val tail = when {
        y <= 4.0 -> {
            var num = ErfcCoefficients.C[8] * y
            var den = y
            for (i in 0..6) {
                num = (num + ErfcCoefficients.C[i]) * y
                den = (den + ErfcCoefficients.D[i]) * y
            }
            scaledByGaussian(y, (num + ErfcCoefficients.C[7]) / (den + ErfcCoefficients.D[7]))
        }
        // Past this erfc underflows to zero.
        y >= 26.543 -> 0.0
        else -> {
            val ysq = 1.0 / (y * y)
            var num = ErfcCoefficients.P[5] * ysq
            var den = ysq
            for (i in 0..3) {
                num = (num + ErfcCoefficients.P[i]) * ysq
                den = (den + ErfcCoefficients.Q[i]) * ysq
            }
            val ratio = ysq * (num + ErfcCoefficients.P[4]) / (den + ErfcCoefficients.Q[4])
            scaledByGaussian(y, (ErfcCoefficients.SQRT_INVERSE_PI - ratio) / y)
        }
    }
    return if (x < 0) 2.0 - tail else tail
}

/** `value * exp(-y^2)`, with the exponent split so squaring y loses no precision. */
private fun scaledByGaussian(y: Double, value: Double): Double {
    val rounded = floor(y * 16.0) / 16.0
    val remainder = (y - rounded) * (y + rounded)
    return exp(-rounded * rounded) * exp(-remainder) * value
}

private object ErfcCoefficients {
    const val SQRT_INVERSE_PI = 5.6418958354775628695e-1

    val A = doubleArrayOf(
        3.16112374387056560e00, 1.13864154151050156e02, 3.77485237685302021e02,
        3.20937758913846947e03, 1.85777706184603153e-1,
    )
    val B = doubleArrayOf(
        2.36012909523441209e01, 2.44024637934443780e02, 1.28261652607737228e03,
        2.84423683343917062e03,
    )
    val C = doubleArrayOf(
        5.64188496988670089e-1, 8.88314979438837594e00, 6.61191906371416295e01,
        2.98635138197400131e02, 8.81952221241769090e02, 1.71204761263407058e03,
        2.05107837782607147e03, 1.23033935479799725e03, 2.15311535474403846e-8,
    )
    val D = doubleArrayOf(
        1.57449261107098347e01, 1.17693950891312499e02, 5.37181101862009858e02,
        1.62138957456669019e03, 3.29079923573345963e03, 4.36261909014324716e03,
        3.43936767414372164e03, 1.23033935480374942e03,
    )
    val P = doubleArrayOf(
        3.05326634961232344e-1, 3.60344899949804439e-1, 1.25781726111229246e-1,
        1.60837851487422766e-2, 6.58749161529837803e-4, 1.63153871373020978e-2,
    )
    val Q = doubleArrayOf(
        2.56852019228982242e00, 1.87295284992346725e00, 5.27905102951428412e-1,
        6.05183413124413191e-2, 2.33520497626869185e-3,
    )
}
