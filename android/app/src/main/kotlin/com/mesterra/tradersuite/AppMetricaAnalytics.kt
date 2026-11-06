package com.mesterra.tradersuite

import android.app.Application
import com.mesterra.tradersuite.features.AnalyticsReporting
import io.appmetrica.analytics.AppMetrica
import io.appmetrica.analytics.AppMetricaConfig

/**
 * AppMetrica behind `features`' [AnalyticsReporting], like iOS's `AppMetricaAnalytics`: event names come
 * from the catalog in `features/Analytics.kt`, this only forwards them. Both flavors report.
 */
internal object AppMetricaAnalytics : AnalyticsReporting {
    /** The Android app's own key: iOS reports under a separate AppMetrica application. */
    private const val API_KEY = "5dd9e151-4bd5-4d3e-9830-336f2dd1d796"

    /**
     * Once, from [Application.onCreate], in every process (AppMetrica runs one of its own). Debug builds
     * log events to logcat (tag `AppMetrica`) and send nothing, so testing stays out of the statistics.
     */
    fun activate(application: Application) {
        val config = AppMetricaConfig.newConfigBuilder(API_KEY)
            .withLocationTracking(false)
            // iOS links AppMetricaCore only, without crash reports, and the privacy policy lists no crash data.
            .withCrashReporting(false)
            .withNativeCrashReporting(false)
            .apply { if (BuildConfig.DEBUG) withLogs().withDataSendingEnabled(false) }
            .build()
        AppMetrica.activate(application, config)
        AppMetrica.enableActivityAutoTracking(application)
    }

    override fun report(event: String, parameters: Map<String, String>) {
        // An event without parameters goes as just its name, which keeps the dashboard tidy (as on iOS).
        if (parameters.isEmpty()) AppMetrica.reportEvent(event) else AppMetrica.reportEvent(event, parameters)
    }
}
