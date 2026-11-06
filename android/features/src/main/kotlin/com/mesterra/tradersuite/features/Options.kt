package com.mesterra.tradersuite.features

import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import com.mesterra.tradersuite.core.CalculationError
import com.mesterra.tradersuite.core.PositionSizeResult
import com.mesterra.tradersuite.core.TradeDirection
import com.mesterra.tradersuite.core.options.Black76
import com.mesterra.tradersuite.core.options.ImpliedVolatility
import com.mesterra.tradersuite.core.options.OptionGreeks
import com.mesterra.tradersuite.core.options.OptionLeg
import com.mesterra.tradersuite.core.options.OptionPayoff
import com.mesterra.tradersuite.core.options.OptionPositionSizing
import com.mesterra.tradersuite.core.options.OptionScenario
import com.mesterra.tradersuite.core.options.OptionType
import com.mesterra.tradersuite.core.options.PayoffBound
import com.mesterra.tradersuite.core.options.PayoffPoint
import com.mesterra.tradersuite.core.over
import com.mesterra.tradersuite.core.toDecimal
import com.mesterra.tradersuite.exchange.ExchangeError
import com.mesterra.tradersuite.exchange.ExchangeID
import com.mesterra.tradersuite.exchange.ExchangeRegistry
import com.mesterra.tradersuite.exchange.OptionChainProviding
import com.mesterra.tradersuite.exchange.OptionSummary
import com.mesterra.tradersuite.exchange.OptionUnderlying
import com.mesterra.tradersuite.persistence.CalcDraftStore
import com.mesterra.tradersuite.persistence.OptionStrategyEntity
import com.mesterra.tradersuite.persistence.OptionStrategyStore
import java.math.BigDecimal
import java.time.Instant
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import java.util.TreeMap
import java.util.UUID
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.encodeToString

private val HUNDRED = BigDecimal(100)
private val DAYS_PER_YEAR = BigDecimal(365)

/**
 * Which market the tab opens on for a first-time visitor: Russia keeps MOEX, everyone else starts on
 * the US board, the only other market with options. Regions with no home options market also get a
 * one-time "not supported yet" notice.
 */
object OptionsRegionPolicy {
    fun defaultExchange(region: String): ExchangeID = if (region == "RU") ExchangeID.MOEX else ExchangeID.CME

    fun showsUnsupportedRegionNotice(region: String): Boolean = region != "RU" && region != "US"
}

/** The feed's index symbols carry a "_" prefix ("_SPX"): strip it wherever the code is user-visible. */
fun displayCode(family: String): String = family.removePrefix("_")

/**
 * Whole days until an option's expiration, read in its exchange's zone. NOT always Moscow: a Cboe
 * expiration is the New York close, which in winter is already the next day in Moscow.
 */
internal fun daysBetween(now: Instant, expiration: Instant, zone: ZoneId): Int =
    ChronoUnit.DAYS.between(now.atZone(zone).toLocalDate(), expiration.atZone(zone).toLocalDate()).toInt()

/** Shared three-state outcome of an on-screen calculation. */
sealed interface OptionOutcome<out T> {
    data object Empty : OptionOutcome<Nothing>
    data class Invalid(val message: UiText) : OptionOutcome<Nothing>
    data class Value<T>(val value: T) : OptionOutcome<T>
}

/**
 * The board: the exchange's underlyings plus per-underlying chains, loaded on demand and cached for
 * the session. MOEX can only fetch its whole board at once (the ADAPTER caches it, so slices stay
 * cheap); Cboe lists a curated set and serves one heavy chain per fetch.
 */
class OptionsViewModel(private val registry: ExchangeRegistry) : ViewModel() {
    var underlyings by mutableStateOf(emptyList<OptionUnderlying>())
        private set
    var isLoading by mutableStateOf(false)
        private set
    var errorMessage by mutableStateOf<UiText?>(null)
        private set

    private val chains = HashMap<String, List<OptionSummary>>()
    private var loadedExchange: ExchangeID? = null

    /** Bumped on every load, so a slow fetch can't overwrite the board after a switch. */
    private var loadGeneration = 0

    /** Fetch the underlyings if not loaded yet (or [force] a refresh). */
    suspend fun load(exchange: ExchangeID, force: Boolean = false) {
        if (loadedExchange == exchange && underlyings.isNotEmpty() && !force) return
        loadGeneration += 1
        val generation = loadGeneration
        // Another market's board is meaningless here. A same-exchange refresh keeps the list on screen.
        if (loadedExchange != exchange) {
            underlyings = emptyList()
            chains.clear()
            loadedExchange = null
        }
        isLoading = true
        errorMessage = null
        try {
            val provider = registry.optionChainProvider(exchange)
            if (provider == null) {
                errorMessage = UiText(R.string.options_error_unsupported)
                return
            }
            val fetched = try {
                provider.fetchOptionUnderlyings()
            } catch (_: ExchangeError) {
                if (generation == loadGeneration) errorMessage = UiText(R.string.options_error_load)
                return
            }
            if (generation != loadGeneration) return
            underlyings = fetched
            chains.clear()
            loadedExchange = exchange
        } finally {
            if (generation == loadGeneration) isLoading = false
        }
    }

    /** Underlyings matching a query: by code, feed name or the friendly name [friendlyName] gives. */
    fun families(query: String, friendlyName: (String) -> String = { it }): List<OptionUnderlying> {
        val trimmed = query.trim()
        if (trimmed.isEmpty()) return underlyings
        return underlyings.filter {
            it.family.contains(trimmed, ignoreCase = true) ||
                it.displayName.contains(trimmed, ignoreCase = true) ||
                friendlyName(it.family).contains(trimmed, ignoreCase = true)
        }
    }

    fun cachedChain(family: String): List<OptionSummary>? = chains[family]

    /** Cache-first chain load for one underlying. */
    suspend fun loadChain(family: String, exchange: ExchangeID): List<OptionSummary> {
        chains[family]?.let { return it }
        val provider = registry.optionChainProvider(exchange)
        if (provider == null) {
            errorMessage = UiText(R.string.options_error_unsupported)
            return emptyList()
        }
        return try {
            val chain = provider.fetchOptionChain(family)
            // A slow chain must not leak into another exchange's session.
            if (loadedExchange == exchange) chains[family] = chain
            chain
        } catch (_: ExchangeError) {
            errorMessage = UiText(R.string.options_error_load)
            emptyList()
        }
    }
}

/** One strike of a series: its call and/or put. */
data class StrikeRow(val strike: BigDecimal, val call: OptionSummary?, val put: OptionSummary?)

/** Ascending, paired call | put. A TreeMap: BigDecimal's equals would split 90000 from 90000.0. */
internal fun strikeRows(options: List<OptionSummary>): List<StrikeRow> {
    val byStrike = TreeMap<BigDecimal, MutableList<OptionSummary>>()
    options.forEach { byStrike.getOrPut(it.strike) { mutableListOf() }.add(it) }
    return byStrike.map { (strike, group) ->
        StrikeRow(strike, group.firstOrNull { it.type == OptionType.CALL }, group.firstOrNull { it.type == OptionType.PUT })
    }
}

private fun nearestStrike(rows: List<StrikeRow>, futures: BigDecimal): StrikeRow? =
    rows.minByOrNull { (it.strike - futures).abs() }

/** Fills an empty price field with the underlying's quote: manual input always wins. Errors stay silent. */
private suspend fun fetchQuoteText(provider: OptionChainProviding, symbol: String): String? =
    try {
        provider.fetchUnderlyingPrice(symbol)?.takeIf { it.signum() > 0 }?.plainText()
    } catch (_: ExchangeError) {
        null
    }

/** One family's chain: pick a series, see its strikes, type the price to highlight the central strike. */
class OptionChainViewModel(
    val family: String,
    val exchange: ExchangeID,
    private val chain: List<OptionSummary>,
    now: Instant = Instant.now(),
) : ViewModel() {
    /** Distinct expirations, soonest first. */
    val expirations: List<Instant> = chain.mapNotNull { it.expiration }.distinct().sorted()

    /** The nearest series that has not expired yet. */
    var selectedExpiration by mutableStateOf(expirations.firstOrNull { it >= now } ?: expirations.lastOrNull())
    var futuresPriceText by mutableStateOf("")

    /** The quote [autoFillFuturesPrice] wrote, to tell it from a typed price. */
    private var autofilledPrice: String? = null

    /** The price only if typed: a quote must not travel to the card and end up in a draft, going stale. */
    val typedFuturesPriceText: String get() = if (futuresPriceText == autofilledPrice) "" else futuresPriceText

    // Grouped once: a Cboe chain is 30k rows, and the screen reads this on every keystroke.
    private val rowsBySeries: Map<Instant, List<StrikeRow>> by lazy {
        chain.filter { it.expiration != null }.groupBy { it.expiration!! }.mapValues { strikeRows(it.value) }
    }

    val rows: List<StrikeRow> get() = selectedExpiration?.let { rowsBySeries[it] }.orEmpty()

    /** The contract the selected series is written on (all its options share it). */
    val underlyingSymbol: String?
        get() = selectedExpiration?.let { series -> chain.firstOrNull { it.expiration == series }?.underlyingSymbol }

    /** The strike nearest to the typed price: the chain's center. */
    val atmStrike: BigDecimal?
        get() {
            val futures = parseDecimal(futuresPriceText)?.takeIf { it.signum() > 0 } ?: return null
            return nearestStrike(rows, futures)?.strike
        }

    suspend fun autoFillFuturesPrice(provider: OptionChainProviding) {
        if (futuresPriceText.isNotBlank()) return
        val symbol = underlyingSymbol ?: return
        val quote = fetchQuoteText(provider, symbol) ?: return
        // Re-check after the fetch: the user may have started typing.
        if (futuresPriceText.isBlank()) {
            futuresPriceText = quote
            autofilledPrice = quote
        }
    }
}

/** A snapshot of the option card's input fields, persisted between visits. */
@Serializable
data class OptionCalcDraft(
    val isLong: Boolean = true,
    val futuresPriceText: String = "",
    val premiumText: String = "",
    val stopPremiumText: String = "",
    val riskPreset: String? = "1",
    val customRiskText: String = "",
    val whatIfFuturesText: String = "",
    val whatIfVolText: String = "",
    val whatIfDaysText: String = "",
) {
    /** Nothing worth restoring: every price field is blank. */
    val isEmpty: Boolean
        get() = listOf(futuresPriceText, premiumText, stopPremiumText, whatIfFuturesText, whatIfVolText, whatIfDaysText)
            .all { it.isBlank() }
}

/** The option travels with the route: a chain can be too big to look it up in again. */
@Serializable
data class OptionCardInput(
    val symbol: String,
    val displayName: String,
    val isCall: Boolean,
    @Serializable(DecimalAsText::class) val strike: BigDecimal,
    val underlyingSymbol: String,
    val underlyingFamily: String,
    @Serializable(InstantAsMillis::class) val expiration: Instant? = null,
    @Serializable(DecimalAsText::class) val minStep: BigDecimal,
    @Serializable(DecimalAsText::class) val stepPrice: BigDecimal,
    @Serializable(DecimalAsText::class) val marginBuy: BigDecimal? = null,
    @Serializable(DecimalAsText::class) val marginSell: BigDecimal? = null,
    @Serializable(DecimalAsText::class) val exchangeFeePerSide: BigDecimal,
    @Serializable(DecimalAsText::class) val exerciseFee: BigDecimal,
    @Serializable(DecimalAsText::class) val referencePremium: BigDecimal? = null,
    /** The price typed on the chain, carried over. */
    val futuresPriceText: String = "",
) {
    fun toSummary() = OptionSummary(
        symbol, displayName, if (isCall) OptionType.CALL else OptionType.PUT, strike, underlyingSymbol, underlyingFamily,
        expiration, minStep, stepPrice, marginBuy, marginSell, exchangeFeePerSide, exerciseFee, referencePremium,
    )

    companion object {
        fun of(option: OptionSummary, futuresPriceText: String = "") = OptionCardInput(
            option.symbol, option.displayName, option.type == OptionType.CALL, option.strike, option.underlyingSymbol,
            option.underlyingFamily, option.expiration, option.minStep, option.stepPrice, option.marginBuy, option.marginSell,
            option.exchangeFeePerSide, option.exerciseFee, option.referencePremium, futuresPriceText,
        )
    }
}

/**
 * The option card. The user types the underlying's price and the premium (both in points) and gets
 * implied volatility, greeks, the breakeven, a what-if before expiration and risk-based sizing.
 * Premiums and strikes are in points, 1 point = stepPrice / minStep of money; commissions and margins
 * come from the exchange in money already.
 */
class OptionCardViewModel(
    val option: OptionSummary,
    val exchange: ExchangeID,
    private val drafts: CalcDraftStore? = null,
    private val now: () -> Instant = Instant::now,
) : ViewModel() {
    var futuresPriceText by mutableStateOf("")
    var premiumText by mutableStateOf("")
    var direction by mutableStateOf(TradeDirection.LONG)

    /** Short sizing only: close if the premium rises to this level (points). */
    var stopPremiumText by mutableStateOf("")
    var riskChoice by mutableStateOf(RiskChoice.DEFAULT)
    var customRiskText by mutableStateOf("")
    var whatIfFuturesText by mutableStateOf("")
    var whatIfVolText by mutableStateOf("")
    var whatIfDaysText by mutableStateOf("")

    private var isLoaded = false

    /** The quote autofill wrote. Not drafted: restored later, it would be stale and still "win" over a new one. */
    private var autofilledFuturesPrice: String? = null

    /** Whole days until the last trade date; null when the exchange gave none. */
    val daysToExpiry: Int? get() = option.expiration?.let { daysBetween(now(), it, exchange.zone) }

    val isExpired: Boolean get() = (daysToExpiry ?: 0) < 0

    /** Money value of one point. Null on a broken spec. */
    val pointValue: BigDecimal?
        get() = if (option.minStep.signum() > 0 && option.stepPrice.signum() > 0) option.stepPrice over option.minStep else null

    /** Effective risk as a whole percent, null if unset or invalid. */
    val riskWholePercent: BigDecimal?
        get() = when (val choice = riskChoice) {
            is RiskChoice.Preset -> choice.percent
            RiskChoice.Custom -> parseDecimal(customRiskText)
        }

    /** Restores the draft; a price typed on the chain wins over the drafted one. Runs once. */
    suspend fun load(prefilledFuturesPrice: String = "") {
        if (isLoaded) return
        drafts?.draft(exchange.rawValue, option.symbol, CalcKind.OPTION.rawValue)?.let { entity ->
            try {
                apply(DraftJson.decodeFromString<OptionCalcDraft>(entity.payload))
            } catch (_: SerializationException) {
                // A corrupt draft is just no draft.
            }
        }
        if (prefilledFuturesPrice.isNotBlank()) futuresPriceText = prefilledFuturesPrice.trim()
        isLoaded = true
    }

    suspend fun autoFillFuturesPrice(provider: OptionChainProviding) {
        if (futuresPriceText.isNotBlank()) return
        val quote = fetchQuoteText(provider, option.underlyingSymbol) ?: return
        if (futuresPriceText.isBlank()) {
            futuresPriceText = quote
            autofilledFuturesPrice = quote
        }
    }

    data class ModelOutput(
        /** As a fraction (0.25 = 25%). */
        val impliedVol: BigDecimal,
        val greeks: OptionGreeks,
        /** Where the position breaks even at expiration. */
        val breakeven: BigDecimal,
        val premiumMoney: BigDecimal,
    )

    val analysis: OptionOutcome<ModelOutput>
        get() {
            val futures = parseDecimal(futuresPriceText)?.takeIf { it.signum() > 0 } ?: return OptionOutcome.Empty
            val premium = parseDecimal(premiumText)?.takeIf { it.signum() > 0 } ?: return OptionOutcome.Empty
            val point = pointValue ?: return OptionOutcome.Invalid(UiText(R.string.error_invalid_contract_params))
            val days = daysToExpiry?.takeIf { it > 0 } ?: return OptionOutcome.Invalid(UiText(R.string.option_error_expired))
            val years = days.toDecimal() over DAYS_PER_YEAR
            return try {
                val vol = ImpliedVolatility.solve(option.type, futures, option.strike, years, optionPrice = premium)
                val greeks = Black76.greeks(option.type, futures, option.strike, years, vol)
                val breakeven = if (option.type == OptionType.CALL) option.strike + premium else option.strike - premium
                OptionOutcome.Value(ModelOutput(vol, greeks, breakeven, premium * point))
            } catch (_: CalculationError.NoSolution) {
                OptionOutcome.Invalid(UiText(R.string.option_error_premium_bounds))
            } catch (_: CalculationError) {
                OptionOutcome.Invalid(UiText(R.string.error_calculation_failed))
            }
        }

    data class WhatIfOutput(
        val profitPoints: BigDecimal,
        val profitMoney: BigDecimal,
        /** Days left at the scenario moment; 0 = the expiration payoff. */
        val remainingDays: Int,
    )

    /** P/L of one contract if the price moves to the target, days pass and vol changes (default: solved IV). */
    val whatIf: OptionOutcome<WhatIfOutput>
        get() {
            val output = (analysis as? OptionOutcome.Value)?.value ?: return OptionOutcome.Empty
            val target = parseDecimal(whatIfFuturesText)?.takeIf { it.signum() > 0 } ?: return OptionOutcome.Empty
            val premium = parseDecimal(premiumText) ?: return OptionOutcome.Empty
            val point = pointValue ?: return OptionOutcome.Empty
            val days = daysToExpiry ?: return OptionOutcome.Empty

            val vol = if (whatIfVolText.isBlank()) {
                output.impliedVol
            } else {
                val typed = parseDecimal(whatIfVolText)?.takeIf { it.signum() > 0 }
                    ?: return OptionOutcome.Invalid(UiText(R.string.option_error_whatif_vol))
                typed over HUNDRED
            }
            val elapsed = (if (whatIfDaysText.isBlank()) 0 else whatIfDaysText.trim().toIntOrNull())?.takeIf { it >= 0 }
                ?: return OptionOutcome.Invalid(UiText(R.string.option_error_whatif_days))
            val remaining = maxOf(0, days - elapsed)
            val leg = OptionLeg(OptionLeg.Kind.Option(option.type, option.strike), direction, premium, 1)
            return try {
                val points = OptionScenario.profit(listOf(leg), target, remaining.toDecimal() over DAYS_PER_YEAR, vol)
                OptionOutcome.Value(WhatIfOutput(points, points * point, remaining))
            } catch (_: CalculationError) {
                OptionOutcome.Invalid(UiText(R.string.error_calculation_failed))
            }
        }

    data class SizingOutput(
        val result: PositionSizeResult,
        /** Total initial margin for the recommended contracts. */
        val totalMargin: BigDecimal,
    )

    /** Long: the whole premium is at risk. Short: risk to the premium stop; the seller's margin is required. */
    fun sizing(depositBalance: BigDecimal?): OptionOutcome<SizingOutput> {
        val output = (analysis as? OptionOutcome.Value)?.value ?: return OptionOutcome.Empty
        val point = pointValue ?: return OptionOutcome.Empty
        if (depositBalance == null) return OptionOutcome.Invalid(UiText(R.string.error_select_deposit))
        val whole = riskWholePercent?.takeIf { it.signum() > 0 } ?: return OptionOutcome.Invalid(UiText(R.string.error_enter_risk))
        val risk = whole over HUNDRED
        // Round trip: open + close. The sizing models closing the position, not exercising it.
        val commission = option.exchangeFeePerSide * BigDecimal(2)
        return try {
            when (direction) {
                TradeDirection.LONG -> {
                    val margin = option.marginBuy ?: BigDecimal.ZERO
                    val result = OptionPositionSizing.long(depositBalance, risk, output.premiumMoney, commission, margin)
                    val perContract = if (margin.signum() > 0) margin else output.premiumMoney
                    OptionOutcome.Value(SizingOutput(result, result.recommendedLots.toDecimal() * perContract))
                }
                TradeDirection.SHORT -> {
                    val margin = option.marginSell?.takeIf { it.signum() > 0 }
                        ?: return OptionOutcome.Invalid(UiText(R.string.option_error_no_sell_margin))
                    val stop = parseDecimal(stopPremiumText)?.takeIf { it.signum() > 0 }
                        ?: return OptionOutcome.Invalid(UiText(R.string.option_error_enter_stop))
                    val result = OptionPositionSizing.short(depositBalance, risk, output.premiumMoney, stop * point, commission, margin)
                    OptionOutcome.Value(SizingOutput(result, result.recommendedLots.toDecimal() * margin))
                }
            }
        } catch (_: CalculationError.StopOnWrongSide) {
            OptionOutcome.Invalid(UiText(R.string.option_error_stop_above))
        } catch (_: CalculationError.NonPositiveDeposit) {
            OptionOutcome.Invalid(UiText(R.string.error_deposit_balance_positive))
        } catch (_: CalculationError) {
            OptionOutcome.Invalid(UiText(R.string.error_calculation_failed))
        }
    }

    val draft: OptionCalcDraft
        get() = OptionCalcDraft(
            direction == TradeDirection.LONG,
            if (futuresPriceText == autofilledFuturesPrice) "" else futuresPriceText,
            premiumText, stopPremiumText, riskChoice.toDraft(),
            customRiskText, whatIfFuturesText, whatIfVolText, whatIfDaysText,
        )

    fun apply(draft: OptionCalcDraft, keepingFuturesPrice: Boolean = false) {
        direction = if (draft.isLong) TradeDirection.LONG else TradeDirection.SHORT
        if (!keepingFuturesPrice) futuresPriceText = draft.futuresPriceText
        premiumText = draft.premiumText
        stopPremiumText = draft.stopPremiumText
        riskChoice = riskFromDraft(draft.riskPreset)
        customRiskText = draft.customRiskText
        whatIfFuturesText = draft.whatIfFuturesText
        whatIfVolText = draft.whatIfVolText
        whatIfDaysText = draft.whatIfDaysText
    }

    /** Saves the inputs; never before [load], which would overwrite the draft with blanks. */
    suspend fun persistDraft() {
        val store = drafts ?: return
        if (!isLoaded) return
        val current = draft
        if (current.isEmpty) {
            store.delete(exchange.rawValue, option.symbol, CalcKind.OPTION.rawValue)
        } else {
            store.save(exchange.rawValue, option.symbol, CalcKind.OPTION.rawValue, DraftJson.encodeToString(current))
        }
    }
}

/** One leg of a saved strategy. Numbers are strings: they double as the editor's input drafts. */
@Serializable
data class StrategyLeg(
    val id: String = UUID.randomUUID().toString(),
    val kind: Kind,
    /** True = bought, false = sold. */
    val isLong: Boolean = true,
    /** In points; empty for underlying legs. */
    val strikeText: String = "",
    /** In points, typed by the user; for underlying legs the entry price. */
    val premiumText: String = "",
    val quantity: Int = 1,
    /** The exchange's option id when the leg was picked from the chain. */
    val symbol: String? = null,
) {
    @Serializable
    enum class Kind {
        @SerialName("call") CALL,
        @SerialName("put") PUT,

        /** The underlying itself at an entry price (covered strategies). */
        @SerialName("underlying") UNDERLYING,
    }

    /** The engine's leg, or null while the strike/premium/entry is not filled in. */
    val coreLeg: OptionLeg?
        get() {
            if (quantity <= 0) return null
            val side = if (isLong) TradeDirection.LONG else TradeDirection.SHORT
            val price = parseDecimal(premiumText)?.takeIf { it.signum() > 0 } ?: return null
            return when (kind) {
                Kind.UNDERLYING -> OptionLeg(OptionLeg.Kind.Underlying(price), side, BigDecimal.ZERO, quantity)
                Kind.CALL, Kind.PUT -> {
                    val strike = parseDecimal(strikeText)?.takeIf { it.signum() > 0 } ?: return null
                    val type = if (kind == Kind.CALL) OptionType.CALL else OptionType.PUT
                    OptionLeg(OptionLeg.Kind.Option(type, strike), side, price, quantity)
                }
            }
        }
}

/** The feature-owned JSON in `OptionStrategyEntity.legsJSON`. */
@Serializable
data class StrategyPayload(
    val legs: List<StrategyLeg> = emptyList(),
    /** The series every option leg sits on: the payoff needs a common expiry (no calendar spreads). */
    @Serializable(InstantAsMillis::class) val expiration: Instant? = null,
    /** Money per point, snapshotted from the first picked leg so readouts work offline. */
    val pointValueText: String? = null,
    val futuresPriceText: String = "",
    val whatIfFuturesText: String = "",
    val whatIfVolText: String = "",
    val whatIfDaysText: String = "",
)

/** An empty or corrupt blob is a blank payload. */
fun OptionStrategyEntity.decodedPayload(): StrategyPayload = try {
    if (legsJSON.isEmpty()) StrategyPayload() else DraftJson.decodeFromString(legsJSON)
} catch (_: SerializationException) {
    StrategyPayload()
}

/** The strategies segment: the saved list of one exchange. */
class OptionStrategyListViewModel(private val store: OptionStrategyStore, exchange: ExchangeID) : ViewModel() {
    var strategies by mutableStateOf(emptyList<OptionStrategyEntity>())
        private set

    private var exchange = exchange

    suspend fun reload(exchange: ExchangeID = this.exchange) {
        this.exchange = exchange
        strategies = store.all(exchange.rawValue)
    }

    /** A blank [name] becomes the family's [fallbackName]. */
    suspend fun create(name: String, family: String, fallbackName: String): OptionStrategyEntity {
        val created = store.create(exchange.rawValue, family, name.trim().ifEmpty { fallbackName })
        reload()
        return created
    }

    suspend fun delete(strategy: OptionStrategyEntity) {
        store.delete(strategy)
        reload()
    }

    fun legCount(strategy: OptionStrategyEntity): Int = strategy.decodedPayload().legs.size
}

/** Preset shapes seeded around the central strike. Premiums stay blank, for the user to fill. */
enum class StrategyTemplate { BULL_SPREAD, STRADDLE, STRANGLE, IRON_CONDOR, COVERED_CALL }

/**
 * The strategy editor: legs from the family's chain, the exact expiration payoff and a what-if before
 * expiry. Every change persists into the entity's payload.
 */
class OptionStrategyEditorViewModel(
    entity: OptionStrategyEntity,
    private val store: OptionStrategyStore,
    private val chain: List<OptionSummary>,
    private val now: () -> Instant = Instant::now,
) : ViewModel() {
    private val initial = entity.decodedPayload()
    private val zone: ZoneId = ExchangeID.fromRawValue(entity.exchangeIDRaw)?.zone ?: ZoneId.of("Europe/Moscow")

    var entity by mutableStateOf(entity)
        private set
    var legs by mutableStateOf(initial.legs)
        private set

    /** Locked by the first option leg, released when the last one is removed. */
    var expiration by mutableStateOf(initial.expiration)
        private set
    var pointValueText by mutableStateOf(initial.pointValueText)
        private set
    var name by mutableStateOf(entity.name)
        private set
    var futuresPriceText by mutableStateOf(initial.futuresPriceText)
        private set
    var whatIfFuturesText by mutableStateOf(initial.whatIfFuturesText)
        private set
    var whatIfVolText by mutableStateOf(initial.whatIfVolText)
        private set
    var whatIfDaysText by mutableStateOf(initial.whatIfDaysText)
        private set

    /** The quote autofill wrote: not saved, or it would come back stale. */
    private var autofilledFuturesPrice: String? = null

    /** The locked series, or every live series while nothing is locked. */
    val candidateSeries: List<Instant>
        get() {
            expiration?.let { return listOf(it) }
            val current = now()
            return chain.mapNotNull { it.expiration }.distinct().filter { it >= current }.sorted()
        }

    fun strikeRows(series: Instant): List<StrikeRow> = strikeRows(chain.filter { it.expiration == series })

    val underlyingSymbol: String?
        get() {
            val series = expiration ?: candidateSeries.firstOrNull()
            return chain.firstOrNull { it.expiration == series }?.underlyingSymbol
        }

    val daysToExpiry: Int? get() = expiration?.let { daysBetween(now(), it, zone) }

    val pointValue: BigDecimal? get() = pointValueText?.toBigDecimalOrNull()

    private fun snapshotPointValue(summary: OptionSummary) {
        if (pointValueText == null && summary.minStep.signum() > 0 && summary.stepPrice.signum() > 0) {
            pointValueText = (summary.stepPrice over summary.minStep).plainText()
        }
    }

    suspend fun addLeg(summary: OptionSummary, isLong: Boolean) {
        legs = legs + optionLeg(summary, isLong)
        if (expiration == null) expiration = summary.expiration
        snapshotPointValue(summary)
        persist()
    }

    /** The underlying itself, entered at the typed price when there is one. */
    suspend fun addUnderlyingLeg(isLong: Boolean) {
        legs = legs + StrategyLeg(kind = StrategyLeg.Kind.UNDERLYING, isLong = isLong, premiumText = futuresPriceText.trim())
        persist()
    }

    suspend fun updateLeg(leg: StrategyLeg) {
        legs = legs.map { if (it.id == leg.id) leg else it }
        persist()
    }

    suspend fun removeLeg(leg: StrategyLeg) {
        legs = legs.filterNot { it.id == leg.id }
        if (legs.none { it.kind != StrategyLeg.Kind.UNDERLYING }) expiration = null
        persist()
    }

    private fun optionLeg(summary: OptionSummary, isLong: Boolean) = StrategyLeg(
        kind = if (summary.type == OptionType.CALL) StrategyLeg.Kind.CALL else StrategyLeg.Kind.PUT,
        isLong = isLong,
        strikeText = summary.strike.plainText(),
        symbol = summary.symbol,
    )

    /** Replaces the legs. Needs a typed price to find the center; false when something is missing. */
    suspend fun applyTemplate(template: StrategyTemplate): Boolean {
        val futures = parseDecimal(futuresPriceText)?.takeIf { it.signum() > 0 } ?: return false
        val series = expiration ?: candidateSeries.firstOrNull() ?: return false
        val rows = strikeRows(series)
        val center = nearestStrike(rows, futures) ?: return false
        val atm = rows.indexOf(center)

        fun option(offset: Int, type: OptionType, long: Boolean): StrategyLeg? {
            val row = rows[(atm + offset).coerceIn(rows.indices)]
            return (if (type == OptionType.CALL) row.call else row.put)?.let { optionLeg(it, long) }
        }

        val seeded: List<StrategyLeg?> = when (template) {
            StrategyTemplate.BULL_SPREAD -> listOf(option(0, OptionType.CALL, true), option(1, OptionType.CALL, false))
            StrategyTemplate.STRADDLE -> listOf(option(0, OptionType.CALL, true), option(0, OptionType.PUT, true))
            StrategyTemplate.STRANGLE -> listOf(option(1, OptionType.CALL, true), option(-1, OptionType.PUT, true))
            StrategyTemplate.IRON_CONDOR -> listOf(
                option(-2, OptionType.PUT, true),
                option(-1, OptionType.PUT, false),
                option(1, OptionType.CALL, false),
                option(2, OptionType.CALL, true),
            )
            StrategyTemplate.COVERED_CALL -> listOf(
                StrategyLeg(kind = StrategyLeg.Kind.UNDERLYING, isLong = true, premiumText = futuresPriceText.trim()),
                option(1, OptionType.CALL, false),
            )
        }
        val resolved = seeded.filterNotNull()
        if (resolved.size != seeded.size) return false
        legs = resolved
        expiration = series
        chain.firstOrNull { it.expiration == series }?.let(::snapshotPointValue)
        persist()
        return true
    }

    /** Legs still missing a price: the payoff hides until none are (a 0-premium chart would mislead). */
    val unpricedLegCount: Int get() = legs.count { it.coreLeg == null }

    private val coreLegs: List<OptionLeg>?
        get() = if (legs.isNotEmpty() && unpricedLegCount == 0) legs.mapNotNull { it.coreLeg } else null

    data class Analysis(
        val breakevens: List<BigDecimal>,
        val maxProfit: PayoffBound,
        val maxLoss: PayoffBound,
        val profile: List<PayoffPoint>,
    )

    /** Exact expiration payoff; null until every leg is priced. Derived: the chart reads it on every frame. */
    val analysis: Analysis? by derivedStateOf {
        val core = coreLegs ?: return@derivedStateOf null
        try {
            val (from, to) = chartRange(core)
            Analysis(
                OptionPayoff.breakevens(core),
                OptionPayoff.maxProfit(core),
                OptionPayoff.maxLoss(core),
                chartProfile(core, from, to),
            )
        } catch (_: CalculationError) {
            null
        }
    }

    /** The even grid plus the strikes: the payoff turns exactly there, and the grid would cut the corner off. */
    private fun chartProfile(core: List<OptionLeg>, from: BigDecimal, to: BigDecimal): List<PayoffPoint> {
        val kinks = core.mapNotNull { (it.kind as? OptionLeg.Kind.Option)?.strike }
            .filter { it in from..to }
            .map { PayoffPoint(it, OptionPayoff.profit(core, it)) }
        return (OptionPayoff.profile(core, from, to, CHART_STEPS) + kinks)
            .sortedBy { it.underlying }
            .distinctBy { it.underlying.stripTrailingZeros() }
    }

    /** The strikes (or the entry) padded by about 30% of their span. */
    private fun chartRange(core: List<OptionLeg>): Pair<BigDecimal, BigDecimal> {
        val anchors = core.map {
            when (val kind = it.kind) {
                is OptionLeg.Kind.Option -> kind.strike
                is OptionLeg.Kind.Underlying -> kind.entryPrice
            }
        } + listOfNotNull(parseDecimal(futuresPriceText)?.takeIf { it.signum() > 0 })
        val low = anchors.min()
        val high = anchors.max()
        val pad = maxOf((high - low) over BigDecimal(2), high over BigDecimal(10))
        return maxOf(BigDecimal.ZERO, low - pad) to high + pad
    }

    data class WhatIfOutput(val profitPoints: BigDecimal, val profitMoney: BigDecimal?, val remainingDays: Int)

    /** P/L of the whole strategy after N days at one volatility for every leg (disclosed in the UI). */
    val whatIf: OptionOutcome<WhatIfOutput>
        get() {
            val core = coreLegs ?: return OptionOutcome.Empty
            val target = parseDecimal(whatIfFuturesText)?.takeIf { it.signum() > 0 } ?: return OptionOutcome.Empty
            val hasOptionLegs = core.any { it.kind is OptionLeg.Kind.Option }
            // Underlying-only strategies are linear: no series, no time axis.
            if (hasOptionLegs && daysToExpiry == null) return OptionOutcome.Empty
            val elapsed = (if (whatIfDaysText.isBlank()) 0 else whatIfDaysText.trim().toIntOrNull())?.takeIf { it >= 0 }
                ?: return OptionOutcome.Invalid(UiText(R.string.option_error_whatif_days))
            val remaining = maxOf(0, (daysToExpiry ?: 0) - elapsed)
            var vol = BigDecimal.ONE // Irrelevant at expiry or without option legs.
            if (remaining > 0 && hasOptionLegs) {
                val typed = parseDecimal(whatIfVolText)?.takeIf { it.signum() > 0 }
                    ?: return OptionOutcome.Invalid(UiText(R.string.option_error_whatif_vol))
                vol = typed over HUNDRED
            }
            return try {
                val years = if (hasOptionLegs) remaining.toDecimal() over DAYS_PER_YEAR else BigDecimal.ZERO
                val points = OptionScenario.profit(core, target, years, vol)
                OptionOutcome.Value(WhatIfOutput(points, pointValue?.let { points * it }, remaining))
            } catch (_: CalculationError) {
                OptionOutcome.Invalid(UiText(R.string.error_calculation_failed))
            }
        }

    suspend fun rename(newName: String) {
        val trimmed = newName.trim()
        if (trimmed.isEmpty()) return
        name = trimmed
        persist()
    }

    suspend fun setFuturesPrice(text: String) {
        futuresPriceText = text
        persist()
    }

    suspend fun setWhatIfFutures(text: String) {
        whatIfFuturesText = text
        persist()
    }

    suspend fun setWhatIfVol(text: String) {
        whatIfVolText = text
        persist()
    }

    suspend fun setWhatIfDays(text: String) {
        whatIfDaysText = text
        persist()
    }

    private suspend fun persist() {
        val payload = StrategyPayload(
            legs, expiration, pointValueText, if (futuresPriceText == autofilledFuturesPrice) "" else futuresPriceText,
            whatIfFuturesText, whatIfVolText, whatIfDaysText,
        )
        val updated = entity.copy(name = name, legsJSON = DraftJson.encodeToString(payload), updatedAt = now())
        entity = updated
        store.update(updated)
    }

    suspend fun autoFillFuturesPrice(provider: OptionChainProviding) {
        if (futuresPriceText.isNotBlank()) return
        val symbol = underlyingSymbol ?: return
        val quote = fetchQuoteText(provider, symbol) ?: return
        if (futuresPriceText.isBlank()) {
            futuresPriceText = quote
            autofilledFuturesPrice = quote
        }
    }

    private companion object {
        const val CHART_STEPS = 120
    }
}
