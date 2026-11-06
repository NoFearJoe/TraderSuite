package com.mesterra.tradersuite.features

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class AnalyticsTest {
    private class Recorder : AnalyticsReporting {
        val events = mutableListOf<Pair<String, Map<String, String>>>()
        override fun report(event: String, parameters: Map<String, String>) {
            events += event to parameters
        }
    }

    @Test
    fun typedHelpersSendTheRawNames() {
        val recorder = Recorder()
        recorder.log(AnalyticsEvent.INSTRUMENT_ADDED, mapOf(AnalyticsProperty.EXCHANGE to "moex", AnalyticsProperty.SOURCE to AnalyticsSource.SEARCH.rawValue))
        recorder.screen(AnalyticsScreen.LOT_CALC)
        recorder.blocked(AnalyticsFeature.PNL_CHART)
        recorder.log(AnalyticsEvent.APP_RATED)
        assertEquals(
            listOf(
                "instrument_added" to mapOf("exchange" to "moex", "source" to "search"),
                "screen_view" to mapOf("screen" to "lot_calc"),
                "paywall_blocked" to mapOf("feature" to "pnl_chart"),
                "app_rated" to emptyMap(),
            ),
            recorder.events,
        )
    }

    /** Both platforms feed the same AppMetrica funnels, so the names must match iOS's catalog exactly. */
    @Test
    fun theCatalogMatchesIos() {
        val swift = File("../../ios/TraderSuiteKit/Sources/Features/Analytics/AnalyticsEvents.swift")
        assertTrue(swift.exists(), "run from android/features: ${swift.absolutePath}")
        val text = swift.readText()
        fun iosValues(enumName: String): Set<String> {
            val body = Regex("""enum $enumName: String \{(.*?)\n\}""", RegexOption.DOT_MATCHES_ALL).find(text)!!.groupValues[1]
            return Regex("""^\s*case (\w+)(?: = "([^"]+)")?""", RegexOption.MULTILINE).findAll(body)
                .map { it.groupValues[2].ifEmpty { it.groupValues[1] } }
                .toSet()
        }
        assertEquals(iosValues("AnalyticsScreen"), AnalyticsScreen.entries.map { it.rawValue }.toSet())
        assertEquals(iosValues("AnalyticsEvent"), AnalyticsEvent.entries.map { it.rawValue }.toSet())
        assertEquals(iosValues("AnalyticsProperty"), AnalyticsProperty.entries.map { it.rawValue }.toSet())
        assertEquals(iosValues("AnalyticsSource"), AnalyticsSource.entries.map { it.rawValue }.toSet())
        assertEquals(iosValues("AnalyticsFeature"), AnalyticsFeature.entries.map { it.rawValue }.toSet())
    }
}
