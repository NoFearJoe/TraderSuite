package com.mesterra.tradersuite.features

import android.app.Activity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.test.core.app.ApplicationProvider
import androidx.work.ListenableWorker
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.testing.TestListenableWorkerBuilder
import androidx.work.testing.WorkManagerTestInitHelper
import androidx.work.workDataOf
import android.app.NotificationManager
import android.content.Context
import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest
import org.junit.Before
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.annotation.Config

private class FakeGateway(
    var available: List<SubscriptionPlan>? = listOf(MONTH, YEAR),
    var outcome: PurchaseOutcome = PurchaseOutcome.PURCHASED,
    var active: Boolean = false,
) : BillingGateway {
    var bought: SubscriptionPlan? = null
    override val manageSubscriptionUrl = "https://example.invalid"
    override suspend fun plans() = available
    override suspend fun purchase(activity: Activity, plan: SubscriptionPlan): PurchaseOutcome {
        bought = plan
        return outcome
    }

    override suspend fun refresh() = active
}

private val MONTH = SubscriptionPlan("m", "299 ₽", "P1M")
private val YEAR = SubscriptionPlan("y", "1 990 ₽", "P1Y", freeTrialPeriod = "P1W")

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class PaywallViewModelTest {
    private val activity: Activity get() = Robolectric.buildActivity(Activity::class.java).get()

    @Test
    fun plansLoadWithTheFirstSelected() = runTest {
        val model = PaywallViewModel(FakeGateway())
        assertTrue(model.isLoading)
        model.load()
        assertFalse(model.isLoading)
        assertFalse(model.isUnavailable)
        assertEquals(listOf(MONTH, YEAR), model.plans)
        assertEquals(MONTH, model.selectedPlan)
    }

    @Test
    fun noStoreOrNoPlansIsUnavailable() = runTest {
        val noStore = PaywallViewModel(FakeGateway(available = null))
        noStore.load()
        assertTrue(noStore.isUnavailable)
        val noPlans = PaywallViewModel(FakeGateway(available = emptyList()))
        noPlans.load()
        assertTrue(noPlans.isUnavailable)
    }

    @Test
    fun aPurchaseBuysTheSelectedPlan() = runTest {
        val gateway = FakeGateway()
        val model = PaywallViewModel(gateway)
        model.load()
        model.selectedPlan = YEAR
        assertTrue(model.subscribe(activity))
        assertEquals(YEAR, gateway.bought)
        assertFalse(model.isBusy)
        assertNull(model.message)
    }

    @Test
    fun onlyACompletedPurchaseCounts() = runTest {
        val gateway = FakeGateway()
        val model = PaywallViewModel(gateway)
        model.load()

        gateway.outcome = PurchaseOutcome.CANCELLED
        assertFalse(model.subscribe(activity))
        assertNull(model.message) // The user knows they cancelled.

        gateway.outcome = PurchaseOutcome.PENDING
        assertFalse(model.subscribe(activity))
        assertNotNull(model.message)

        gateway.outcome = PurchaseOutcome.FAILED
        assertFalse(model.subscribe(activity))
        assertNotNull(model.message)
    }

    @Test
    fun restoreReportsWhenThereIsNothing() = runTest {
        val gateway = FakeGateway()
        val model = PaywallViewModel(gateway)
        assertFalse(model.restore())
        assertNotNull(model.message)
        gateway.active = true
        assertTrue(model.restore())
        assertNull(model.message)
    }

    @Test
    fun trialDaysParseSimplePeriods() {
        assertEquals(7, trialDays("P1W"))
        assertEquals(3, trialDays("P3D"))
        assertEquals(14, trialDays("P2W"))
        assertNull(trialDays("P1M"))
    }

    @Test
    fun snapshotBackedStatusIsWhatScreensObserve() {
        var active by mutableStateOf(false)
        val status = SubscriptionStatus { active }
        assertFalse(status.isSubscribed())
        active = true
        assertTrue(status.isSubscribed())
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class RemindersTest {
    private val context: Context get() = ApplicationProvider.getApplicationContext()
    private val now = Instant.parse("2026-11-04T10:00:00Z")

    @Before
    fun setUp() {
        WorkManagerTestInitHelper.initializeTestWorkManager(context)
    }

    private fun reminder(id: String, lead: Int = 1) =
        ExpirationNotification(id, "Si", "SiZ6", lead, now.plusSeconds(3600))

    private fun scheduled() = WorkManager.getInstance(context).getWorkInfosByTag("expiry").get()
        .filter { it.state == WorkInfo.State.ENQUEUED }

    @Test
    fun replacingDropsThePreviousReminders() = runTest {
        val scheduler = AndroidNotificationScheduler(context, InMemoryKeyValueStore()) { now }
        scheduler.replaceExpirationReminders(listOf(reminder("a"), reminder("b")))
        assertEquals(2, scheduled().size)
        scheduler.replaceExpirationReminders(listOf(reminder("c")))
        assertEquals(1, scheduled().size)
        scheduler.replaceExpirationReminders(emptyList())
        assertTrue(scheduled().isEmpty())
    }

    @Test
    fun notAskedThenDenied() = runTest {
        val shadow = Shadows.shadowOf(ApplicationProvider.getApplicationContext<android.app.Application>())
        shadow.denyPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        val scheduler = AndroidNotificationScheduler(context, InMemoryKeyValueStore()) { now }
        assertEquals(NotificationAuthorization.NOT_DETERMINED, scheduler.authorizationStatus())

        var prompted = false
        scheduler.attachPermissionPrompt {
            prompted = true
            scheduler.onPermissionResult(false)
        }
        assertFalse(scheduler.requestAuthorization())
        assertTrue(prompted)
        assertEquals(NotificationAuthorization.DENIED, scheduler.authorizationStatus())
    }

    @Test
    fun grantedNeedsNoPrompt() = runTest {
        Shadows.shadowOf(ApplicationProvider.getApplicationContext<android.app.Application>())
            .grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        val scheduler = AndroidNotificationScheduler(context, InMemoryKeyValueStore()) { now }
        assertTrue(scheduler.requestAuthorization())
        assertEquals(NotificationAuthorization.AUTHORIZED, scheduler.authorizationStatus())
    }

    @Test
    fun copyFollowsTheLead() {
        assertTrue(reminderBody(context, "Si", "SiZ6", 0).startsWith("SiZ6 (Si): "))
        val today = reminderBody(context, "Si", "SiZ6", 0)
        val tomorrow = reminderBody(context, "Si", "SiZ6", 1)
        val days = reminderBody(context, "Si", "SiZ6", 5)
        assertEquals(3, setOf(today, tomorrow, days).size)
        assertTrue(days.contains("5"))
    }

    @Test
    fun theWorkerPostsTheReminder() = runTest {
        Shadows.shadowOf(ApplicationProvider.getApplicationContext<android.app.Application>())
            .grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        val worker = TestListenableWorkerBuilder<ExpirationReminderWorker>(context)
            .setInputData(
                workDataOf(
                    ExpirationReminderWorker.KEY_ID to "expiry-SiZ6-L1",
                    ExpirationReminderWorker.KEY_FAMILY to "Si",
                    ExpirationReminderWorker.KEY_SYMBOL to "SiZ6",
                    ExpirationReminderWorker.KEY_LEAD to 1,
                ),
            )
            .build()
        assertEquals(ListenableWorker.Result.success(), worker.doWork())
        val posted = Shadows.shadowOf(context.getSystemService(NotificationManager::class.java)).allNotifications
        assertEquals(1, posted.size)
    }
}

class WatchlistAuthorizationTest : DatabaseTest() {
    @Test
    fun theModelPassesPermissionThrough() = runTest {
        val noScheduler = WatchlistViewModel(com.mesterra.tradersuite.persistence.WatchlistStore(database), com.mesterra.tradersuite.exchange.ExchangeRegistry())
        assertEquals(NotificationAuthorization.NOT_DETERMINED, noScheduler.notificationAuthorizationStatus())
        assertFalse(noScheduler.requestNotificationAuthorization())
    }
}
