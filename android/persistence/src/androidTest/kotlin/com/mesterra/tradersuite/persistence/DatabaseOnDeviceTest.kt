package com.mesterra.tradersuite.persistence

import android.content.Context
import androidx.room.Room
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.mesterra.tradersuite.core.bonds.BondCashFlow
import com.mesterra.tradersuite.core.over
import java.math.BigDecimal
import java.time.Instant
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlinx.coroutines.test.runTest
import org.junit.runner.RunWith

/**
 * The real SQLite and java.time of a device, on a real database file. The store logic is covered on
 * the JVM (`src/test`); this only proves the JVM results hold on Android:
 *
 *     ./gradlew :persistence:connectedDebugAndroidTest
 */
@RunWith(AndroidJUnit4::class)
class DatabaseOnDeviceTest {
    @Test
    fun dataSurvivesReopeningTheFile() = runTest {
        val context = InstrumentationRegistry.getInstrumentation().targetContext as Context
        val name = "on-device-${UUID.randomUUID()}.db"
        fun open() = Room.databaseBuilder(context, TraderSuiteDatabase::class.java, name).build()
        val entry = BigDecimal(10) over BigDecimal(3)
        val day = Instant.parse("2030-01-15T21:00:00Z")
        val flows = listOf(
            BondCashFlow(day, BigDecimal("35.40"), BondCashFlow.Kind.COUPON, isEstimated = true),
            BondCashFlow(day, BigDecimal("1000"), BondCashFlow.Kind.PRINCIPAL),
        )

        val first = open()
        TradeJournalStore(first).add(
            "moex", "Si", "SiU6", UUID.randomUUID(), "RUB", "long", entry, BigDecimal("84500"), 3,
            BigDecimal("0.02"), BigDecimal("1530"), BigDecimal.ONE, BigDecimal.ONE, BigDecimal.TEN, day,
        )
        val bonds = BondStore(first)
        val bond = bonds.add(
            "moex", "A", "ISIN", "ОФЗ", "RUB", BigDecimal("1000"), null, null, 182, day, day, null, null, null,
        )
        bonds.saveCashFlows(bond, flows)
        val portfolios = PortfolioStore(first)
        val portfolio = portfolios.createPortfolio("П", "moex", isStrategyManaged = true)
        portfolios.upsertPosition(portfolio.id, "moex", "A", "ОФЗ", 5, BigDecimal("990.5"))
        portfolios.duplicatePortfolio(portfolio, "Копия")
        first.close()

        val second = open()
        val trade = TradeJournalStore(second).all().single()
        assertEquals(entry, trade.entryPrice) // digit for digit, scale included
        assertEquals(day, trade.openedAt)
        assertEquals(flows, assertNotNull(BondStore(second).bond("A", "moex")).cashFlows())
        val reopened = PortfolioStore(second)
        assertEquals(listOf("П", "Копия").toSet(), reopened.portfolios("moex").map { it.name }.toSet())
        assertEquals(2, reopened.allPositions("moex").size)
        second.close()
        context.deleteDatabase(name)
    }
}
