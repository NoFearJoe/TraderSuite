package com.mesterra.tradersuite

import android.app.Application
import com.mesterra.tradersuite.features.AndroidNotificationScheduler
import com.mesterra.tradersuite.features.AppEnvironment
import com.mesterra.tradersuite.features.SharedPreferencesStore
import com.mesterra.tradersuite.persistence.TraderSuiteDatabase

class TraderSuiteApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        AppMetricaAnalytics.activate(this)
    }

    private val preferences by lazy { SharedPreferencesStore(this) }

    val notifications by lazy { AndroidNotificationScheduler(this, preferences) }

    /** Created once: a single database and registry for the whole process. */
    val environment: AppEnvironment by lazy {
        val distribution = makeDistribution(this, preferences)
        AppEnvironment(
            database = TraderSuiteDatabase.create(this),
            registry = AppEnvironment.makeDefaultRegistry(),
            preferences = preferences,
            scheduler = notifications,
            subscriptions = distribution.subscriptions,
            billing = distribution.billing,
            storeUrl = distribution.storeUrl,
            appVersion = BuildConfig.VERSION_NAME,
            analytics = AppMetricaAnalytics,
        )
    }

    companion object {
        const val DEBUG_SUBSCRIBED_KEY = "debug.subscribed"
    }
}
