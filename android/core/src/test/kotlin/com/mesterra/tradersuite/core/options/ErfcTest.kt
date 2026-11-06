package com.mesterra.tradersuite.core.options

import kotlin.math.abs
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class ErfcTest {

    /** Reference values from libm (Python `math.erfc`), the function the iOS app calls. */
    private val reference = listOf(
        -5.0 to 1.9999999999984626,
        -3.0 to 1.9999779095030015,
        -2.0 to 1.9953222650189528,
        -1.0 to 1.8427007929497148,
        -0.5 to 1.5204998778130465,
        -0.1 to 1.1124629160182848,
        0.0 to 1.0,
        1e-10 to 0.999999999887162,
        0.1 to 0.8875370839817152,
        0.25 to 0.7236736098317631,
        0.46875 to 0.5073865267820621,
        0.5 to 0.4795001221869535,
        0.75 to 0.28884436634648486,
        1.0 to 0.15729920705028516,
        1.5 to 0.033894853524689274,
        2.0 to 0.0046777349810472645,
        2.5 to 0.000406952017444959,
        3.0 to 2.2090496998585438e-05,
        3.5 to 7.43098372341413e-07,
        4.0 to 1.541725790028002e-08,
        4.5 to 1.9661604415428873e-10,
        5.0 to 1.537459794428035e-12,
        6.0 to 2.1519736712498913e-17,
        8.0 to 1.1224297172982926e-29,
        10.0 to 2.0884875837625446e-45,
        15.0 to 7.212994172451208e-100,
        26.0 to 5.663192408856143e-296,
    )

    @Test
    fun `matches libm to within relative 1e-14 across all branches and the far tail`() {
        for ((x, expected) in reference) {
            val relative = abs(erfc(x) - expected) / expected
            assertTrue(relative < 1e-14, "erfc($x) = ${erfc(x)}, expected $expected, relative error $relative")
        }
    }

    @Test
    fun `is symmetric around 1 and saturates`() {
        for (x in listOf(0.2, 0.46875, 0.47, 1.0, 3.9, 4.1, 7.0)) {
            assertEquals(2.0, erfc(x) + erfc(-x), 1e-15)
        }
        assertEquals(0.0, erfc(30.0))
        assertEquals(2.0, erfc(-30.0))
        assertTrue(erfc(Double.NaN).isNaN())
    }
}
