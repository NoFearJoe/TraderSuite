package com.mesterra.tradersuite.features

import android.app.Activity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import kotlinx.coroutines.CancellationException

/** One way to pay for the subscription, as the store offers it. */
data class SubscriptionPlan(
    /** The store's handle for buying exactly this plan. */
    val token: String,
    /** Already formatted by the store, in the buyer's currency. */
    val formattedPrice: String,
    /** ISO-8601 billing period: "P1M", "P1Y". */
    val billingPeriod: String,
    /** ISO-8601 free trial before billing starts, if the plan has one. */
    val freeTrialPeriod: String? = null,
)

enum class PurchaseOutcome { PURCHASED, PENDING, CANCELLED, FAILED }

/**
 * The store that sells the subscription. Only the Google Play build has one: the RuStore build gives
 * everything away, so `AppEnvironment.billing` is null there and nothing asks for money.
 */
interface BillingGateway {
    /** Where the user manages or cancels a subscription. */
    val manageSubscriptionUrl: String

    /** Null when the store can't sell here: no Play services, or a region it doesn't serve. */
    suspend fun plans(): List<SubscriptionPlan>?

    suspend fun purchase(activity: Activity, plan: SubscriptionPlan): PurchaseOutcome

    /** Re-reads the entitlement from the store; returns whether it's active. */
    suspend fun refresh(): Boolean
}

/** Whole days an ISO-8601 period spans, for "7 days free". Null for what isn't a simple D/W period. */
internal fun trialDays(period: String): Int? {
    val match = Regex("P(\\d+)([DW])").matchEntire(period) ?: return null
    val count = match.groupValues[1].toInt()
    return if (match.groupValues[2] == "W") count * 7 else count
}

class PaywallViewModel(private val gateway: BillingGateway) : ViewModel() {
    var plans by mutableStateOf(emptyList<SubscriptionPlan>())
        private set
    var selectedPlan by mutableStateOf<SubscriptionPlan?>(null)
    var isLoading by mutableStateOf(true)
        private set
    var isUnavailable by mutableStateOf(false)
        private set
    var isBusy by mutableStateOf(false)
        private set
    var message by mutableStateOf<UiText?>(null)
        private set

    suspend fun load() {
        isLoading = true
        isUnavailable = false
        val loaded = gateway.plans()
        plans = loaded.orEmpty()
        // Longest first is how the store's listing reads; the first plan is the default choice.
        selectedPlan = plans.firstOrNull()
        isUnavailable = loaded.isNullOrEmpty()
        isLoading = false
    }

    /** True when the purchase went through; a cancelled flow says nothing, the user knows. */
    suspend fun subscribe(activity: Activity): Boolean {
        val plan = selectedPlan ?: return false
        isBusy = true
        message = null
        try {
            return when (gateway.purchase(activity, plan)) {
                PurchaseOutcome.PURCHASED -> true
                PurchaseOutcome.PENDING -> {
                    message = UiText(R.string.android_paywall_pending)
                    false
                }
                PurchaseOutcome.CANCELLED -> false
                PurchaseOutcome.FAILED -> {
                    message = UiText(R.string.android_paywall_failed)
                    false
                }
            }
        } finally {
            isBusy = false
        }
    }

    /** True when an active subscription was found. */
    suspend fun restore(): Boolean {
        isBusy = true
        message = null
        try {
            val active = gateway.refresh()
            if (!active) message = UiText(R.string.android_paywall_nothing_to_restore)
            return active
        } catch (cancelled: CancellationException) {
            throw cancelled
        } finally {
            isBusy = false
        }
    }
}
