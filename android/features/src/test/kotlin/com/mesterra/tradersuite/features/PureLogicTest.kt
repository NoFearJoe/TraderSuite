package com.mesterra.tradersuite.features

import com.mesterra.tradersuite.exchange.ExchangeID
import com.mesterra.tradersuite.core.over
import java.time.LocalDate
import java.time.ZoneId
import java.util.Locale
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ParsingAndFormattingTest {
    @Test
    fun parseToleratesCommaAndGroupingSpaces() {
        assertDec("1000000", parseDecimal("1 000 000"))
        assertDec("100.5", parseDecimal("100,5"))
        assertDec("85000.5", parseDecimal(" 85 000 ,5 "))
        assertNull(parseDecimal(""))
        assertNull(parseDecimal("   "))
        assertNull(parseDecimal("abc"))
        assertNull(parseDecimal("12abc"))
    }

    @Test
    fun whatTheFormatterEmitsParsesBack() {
        assertDec("1234567.89", parseDecimal(formatDecimal(d("1234567.89"), Locale.forLanguageTag("ru-RU"))))
    }

    @Test
    fun moneyIsGroupedWithAtMostTwoDecimals() {
        val us = Locale.US
        assertEquals("1 000 000 RUB", formatMoney(d("1000000"), "RUB", us))
        assertEquals("1 234.57 USD", formatMoney(d("1234.5678"), "USD", us))
        assertEquals("100", formatMoney(d("100.00"), "", us))
        assertEquals("1 234,5", formatDecimal(d("1234.5"), Locale.forLanguageTag("ru-RU")))
    }

    @Test
    fun aValueThatRoundsToZeroHasNoSign() {
        val ru = Locale.forLanguageTag("ru-RU")
        assertEquals("0", formatDecimal(d("-0.0000001"), ru))
        assertEquals("0 RUB", formatMoney(d("-0.001"), "RUB", ru))
        assertEquals("-0,01", formatDecimal(d("-0.01"), ru))
        assertEquals("-0,0000005", formatPrice(d("-0.0000005"), d("0.0000005"), ru))
    }

    @Test
    fun aPriceShowsAsManyDecimalsAsTheTickHasAtLeastTwo() {
        assertEquals("0.0000005", formatPrice(d("0.0000005"), d("0.0000005"), Locale.US))
        assertEquals("0.0065005", formatPrice(d("0.0065005"), d("0.0000005"), Locale.US))
        assertEquals("1.0855", formatPrice(d("1.08550"), d("0.00005"), Locale.US))
        assertEquals("85 000", formatPrice(d("85000.0"), d("1"), Locale.US))
        assertEquals("79 500.5", formatPrice(d("79500.5"), d("1"), Locale.US))
    }

    @Test
    fun aComputedAverageRoundsToThePricesPrecision() {
        assertEquals("79 527.03", formatPrice(d("2942500") over d("37"), d("1"), Locale.US))
    }

    @Test
    fun anSgxExpirationReadsAsItsOwnDateNotTheDayBeforeInMoscow() {
        val expiration = LocalDate.of(2026, 3, 12).atStartOfDay(ExchangeID.SGX.zone).toInstant()
        assertEquals("Mar 12, 2026", formatDate(expiration, ExchangeID.SGX.zone, Locale.US))
        assertEquals("Mar 11, 2026", formatDate(expiration, locale = Locale.US)) // why the zone is passed
    }

    @Test
    fun treasuryDatesStayOnTheirDayInTheDefaultZone() {
        val maturity = LocalDate.of(2036, 5, 15).atStartOfDay(ZoneId.of("America/New_York")).toInstant()
        assertEquals("May 15, 2036", formatDate(maturity, locale = Locale.US))
    }

    @Test
    fun signsAreExplicitOnlyForPositives() {
        assertEquals("+2 970 RUB", formatSignedMoney(d("2970"), "RUB", Locale.US))
        assertEquals("-1 530 RUB", formatSignedMoney(d("-1530"), "RUB", Locale.US))
        assertEquals("0 RUB", formatSignedMoney(d("0"), "RUB", Locale.US))
        assertEquals("+1.94", formatSignedDecimal(d("1.9412"), Locale.US))
    }

    @Test
    fun compactScaling() {
        assertEquals(CompactScale.NONE, compactScaled(d("354")).second)
        assertDec("12.5", compactScaled(d("12500")).first)
        assertEquals(CompactScale.THOUSAND, compactScaled(d("12500")).second)
        assertDec("3.4", compactScaled(d("3400000")).first)
        assertEquals(CompactScale.MILLION, compactScaled(d("3400000")).second)
    }
}

class ExpirationPolicyTest {
    private val now = mskDay(2026, 6, 14)

    @Test
    fun anSgxContractIsAliveThroughItsLastTradingDay() {
        val zone = ExchangeID.SGX.zone
        val expiration = LocalDate.of(2026, 3, 12).atStartOfDay(zone).toInstant()
        val lastDayNoon = LocalDate.of(2026, 3, 12).atTime(12, 0).atZone(zone).toInstant()
        assertEquals(ExpirationStatus.ExpiringSoon(0), ExpirationPolicy.status(expiration, lastDayNoon, zone = zone))
        // The same instant in Moscow time wrongly reads as already past.
        assertEquals(ExpirationStatus.Expired, ExpirationPolicy.status(expiration, lastDayNoon))
        val nextDay = LocalDate.of(2026, 3, 13).atStartOfDay(zone).toInstant()
        assertEquals(ExpirationStatus.Expired, ExpirationPolicy.status(expiration, nextDay, zone = zone))
    }

    @Test
    fun statuses() {
        assertEquals(ExpirationStatus.Unknown, ExpirationPolicy.status(null, now))
        assertEquals(ExpirationStatus.Active(10), ExpirationPolicy.status(mskDay(2026, 6, 24), now))
        assertEquals(ExpirationStatus.ExpiringSoon(3), ExpirationPolicy.status(mskDay(2026, 6, 17), now))
        assertEquals(ExpirationStatus.ExpiringSoon(0), ExpirationPolicy.status(mskDay(2026, 6, 14), now))
        assertEquals(ExpirationStatus.Expired, ExpirationPolicy.status(mskDay(2026, 6, 13), now))
    }
}

class ExpirationNotificationBuilderTest {
    private val si = WatchlistExpiry("Si", "SiM6", mskDay(2026, 6, 24))
    private val now = mskDay(2026, 6, 14)

    @Test
    fun oneReminderPerLeadDayAllInTheFuture() {
        val built = ExpirationNotificationBuilder.build(listOf(si), now, listOf(5, 1, 0))
        assertEquals(setOf("expiry-SiM6-L5", "expiry-SiM6-L1", "expiry-SiM6-L0"), built.map { it.id }.toSet())
        assertTrue(built.all { it.fireDate > now })
    }

    @Test
    fun leadDaysAlreadyInThePastAreDropped() {
        val near = WatchlistExpiry("Si", "SiM6", mskDay(2026, 6, 17))
        val built = ExpirationNotificationBuilder.build(listOf(near), now, listOf(5, 1, 0))
        assertEquals(listOf("expiry-SiM6-L1", "expiry-SiM6-L0"), built.map { it.id })
    }

    @Test
    fun aReminderKeepsTheTradeDateOfTheExchange() {
        val zone = ExchangeID.SGX.zone
        val contract = WatchlistExpiry("NK", "NKH26", LocalDate.of(2026, 3, 12).atStartOfDay(zone).toInstant(), zone)
        val moscow = ZoneId.of("Europe/Moscow")
        val fire = ExpirationNotificationBuilder.build(listOf(contract), mskDay(2026, 1, 1), listOf(0), moscow).single().fireDate
        assertEquals(12, fire.atZone(moscow).dayOfMonth)
    }

    @Test
    fun firesAtTheConfiguredHourOnTheTradeDateInTheUsersZone() {
        val zone = ZoneId.of("America/New_York")
        val fire = ExpirationNotificationBuilder.build(listOf(si), mskDay(2026, 6, 1), listOf(0), zone).single().fireDate.atZone(zone)
        assertEquals(9, fire.hour) // the setup screen promises 9:00
        assertEquals(0, fire.minute)
        // The Moscow last-trade date is preserved, not shifted by the zone.
        assertEquals(24, fire.dayOfMonth)
        assertEquals(6, fire.monthValue)
    }
}

class ExchangeAvailabilityPolicyTest {
    private val policy = ExchangeAvailabilityPolicy

    @Test
    fun moexIsOfferedInRussiaRegardlessOfLanguage() {
        assertTrue(policy.isMoexAvailable("RU", "en-US"))
        assertTrue(policy.isMoexAvailable("ru", null))
    }

    @Test
    fun moexIsOfferedToRussianSpeakingDevicesAnywhere() {
        assertTrue(policy.isMoexAvailable("KZ", "ru"))
        assertTrue(policy.isMoexAvailable("DE", "ru-RU"))
        assertTrue(policy.isMoexAvailable("", "ru_RU"))
    }

    @Test
    fun everyoneElseDoesNotGetMoex() {
        assertFalse(policy.isMoexAvailable("US", "en-US"))
        assertFalse(policy.isMoexAvailable("DE", "de-DE"))
        assertFalse(policy.isMoexAvailable("", null))
        assertFalse(policy.isMoexAvailable("", ""))
        // "Rusyn" and other ru-prefixed codes are not Russian.
        assertFalse(policy.isMoexAvailable("UA", "rue"))
    }

    @Test
    fun theAvailableListKeepsOrderAndOnlyDropsMoex() {
        assertEquals(ExchangeID.entries.toList(), policy.availableExchanges("RU", "ru"))
        assertEquals(ExchangeID.entries.filter { it != ExchangeID.MOEX }, policy.availableExchanges("US", "en"))
    }

    @Test
    fun languageSubtagParsing() {
        assertEquals("ru", policy.languageCode("ru-RU"))
        assertEquals("ru", policy.languageCode("RU_RU"))
        assertEquals("en", policy.languageCode("en"))
        assertNull(policy.languageCode(""))
        assertNull(policy.languageCode(null))
    }

    @Test
    fun theFirstLaunchExchangeFollowsTheRegion() {
        assertEquals(ExchangeID.MOEX, policy.defaultExchange("RU"))
        assertEquals(ExchangeID.EUREX, policy.defaultExchange("DE"))
        assertEquals(ExchangeID.SGX, policy.defaultExchange("SG"))
        assertEquals(ExchangeID.CME, policy.defaultExchange("US"))
        assertEquals(ExchangeID.CME, policy.defaultExchange(""))
    }
}

class RouterTest {
    @Test
    fun firstLaunchLandsOnFutures() {
        assertEquals(AppTab.FUTURES, Router(InMemoryKeyValueStore()).selectedTab)
    }

    @Test
    fun theSelectedTabPersists() {
        val store = InMemoryKeyValueStore()
        Router(store).selectedTab = AppTab.BONDS
        assertEquals(AppTab.BONDS, Router(store).selectedTab)
    }

    @Test
    fun anUnknownStoredValueFallsBackToFutures() {
        val store = InMemoryKeyValueStore().apply { putString(Router.TAB_KEY, "stocks") }
        assertEquals(AppTab.FUTURES, Router(store).selectedTab)
    }
}

class InstrumentArtworkTest {
    @Test
    fun knownFamiliesMapCaseInsensitively() {
        assertEquals(R.string.instrument_usd_rub, InstrumentArtwork.forFamily("Si").title)
        assertEquals(R.string.instrument_brent_oil, InstrumentArtwork.forFamily("br").title)
        assertEquals(ArtworkTint.GOLD, InstrumentArtwork.forFamily("GOLD").tint)
    }

    @Test
    fun blueChipsHaveAnIconButNoName() {
        val sber = InstrumentArtwork.forFamily("SBRF")
        assertNull(sber.title)
        assertFalse(sber.isFallback)
    }

    @Test
    fun unknownFamiliesFallBack() {
        val unknown = InstrumentArtwork.forFamily("ZZZ")
        assertTrue(unknown.isFallback)
        assertNull(unknown.title)
    }
}
