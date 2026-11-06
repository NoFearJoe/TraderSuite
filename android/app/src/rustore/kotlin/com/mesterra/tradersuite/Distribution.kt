package com.mesterra.tradersuite

import android.content.Context
import com.mesterra.tradersuite.features.BillingGateway
import com.mesterra.tradersuite.features.KeyValueStore
import com.mesterra.tradersuite.features.SubscriptionStatus

/** RuStore: no payments can be taken there, so every paid feature is simply on, and nothing is sold. */
internal class Distribution(
    val subscriptions: SubscriptionStatus,
    val billing: BillingGateway?,
    val storeUrl: String,
)

@Suppress("UNUSED_PARAMETER")
internal fun makeDistribution(context: Context, preferences: KeyValueStore) = Distribution(
    subscriptions = SubscriptionStatus { true },
    billing = null,
    storeUrl = "https://www.rustore.ru/catalog/app/com.mesterra.tradersuite",
)
