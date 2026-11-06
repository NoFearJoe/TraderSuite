package com.mesterra.tradersuite.persistence

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import java.math.BigDecimal
import java.time.Instant
import kotlin.test.assertTrue
import org.junit.After
import org.junit.Before
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

fun d(s: String): BigDecimal = BigDecimal(s)

fun at(seconds: Long): Instant = Instant.ofEpochSecond(seconds)

/** Value equality: unlike `assertEquals`, ignores the scale, so 1.0 matches 1.00. */
fun assertDec(expected: String, actual: BigDecimal?) {
    assertTrue(actual != null && d(expected).compareTo(actual) == 0, "expected $expected, got $actual")
}

/** Each test gets its own empty in-memory database. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
abstract class StoreTest {
    protected val context: Context get() = ApplicationProvider.getApplicationContext()
    protected lateinit var database: TraderSuiteDatabase

    @Before
    fun openDatabase() {
        database = Room.inMemoryDatabaseBuilder(context, TraderSuiteDatabase::class.java).build()
    }

    @After
    fun closeDatabase() = database.close()
}
