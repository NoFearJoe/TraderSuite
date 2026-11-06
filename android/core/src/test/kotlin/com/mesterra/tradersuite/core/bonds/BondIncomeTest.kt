package com.mesterra.tradersuite.core.bonds

import java.time.LocalDate
import java.time.ZoneOffset
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class BondIncomeTest {
    private val utc = ZoneOffset.UTC

    private fun date(year: Int, month: Int, day: Int) = LocalDate.of(year, month, day).atStartOfDay(utc).toInstant()

    @Test
    fun `A semiannual payer covers two months, a quarterly one four`() {
        assertEquals(setOf(8, 2), BondIncome.couponMonths(date(2026, 8, 15), 182, utc))
        assertEquals(setOf(1, 4, 7, 10), BondIncome.couponMonths(date(2026, 1, 20), 91, utc))

        val monthly = BondIncome.couponMonths(date(2026, 3, 1), 30, utc)
        assertEquals(12, monthly.size)
        assertTrue(monthly.containsAll(setOf(3, 4, 5, 6)))

        assertTrue(BondIncome.couponMonths(date(2026, 3, 1), 0, utc).isEmpty())
    }

    @Test
    fun `Greedy cover picks the biggest gain first and reports coverage`() {
        val a = BondIncome.Candidate("A", setOf(1, 4, 7, 10)) // quarterly
        val b = BondIncome.Candidate("B", setOf(2, 8))
        val c = BondIncome.Candidate("C", setOf(3, 9))
        val d = BondIncome.Candidate("D", setOf(5, 11))
        val e = BondIncome.Candidate("E", setOf(6, 12))
        val duplicate = BondIncome.Candidate("F", setOf(1, 7)) // adds nothing new

        val picked = BondIncome.greedyCover(listOf(b, duplicate, a, c, d, e))
        assertEquals("A", picked.first().symbol) // biggest gain first
        assertEquals(setOf("A", "B", "C", "D", "E"), picked.map { it.symbol }.toSet())
        assertEquals((1..12).toSet(), BondIncome.coverage(picked))
    }

    @Test
    fun `Impossible coverage stops without spinning`() {
        val only = BondIncome.Candidate("A", setOf(1, 7))
        val picked = BondIncome.greedyCover(listOf(only))
        assertEquals(listOf("A"), picked.map { it.symbol })
        assertEquals(setOf(1, 7), BondIncome.coverage(picked))
    }
}
