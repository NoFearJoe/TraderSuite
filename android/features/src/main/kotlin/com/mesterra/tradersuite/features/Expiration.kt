package com.mesterra.tradersuite.features

import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.time.temporal.ChronoUnit

/** How close a tracked contract is to its last trading day. */
sealed interface ExpirationStatus {
    /** No expiration known yet (front contract not resolved). */
    data object Unknown : ExpirationStatus

    /** Comfortably far from expiry. */
    data class Active(val daysLeft: Int) : ExpirationStatus

    /** Within the warning window: time to consider rolling. */
    data class ExpiringSoon(val daysLeft: Int) : ExpirationStatus

    /** Last trading day has passed. */
    data object Expired : ExpirationStatus
}

/**
 * Pure expiration math. Dates compare in the exchange's zone (`ExchangeID.zone`), where its last
 * trading days are calendar days; the default fits MOEX `LASTTRADEDATE`.
 */
object ExpirationPolicy {
    /** Contracts within this many days of expiry are flagged "expiring soon". */
    const val SOON_THRESHOLD_DAYS = 5
    private val MOSCOW: ZoneId = ZoneId.of("Europe/Moscow")

    /** Whole calendar days from [now] to [expiration] (negative if already past). */
    fun daysLeft(now: Instant, expiration: Instant, zone: ZoneId = MOSCOW): Int =
        ChronoUnit.DAYS.between(now.atZone(zone).toLocalDate(), expiration.atZone(zone).toLocalDate()).toInt()

    fun status(
        expiration: Instant?,
        now: Instant,
        soonThreshold: Int = SOON_THRESHOLD_DAYS,
        zone: ZoneId = MOSCOW,
    ): ExpirationStatus {
        if (expiration == null) return ExpirationStatus.Unknown
        val days = daysLeft(now, expiration, zone)
        return when {
            days < 0 -> ExpirationStatus.Expired
            days <= soonThreshold -> ExpirationStatus.ExpiringSoon(days)
            else -> ExpirationStatus.Active(days)
        }
    }
}

/** A scheduled local reminder about an upcoming contract expiration. */
data class ExpirationNotification(
    val id: String,
    val family: String,
    val symbol: String,
    /** Days before the last trading day; the scheduler picks the copy from this. */
    val leadDays: Int,
    val fireDate: Instant,
)

/** Minimal description of a tracked contract for the notification builder. */
data class WatchlistExpiry(
    val family: String,
    val symbol: String,
    val expiration: Instant,
    /** The zone the expiration is a calendar day in (`ExchangeID.zone`). */
    val exchangeZone: ZoneId = ZoneId.of("Europe/Moscow"),
)

/** Pure builder that turns tracked contracts into reminder requests; deterministic given `now`. */
object ExpirationNotificationBuilder {
    val DEFAULT_LEAD_DAYS = listOf(5, 1, 0)

    /** Hour of day, in the user's local time zone, to fire reminders. */
    const val HOUR_OF_DAY = 9

    /**
     * Only fire dates strictly after [now] are emitted; one per (contract, lead day), with a stable
     * id so rescheduling replaces cleanly. The expiration is a last-trade *date* of the exchange, so
     * the trading day is read in its zone, and the reminder fires at [HOUR_OF_DAY] in [zone] on
     * (trade date − lead).
     */
    fun build(
        contracts: List<WatchlistExpiry>,
        now: Instant,
        leadDays: List<Int> = DEFAULT_LEAD_DAYS,
        zone: ZoneId = ZoneId.systemDefault(),
    ): List<ExpirationNotification> = contracts.flatMap { contract ->
        val tradeDay = contract.expiration.atZone(contract.exchangeZone).toLocalDate()
        leadDays.mapNotNull { lead ->
            val fire = tradeDay.minusDays(lead.toLong()).atTime(LocalTime.of(HOUR_OF_DAY, 0)).atZone(zone).toInstant()
            if (fire <= now) return@mapNotNull null
            ExpirationNotification("expiry-${contract.symbol}-L$lead", contract.family, contract.symbol, lead, fire)
        }
    }
}

/** The current system notification permission, as far as the app can act on it. */
enum class NotificationAuthorization { NOT_DETERMINED, AUTHORIZED, DENIED }

/** Seam over the system's notifications, so the watchlist flow runs in tests. */
interface NotificationScheduling {
    /** Ask for permission; returns whether notifications are now allowed. */
    suspend fun requestAuthorization(): Boolean

    /** Report the current permission without prompting the user. */
    suspend fun authorizationStatus(): NotificationAuthorization = NotificationAuthorization.NOT_DETERMINED

    /** Replace all previously-scheduled expiration reminders with [notifications]. */
    suspend fun replaceExpirationReminders(notifications: List<ExpirationNotification>)
}

/** Does nothing: for tests. */
object NoopNotificationScheduler : NotificationScheduling {
    override suspend fun requestAuthorization(): Boolean = false
    override suspend fun replaceExpirationReminders(notifications: List<ExpirationNotification>) = Unit
}
