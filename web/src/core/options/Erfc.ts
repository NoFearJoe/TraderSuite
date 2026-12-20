/**
 * Complementary error function. JavaScript has none, and Black-76's normal CDF needs one accurate in
 * the tails, where `1 - erf` would cancel to nothing. W. J. Cody's rational Chebyshev
 * approximations (CALERF, Math. Comp. 1969); checked against libm in `Erfc.test.ts`.
 */
export function erfc(x: number): number {
  if (Number.isNaN(x)) return x
  const y = Math.abs(x)

  if (y <= 0.46875) {
    const ysq = y > 1.11e-16 ? y * y : 0.0
    let num = A[4] * ysq
    let den = ysq
    for (let i = 0; i <= 2; i++) {
      num = (num + A[i]) * ysq
      den = (den + B[i]) * ysq
    }
    return 1.0 - (x * (num + A[3])) / (den + B[3])
  }

  let tail: number
  if (y <= 4.0) {
    let num = C[8] * y
    let den = y
    for (let i = 0; i <= 6; i++) {
      num = (num + C[i]) * y
      den = (den + D[i]) * y
    }
    tail = scaledByGaussian(y, (num + C[7]) / (den + D[7]))
  } else if (y >= 26.543) {
    // Past this erfc underflows to zero.
    tail = 0.0
  } else {
    const ysq = 1.0 / (y * y)
    let num = P[5] * ysq
    let den = ysq
    for (let i = 0; i <= 3; i++) {
      num = (num + P[i]) * ysq
      den = (den + Q[i]) * ysq
    }
    const ratio = (ysq * (num + P[4])) / (den + Q[4])
    tail = scaledByGaussian(y, (SQRT_INVERSE_PI - ratio) / y)
  }
  return x < 0 ? 2.0 - tail : tail
}

/** `value * exp(-y^2)`, with the exponent split so squaring y loses no precision. */
function scaledByGaussian(y: number, value: number): number {
  const rounded = Math.floor(y * 16.0) / 16.0
  const remainder = (y - rounded) * (y + rounded)
  return Math.exp(-rounded * rounded) * Math.exp(-remainder) * value
}

// Cody's published coefficients, verbatim as on Android: some carry more digits than a double holds.
/* eslint-disable no-loss-of-precision */
const SQRT_INVERSE_PI = 5.6418958354775628695e-1

const A = [
  3.16112374387056560e00,
  1.13864154151050156e02,
  3.77485237685302021e02,
  3.20937758913846947e03,
  1.85777706184603153e-1,
]
const B = [
  2.36012909523441209e01,
  2.44024637934443780e02,
  1.28261652607737228e03,
  2.84423683343917062e03,
]
const C = [
  5.64188496988670089e-1,
  8.88314979438837594e00,
  6.61191906371416295e01,
  2.98635138197400131e02,
  8.81952221241769090e02,
  1.71204761263407058e03,
  2.05107837782607147e03,
  1.23033935479799725e03,
  2.15311535474403846e-8,
]
const D = [
  1.57449261107098347e01,
  1.17693950891312499e02,
  5.37181101862009858e02,
  1.62138957456669019e03,
  3.29079923573345963e03,
  4.36261909014324716e03,
  3.43936767414372164e03,
  1.23033935480374942e03,
]
const P = [
  3.05326634961232344e-1,
  3.60344899949804439e-1,
  1.25781726111229246e-1,
  1.60837851487422766e-2,
  6.58749161529837803e-4,
  1.63153871373020978e-2,
]
const Q = [
  2.56852019228982242e00,
  1.87295284992346725e00,
  5.27905102951428412e-1,
  6.05183413124413191e-2,
  2.33520497626869185e-3,
]
