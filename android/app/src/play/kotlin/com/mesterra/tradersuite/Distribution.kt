package com.mesterra.tradersuite

import android.content.Context
import com.mesterra.tradersuite.features.BillingGateway
import com.mesterra.tradersuite.features.KeyValueStore
import com.mesterra.tradersuite.features.SubscriptionStatus

/** Google Play: the subscription is on sale. */
internal class Distribution(
    val subscriptions: SubscriptionStatus,
    val billing: BillingGateway?,
    val storeUrl: String,
)

internal fun makeDistribution(context: Context, preferences: KeyValueStore): Distribution {
    val billing = PlayBilling(context, preferences)
    return Distribution(
        subscriptions = SubscriptionStatus {
            // Debug builds can unlock paid features to be tested: see android/CLAUDE.md.
            billing.isActive || (BuildConfig.DEBUG && preferences.getString(TraderSuiteApplication.DEBUG_SUBSCRIBED_KEY) == "1")
        },
        billing = billing,
        storeUrl = "https://play.google.com/store/apps/details?id=com.mesterra.tradersuite",
    )
}
