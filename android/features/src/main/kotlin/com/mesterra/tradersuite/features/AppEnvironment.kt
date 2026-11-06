package com.mesterra.tradersuite.features

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.core.content.edit
import com.mesterra.tradersuite.core.ContractSpec
import com.mesterra.tradersuite.exchange.CMEAdapter
import com.mesterra.tradersuite.exchange.EurexAdapter
import com.mesterra.tradersuite.exchange.ExchangeAdapter
import com.mesterra.tradersuite.exchange.ExchangeError
import com.mesterra.tradersuite.exchange.ExchangeID
import com.mesterra.tradersuite.exchange.ExchangeRegistry
import com.mesterra.tradersuite.exchange.MoexAdapter
import com.mesterra.tradersuite.exchange.SGXAdapter
import com.mesterra.tradersuite.persistence.BondStore
import com.mesterra.tradersuite.persistence.BondStrategyStore
import com.mesterra.tradersuite.persistence.OptionStrategyStore
import com.mesterra.tradersuite.persistence.CalcDraftStore
import com.mesterra.tradersuite.persistence.DepositAssetClass
import com.mesterra.tradersuite.persistence.DepositEntity
import com.mesterra.tradersuite.persistence.DepositStore
import com.mesterra.tradersuite.persistence.LadderStore
import com.mesterra.tradersuite.persistence.PortfolioStore
import com.mesterra.tradersuite.persistence.SpecCache
import com.mesterra.tradersuite.persistence.TradeJournalStore
import com.mesterra.tradersuite.persistence.TraderSuiteDatabase
import com.mesterra.tradersuite.persistence.WatchlistStore
import java.time.Duration
import java.time.Instant
import java.util.Locale
import java.util.UUID

/** Small persistent settings, behind a seam so tests don't touch the device. */
interface KeyValueStore {
    fun getString(key: String): String?
    fun putString(key: String, value: String?)
}

class SharedPreferencesStore(context: Context) : KeyValueStore {
    private val preferences = context.getSharedPreferences("tradersuite", Context.MODE_PRIVATE)

    override fun getString(key: String): String? = preferences.getString(key, null)

    override fun putString(key: String, value: String?) = preferences.edit { putString(key, value) }
}

class InMemoryKeyValueStore : KeyValueStore {
    private val values = HashMap<String, String>()

    override fun getString(key: String): String? = values[key]

    override fun putString(key: String, value: String?) {
        if (value == null) values.remove(key) else values[key] = value
    }
}

/** Top-level tabs: one per asset class plus Settings, which comes LAST. */
enum class AppTab(val rawValue: String) {
    FUTURES("futures"),
    BONDS("bonds"),
    OPTIONS("options"),
    SETTINGS("settings"),
}

/** Which top-level tab is selected. Persisted, so the app reopens on the last-used tab. */
class Router(private val preferences: KeyValueStore) {
    private var selected by mutableStateOf(
        AppTab.entries.firstOrNull { it.rawValue == preferences.getString(TAB_KEY) } ?: AppTab.FUTURES,
    )

    var selectedTab: AppTab
        get() = selected
        set(value) {
            selected = value
            preferences.putString(TAB_KEY, value.rawValue)
        }

    companion object {
        const val TAB_KEY = "app.selectedTab"
    }
}

/**
 * Whether paid features are unlocked. Read during composition, so an implementation backed by snapshot
 * state updates the UI the moment a purchase lands. The RuStore build always says yes.
 */
fun interface SubscriptionStatus {
    fun isSubscribed(): Boolean
}

/** Free-tier caps for non-subscribers. */
object SubscriptionLimit {
    const val DEPOSITS_PER_EXCHANGE = 1

    /** Bond portfolios per exchange: creation AND duplication count against it. */
    const val BOND_PORTFOLIOS = 1
}

/**
 * Bridges the on-device [SpecCache] with live exchange adapters: callers get a cached value when
 * fresh, a network fetch when not, and the last-known cached value when offline.
 */
class SpecProvider(private val cache: SpecCache, private val registry: ExchangeRegistry) {

    sealed class ProviderError(message: String) : Exception(message) {
        /** No adapter is registered for the requested exchange. */
        data class NoAdapter(val exchange: ExchangeID) : ProviderError("no adapter for $exchange")

        /** The network fetch failed and no cached value exists to fall back on. */
        data class Unavailable(val symbol: String, val underlying: String) : ProviderError("$symbol: $underlying")
    }

    suspend fun spec(
        symbol: String,
        exchange: ExchangeID,
        maxAge: Duration = SpecCache.DEFAULT_MAX_AGE,
        now: Instant = Instant.now(),
    ): ContractSpec {
        val raw = exchange.rawValue
        cache.freshSpec(symbol, raw, maxAge, now)?.let { return it }
        val adapter: ExchangeAdapter = registry.adapter(exchange)
            ?: cache.entity(symbol, raw)?.let { return it.asContractSpec() }
            ?: throw ProviderError.NoAdapter(exchange)
        return try {
            adapter.fetchSpec(symbol).also { cache.upsert(it, raw, now = now) }
        } catch (e: ExchangeError) {
            cache.entity(symbol, raw)?.asContractSpec() ?: throw ProviderError.Unavailable(symbol, e.toString())
        }
    }

    /** Force a refresh, bypassing cache freshness. Still falls back to a cached value when offline. */
    suspend fun refreshSpec(symbol: String, exchange: ExchangeID, now: Instant = Instant.now()): ContractSpec =
        spec(symbol, exchange, Duration.ofSeconds(-1), now)
}

/**
 * Composition root shared across screens: the stores, the cache-first [SpecProvider], the exchange
 * registry, and the persisted selection (exchange + per-exchange active deposit).
 */
class AppEnvironment(
    database: TraderSuiteDatabase,
    val registry: ExchangeRegistry,
    val preferences: KeyValueStore,
    val scheduler: NotificationScheduling = NoopNotificationScheduler,
    val subscriptions: SubscriptionStatus = SubscriptionStatus { false },
    /** The store selling the subscription; null where nothing is sold (RuStore, tests). */
    val billing: BillingGateway? = null,
    /** This build's listing, for "share" and "rate". */
    val storeUrl: String = "",
    val appVersion: String = "",
    val analytics: AnalyticsReporting = NoopAnalytics,
    /** The seeded store-screenshot environment ([ScreenshotDemo]): screens skip auto-focus, so no keyboard. */
    val isDemo: Boolean = false,
    deviceRegion: String = Locale.getDefault().country,
) {
    val deposits = DepositStore(database)
    val watchlist = WatchlistStore(database)
    val calcDrafts = CalcDraftStore(database)
    val trades = TradeJournalStore(database)
    val specCache = SpecCache(database)
    val bonds = BondStore(database)
    val portfolios = PortfolioStore(database)
    val ladders = LadderStore(database)
    val bondStrategies = BondStrategyStore(database)
    val optionStrategies = OptionStrategyStore(database)
    val specProvider = SpecProvider(specCache, registry)
    val router = Router(preferences)

    /** Exchanges this device offers, in the order switchers list them. */
    val availableExchanges: List<ExchangeID> =
        ExchangeID.entries.filter { it in registry.registeredExchanges }

    private var exchangeState by mutableStateOf(
        // A saved exchange the device may no longer use falls back to the region default.
        ExchangeID.fromRawValue(preferences.getString(EXCHANGE_KEY).orEmpty())?.takeIf { it in availableExchanges }
            ?: ExchangeAvailabilityPolicy.defaultExchange(deviceRegion).takeIf { it in availableExchanges }
            ?: availableExchanges.firstOrNull()
            ?: ExchangeID.CME,
    )

    /** The exchange the futures tab shows. Changing it restores that exchange's last deposit. */
    var selectedExchange: ExchangeID
        get() = exchangeState
        set(value) {
            exchangeState = value
            preferences.putString(EXCHANGE_KEY, value.rawValue)
        }

    /** The deposit last selected for calculations on one exchange. Futures-scoped. */
    fun selectedDepositID(exchange: ExchangeID): UUID? =
        preferences.getString(depositKey(exchange))?.let { runCatching { UUID.fromString(it) }.getOrNull() }

    fun setSelectedDepositID(exchange: ExchangeID, id: UUID?) =
        preferences.putString(depositKey(exchange), id?.toString())

    /** An exchange's futures money. */
    suspend fun futuresDeposits(exchange: ExchangeID): List<DepositEntity> =
        deposits.deposits(exchange.rawValue, DepositAssetClass.FUTURES)

    private fun depositKey(exchange: ExchangeID) = "app.selectedDepositID.${exchange.rawValue}"

    companion object {
        private const val EXCHANGE_KEY = "app.selectedExchange"

        /** CME + Eurex + SGX everywhere, plus MOEX only where the policy allows it. */
        fun makeDefaultRegistry(
            region: String = Locale.getDefault().country,
            language: String? = Locale.getDefault().toLanguageTag(),
        ): ExchangeRegistry {
            val adapters = buildList {
                if (ExchangeAvailabilityPolicy.isMoexAvailable(region, language)) add(MoexAdapter())
                add(CMEAdapter())
                add(EurexAdapter())
                add(SGXAdapter())
            }
            return ExchangeRegistry(adapters)
        }
    }
}

val LocalAppEnvironment = staticCompositionLocalOf<AppEnvironment> { error("AppEnvironment is not provided") }
