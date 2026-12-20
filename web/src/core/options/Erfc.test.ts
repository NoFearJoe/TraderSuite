import { erfc } from './Erfc'

/** Reference values from libm (Python `math.erfc`), the function the iOS app calls. */
const reference: [number, number][] = [
  [-5.0, 1.9999999999984626],
  [-3.0, 1.9999779095030015],
  [-2.0, 1.9953222650189528],
  [-1.0, 1.8427007929497148],
  [-0.5, 1.5204998778130465],
  [-0.1, 1.1124629160182848],
  [0.0, 1.0],
  [1e-10, 0.999999999887162],
  [0.1, 0.8875370839817152],
  [0.25, 0.7236736098317631],
  [0.46875, 0.5073865267820621],
  [0.5, 0.4795001221869535],
  [0.75, 0.28884436634648486],
  [1.0, 0.15729920705028516],
  [1.5, 0.033894853524689274],
  [2.0, 0.0046777349810472645],
  [2.5, 0.000406952017444959],
  [3.0, 2.2090496998585438e-5],
  [3.5, 7.43098372341413e-7],
  [4.0, 1.541725790028002e-8],
  [4.5, 1.9661604415428873e-10],
  [5.0, 1.537459794428035e-12],
  [6.0, 2.1519736712498913e-17],
  [8.0, 1.1224297172982926e-29],
  [10.0, 2.0884875837625446e-45],
  [15.0, 7.212994172451208e-100],
  [26.0, 5.663192408856143e-296],
]

describe('erfc', () => {
  it('matches libm to within relative 1e-14 across all branches and the far tail', () => {
    for (const [x, expected] of reference) {
      const relative = Math.abs(erfc(x) - expected) / expected
      expect(relative, `erfc(${x}) = ${erfc(x)}, expected ${expected}, relative error ${relative}`).toBeLessThan(1e-14)
    }
  })

  it('is symmetric around 1 and saturates', () => {
    for (const x of [0.2, 0.46875, 0.47, 1.0, 3.9, 4.1, 7.0]) {
      expect(Math.abs(2.0 - (erfc(x) + erfc(-x)))).toBeLessThanOrEqual(1e-15)
    }
    expect(erfc(30.0)).toBe(0.0)
    expect(erfc(-30.0)).toBe(2.0)
    expect(Number.isNaN(erfc(Number.NaN))).toBe(true)
  })
})
