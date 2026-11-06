package com.mesterra.tradersuite.features

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.mesterra.tradersuite.core.ContractSpec
import com.mesterra.tradersuite.exchange.ExchangeAdapter
import com.mesterra.tradersuite.exchange.ExchangeID
import com.mesterra.tradersuite.exchange.InstrumentSummary
import com.mesterra.tradersuite.persistence.TraderSuiteDatabase
import java.math.BigDecimal
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlin.test.assertTrue
import org.junit.After
import org.junit.Before
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

fun d(s: String): BigDecimal = BigDecimal(s)

fun at(seconds: Long): Instant = Instant.ofEpochSecond(seconds)

fun mskDay(y: Int, m: Int, day: Int): Instant = LocalDate.of(y, m, day).atStartOfDay(ZoneId.of("Europe/Moscow")).toInstant()

fun assertDec(expected: String, actual: BigDecimal?) {
    assertTrue(actual != null && d(expected).compareTo(actual) == 0, "expected $expected, got $actual")
}

fun spec(symbol: String = "X", margin: String = "5000", fee: String = "0") =
    ContractSpec(symbol, BigDecimal.ONE, BigDecimal.ONE, d(margin), d(fee))

/** Serves a fixed instrument list; relies on the interface's default front-contract resolution. */
class ListAdapter(
    private val instruments: List<InstrumentSummary>,
    override val exchangeID: ExchangeID = ExchangeID.MOEX,
) : ExchangeAdapter {
    var fetches = 0
    override suspend fun fetchInstruments(): List<InstrumentSummary> {
        fetches += 1
        return instruments
    }

    override suspend fun fetchSpec(symbol: String) = spec(symbol)
}

/** Each test gets its own empty in-memory database. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
abstract class DatabaseTest {
    protected val context: Context get() = ApplicationProvider.getApplicationContext()
    protected lateinit var database: TraderSuiteDatabase

    @Before
    fun openDatabase() {
        database = Room.inMemoryDatabaseBuilder(context, TraderSuiteDatabase::class.java).build()
    }

    @After
    fun closeDatabase() = database.close()
}
