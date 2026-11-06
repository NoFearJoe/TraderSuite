package com.mesterra.tradersuite

import android.app.Activity
import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.android.billingclient.api.AcknowledgePurchaseParams
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.PurchasesUpdatedListener
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import com.android.billingclient.api.acknowledgePurchase
import com.android.billingclient.api.queryProductDetails
import com.android.billingclient.api.queryPurchasesAsync
import com.mesterra.tradersuite.features.BillingGateway
import com.mesterra.tradersuite.features.KeyValueStore
import com.mesterra.tradersuite.features.PurchaseOutcome
import com.mesterra.tradersuite.features.SubscriptionPlan
import kotlin.coroutines.resume
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine

/**
 * The subscription through Google Play. There is no backend, so the entitlement is what Play reports on
 * this device. The last answer is remembered: PRO shouldn't vanish offline, or flicker on every launch
 * before the billing service connects.
 */
internal class PlayBilling(context: Context, private val preferences: KeyValueStore) : BillingGateway, PurchasesUpdatedListener {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val client = BillingClient.newBuilder(context.applicationContext)
        .setListener(this)
        .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
        .build()

    var isActive by mutableStateOf(preferences.getString(ACTIVE_KEY) == "1")
        private set

    private var product: ProductDetails? = null
    private var pendingPurchase: CompletableDeferred<PurchaseOutcome>? = null

    override val manageSubscriptionUrl: String =
        "https://play.google.com/store/account/subscriptions?sku=$PRODUCT_ID&package=${context.packageName}"

    private suspend fun connect(): Boolean {
        if (client.isReady) return true
        return suspendCancellableCoroutine { continuation ->
            client.startConnection(object : BillingClientStateListener {
                override fun onBillingSetupFinished(result: BillingResult) {
                    if (continuation.isActive) continuation.resume(result.responseCode == BillingClient.BillingResponseCode.OK)
                }

                override fun onBillingServiceDisconnected() {
                    if (continuation.isActive) continuation.resume(false)
                }
            })
        }
    }

    override suspend fun plans(): List<SubscriptionPlan>? {
        if (!connect()) return null
        val params = QueryProductDetailsParams.newBuilder()
            .setProductList(
                listOf(
                    QueryProductDetailsParams.Product.newBuilder()
                        .setProductId(PRODUCT_ID)
                        .setProductType(BillingClient.ProductType.SUBS)
                        .build(),
                ),
            )
            .build()
        val result = client.queryProductDetails(params)
        if (result.billingResult.responseCode != BillingClient.BillingResponseCode.OK) return null
        val details = result.productDetailsList?.firstOrNull() ?: return null
        product = details
        return details.subscriptionOfferDetails.orEmpty().mapNotNull { offer ->
            val phases = offer.pricingPhases.pricingPhaseList
            val recurring = phases.lastOrNull() ?: return@mapNotNull null
            SubscriptionPlan(
                token = offer.offerToken,
                formattedPrice = recurring.formattedPrice,
                billingPeriod = recurring.billingPeriod,
                freeTrialPeriod = phases.firstOrNull { it.priceAmountMicros == 0L }?.billingPeriod,
            )
        }
    }

    override suspend fun purchase(activity: Activity, plan: SubscriptionPlan): PurchaseOutcome {
        val details = product
        if (details == null || !connect()) return PurchaseOutcome.FAILED
        val answer = CompletableDeferred<PurchaseOutcome>()
        pendingPurchase = answer
        val params = BillingFlowParams.newBuilder()
            .setProductDetailsParamsList(
                listOf(
                    BillingFlowParams.ProductDetailsParams.newBuilder()
                        .setProductDetails(details)
                        .setOfferToken(plan.token)
                        .build(),
                ),
            )
            .build()
        val launched = client.launchBillingFlow(activity, params)
        if (launched.responseCode != BillingClient.BillingResponseCode.OK) {
            pendingPurchase = null
            return if (launched.responseCode == BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED && refresh()) {
                PurchaseOutcome.PURCHASED
            } else {
                PurchaseOutcome.FAILED
            }
        }
        return answer.await()
    }

    override fun onPurchasesUpdated(result: BillingResult, purchases: MutableList<Purchase>?) {
        val pending = pendingPurchase
        pendingPurchase = null
        scope.launch {
            val code = result.responseCode
            val outcome = when {
                code == BillingClient.BillingResponseCode.OK -> {
                    apply(purchases.orEmpty())
                    if (purchases.orEmpty().any { it.purchaseState == Purchase.PurchaseState.PENDING }) PurchaseOutcome.PENDING else PurchaseOutcome.PURCHASED
                }
                code == BillingClient.BillingResponseCode.USER_CANCELED -> PurchaseOutcome.CANCELLED
                code == BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED -> if (refresh()) PurchaseOutcome.PURCHASED else PurchaseOutcome.FAILED
                else -> PurchaseOutcome.FAILED
            }
            pending?.complete(outcome)
        }
    }

    override suspend fun refresh(): Boolean {
        if (!connect()) return isActive
        val params = QueryPurchasesParams.newBuilder().setProductType(BillingClient.ProductType.SUBS).build()
        val result = client.queryPurchasesAsync(params)
        // A failed query says nothing about the subscription: keep the last answer.
        if (result.billingResult.responseCode == BillingClient.BillingResponseCode.OK) apply(result.purchasesList)
        return isActive
    }

    /** Google refunds a purchase not acknowledged within three days, so every purchase gets one. */
    private suspend fun apply(purchases: List<Purchase>) {
        val owned = purchases.filter { PRODUCT_ID in it.products && it.purchaseState == Purchase.PurchaseState.PURCHASED }
        owned.filterNot { it.isAcknowledged }.forEach { purchase ->
            client.acknowledgePurchase(AcknowledgePurchaseParams.newBuilder().setPurchaseToken(purchase.purchaseToken).build())
        }
        isActive = owned.isNotEmpty()
        preferences.putString(ACTIVE_KEY, if (isActive) "1" else null)
    }

    private companion object {
        /** The same id as on iOS. */
        const val PRODUCT_ID = "com.mesterra.tradersuite.pro"
        const val ACTIVE_KEY = "subscription.active"
    }
}
