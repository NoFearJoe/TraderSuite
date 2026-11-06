package com.mesterra.tradersuite.features

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.CoroutineWorker
import androidx.work.Data
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.time.Duration
import java.time.Instant
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CompletableDeferred

/** The reminder's copy, resolved when it fires so it follows the language of that moment. */
internal fun reminderBody(context: Context, family: String, symbol: String, leadDays: Int): String {
    val tail = when (leadDays) {
        0 -> context.getString(R.string.notification_body_today)
        1 -> context.getString(R.string.notification_body_tomorrow)
        else -> context.getString(R.string.notification_body_days, leadDays)
    }
    return "$symbol ($family): $tail"
}

/**
 * Expiration reminders through WorkManager: they survive a reboot and need no exact-alarm permission.
 * Doze may delay one by a while, which is fine for "expires in N days". Android has no "not asked yet"
 * state, so that's remembered here; a refusal then reads as DENIED, as on iOS.
 */
class AndroidNotificationScheduler(
    context: Context,
    private val preferences: KeyValueStore,
    private val now: () -> Instant = Instant::now,
) : NotificationScheduling {
    private val context = context.applicationContext
    private var askForPermission: (() -> Unit)? = null
    private var pendingAnswer: CompletableDeferred<Boolean>? = null

    /** The activity registers how to show the system prompt; null when it goes away. */
    fun attachPermissionPrompt(prompt: (() -> Unit)?) {
        askForPermission = prompt
    }

    fun onPermissionResult(granted: Boolean) {
        pendingAnswer?.complete(granted)
        pendingAnswer = null
    }

    private val isGranted: Boolean
        get() {
            val granted = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
                ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
            return granted && NotificationManagerCompat.from(context).areNotificationsEnabled()
        }

    override suspend fun requestAuthorization(): Boolean {
        if (isGranted) return true
        val prompt = askForPermission
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || prompt == null) return false
        preferences.putString(ASKED_KEY, "1")
        val answer = CompletableDeferred<Boolean>()
        pendingAnswer = answer
        prompt()
        return answer.await()
    }

    override suspend fun authorizationStatus(): NotificationAuthorization = when {
        isGranted -> NotificationAuthorization.AUTHORIZED
        Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU -> NotificationAuthorization.DENIED
        preferences.getString(ASKED_KEY) == null -> NotificationAuthorization.NOT_DETERMINED
        else -> NotificationAuthorization.DENIED
    }

    override suspend fun replaceExpirationReminders(notifications: List<ExpirationNotification>) {
        val work = WorkManager.getInstance(context)
        work.cancelAllWorkByTag(TAG)
        val current = now()
        notifications.forEach { notification ->
            val request = OneTimeWorkRequestBuilder<ExpirationReminderWorker>()
                .addTag(TAG)
                .setInitialDelay(Duration.between(current, notification.fireDate).toMillis().coerceAtLeast(0), TimeUnit.MILLISECONDS)
                .setInputData(
                    Data.Builder()
                        .putString(ExpirationReminderWorker.KEY_ID, notification.id)
                        .putString(ExpirationReminderWorker.KEY_FAMILY, notification.family)
                        .putString(ExpirationReminderWorker.KEY_SYMBOL, notification.symbol)
                        .putInt(ExpirationReminderWorker.KEY_LEAD, notification.leadDays)
                        .build(),
                )
                .build()
            work.enqueue(request)
        }
    }

    private companion object {
        const val ASKED_KEY = "notifications.permissionAsked"
        const val TAG = "expiry"
    }
}

/** Posts one reminder; tapping it opens the app. */
class ExpirationReminderWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val manager = NotificationManagerCompat.from(applicationContext)
        // Permission may have been revoked since this was scheduled.
        if (!manager.areNotificationsEnabled()) return Result.success()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(applicationContext, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return Result.success()
        }
        val id = inputData.getString(KEY_ID) ?: return Result.success()
        val family = inputData.getString(KEY_FAMILY).orEmpty()
        val symbol = inputData.getString(KEY_SYMBOL).orEmpty()
        val lead = inputData.getInt(KEY_LEAD, 0)

        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, applicationContext.getString(R.string.notification_title), NotificationManager.IMPORTANCE_DEFAULT),
        )
        val body = reminderBody(applicationContext, family, symbol, lead)
        val open = applicationContext.packageManager.getLaunchIntentForPackage(applicationContext.packageName)
            ?.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP)
            ?.let { PendingIntent.getActivity(applicationContext, id.hashCode(), it, PendingIntent.FLAG_IMMUTABLE) }
        val notification = NotificationCompat.Builder(applicationContext, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(applicationContext.getString(R.string.notification_title))
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setContentIntent(open)
            .setAutoCancel(true)
            .build()
        manager.notify(id, 0, notification)
        return Result.success()
    }

    companion object {
        const val KEY_ID = "id"
        const val KEY_FAMILY = "family"
        const val KEY_SYMBOL = "symbol"
        const val KEY_LEAD = "lead"
        private const val CHANNEL = "expirations"
    }
}
