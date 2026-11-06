package com.mesterra.tradersuite.persistence

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.mesterra.tradersuite.core.over
import java.math.BigDecimal
import java.time.Instant
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

private suspend fun TradeJournalStore.addTrade(
    symbol: String = "SiU6",
    exchange: String = "moex",
    entry: BigDecimal = d("85000"),
    now: Instant = at(1),
): TradeEntity = add(
    exchangeIDRaw = exchange, family = "Si", symbol = symbol,
    depositID = UUID.randomUUID(), currencyCode = "RUB", directionRaw = "long",
    entryPrice = entry, stopPrice = d("84500"), lots = 3,
    riskPercent = d("0.02"), plannedRisk = d("1530"),
    minStep = d("1"), stepPrice = d("1"), commissionRoundTripPerLot = d("10"),
    now = now,
)

class TradeJournalStoreTest : StoreTest() {
    private val store by lazy { TradeJournalStore(database) }

    private suspend fun open(symbol: String = "SiU6", direction: String = "long", entry: String = "85000", stop: String = "84500") =
        store.openTrade("moex", symbol, direction, d(entry), d(stop))

    @Test
    fun addListNewestFirstAndScopeByExchange() = runTest {
        store.addTrade("SiU6", now = at(1))
        store.addTrade("BRQ6", now = at(2))
        store.addTrade("ESU6", "cme", now = at(3))

        val all = store.all()
        assertEquals(3, all.size)
        assertEquals("ESU6", all.first().symbol)
        assertEquals(listOf("BRQ6", "SiU6"), store.trades("moex").map { it.symbol })
    }

    @Test
    fun newTradesAreOpenWithThePlanPersisted() = runTest {
        store.addTrade()
        val trade = store.all().single()
        assertTrue(trade.isOpen)
        assertDec("85000", trade.entryPrice)
        assertDec("84500", trade.stopPrice)
        assertEquals(3, trade.lots)
        assertDec("1530", trade.plannedRisk)
        assertNull(trade.exitPrice)
        assertNull(trade.profit)
        assertNull(trade.closedAt)
    }

    @Test
    fun closeStampsExitResultAndTimestamp() = runTest {
        store.close(store.addTrade(), d("86000"), d("2970"), at(100))
        val closed = store.all().single()
        assertEquals(TradeStatus.CLOSED, closed.status)
        assertDec("86000", closed.exitPrice)
        assertDec("2970", closed.profit)
        assertEquals(at(100), closed.closedAt)
    }

    @Test
    fun openTradeFindsADuplicatePlanAmongOpenTradesOnly() = runTest {
        val trade = store.addTrade()
        assertEquals(trade.id, open()?.id)

        // Any differing dimension: no match.
        assertNull(open(symbol = "SiZ6"))
        assertNull(open(direction = "short"))
        assertNull(open(entry = "85100"))
        assertNull(open(stop = "84600"))

        // A closed trade no longer blocks re-journaling the same setup.
        store.close(trade, d("86000"), d("2970"))
        assertNull(open())
    }

    /** BigDecimal keeps 85000 and 85000.00 apart; the plan must not. */
    @Test
    fun aPriceTypedWithADifferentScaleIsTheSamePlan() = runTest {
        val trade = store.addTrade()
        assertEquals(trade.id, open(entry = "85000.00", stop = "84500.0")?.id)
    }

    @Test
    fun deleteRemovesTheTrade() = runTest {
        store.delete(store.addTrade())
        assertTrue(store.all().isEmpty())
    }
}

/**
 * The money columns are TEXT, so a computed price — the averaging screen's weighted average entry is
 * a repeating fraction — comes back from disk digit for digit. On iOS the same trip through
 * SwiftData is lossy.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class TradeJournalReopenTest {
    @Test
    fun computedPricesSurviveReopeningTheDatabaseFile() = runTest {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val gnarly = d("10") over d("3")
        val name = "journal-reopen-${UUID.randomUUID()}.db"
        fun open() = Room.databaseBuilder(context, TraderSuiteDatabase::class.java, name).build()

        open().let { database ->
            TradeJournalStore(database).addTrade(entry = gnarly)
            database.close()
        }

        val database = open()
        val store = TradeJournalStore(database)
        val trade = store.all().single()
        assertEquals(gnarly, trade.entryPrice) // scale included
        assertNotNull(store.openTrade("moex", "SiU6", "long", d("10") over d("3"), d("84500")))
        assertNull(store.openTrade("moex", "SiU6", "long", d("11") over d("3"), d("84500")))
        database.close()
        context.deleteDatabase(name)
    }
}
