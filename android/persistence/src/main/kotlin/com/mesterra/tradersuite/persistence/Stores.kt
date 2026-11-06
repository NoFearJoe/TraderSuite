package com.mesterra.tradersuite.persistence

import androidx.room.withTransaction
import com.mesterra.tradersuite.core.ContractSpec
import java.math.BigDecimal
import java.time.Duration
import java.time.Instant
import java.util.UUID

/*
 * Entities are immutable: a store method that changes a row returns the new value, and a caller
 * editing fields hands the copy back through `update`. Find-then-write operations run in a
 * transaction, so concurrent callers can't both insert the same row.
 */

/** CRUD access to trading deposits. */
class DepositStore(database: TraderSuiteDatabase) {
    private val dao = database.deposits()

    /** All deposits, newest first. */
    suspend fun all(): List<DepositEntity> = dao.all()

    /** Deposits belonging to one exchange and one instrument class, newest first. */
    suspend fun deposits(
        exchangeIDRaw: String,
        assetClass: DepositAssetClass = DepositAssetClass.FUTURES,
    ): List<DepositEntity> = dao.forExchange(exchangeIDRaw, assetClass.rawValue)

    suspend fun add(
        name: String,
        exchangeIDRaw: String,
        assetClass: DepositAssetClass = DepositAssetClass.FUTURES,
        balance: BigDecimal,
        currencyCode: String,
        now: Instant = Instant.now(),
    ): DepositEntity {
        val deposit = DepositEntity(
            name = name,
            exchangeIDRaw = exchangeIDRaw,
            assetClassRaw = assetClass.rawValue,
            balance = balance,
            currencyCode = currencyCode,
            createdAt = now,
        )
        dao.insert(deposit)
        return deposit
    }

    suspend fun update(deposit: DepositEntity) = dao.update(deposit)

    suspend fun delete(deposit: DepositEntity) = dao.delete(deposit)
}

/**
 * CRUD access to the watchlist. An entry tracks an instrument *family* and the currently active
 * front contract, so it survives rollovers after expiration.
 */
class WatchlistStore(private val database: TraderSuiteDatabase) {
    private val dao = database.watchlist()

    /** In user order (newest first within an equal order). */
    suspend fun all(): List<WatchlistEntity> = dao.all()

    suspend fun watchlist(exchangeIDRaw: String): List<WatchlistEntity> = dao.forExchange(exchangeIDRaw)

    /** The entry tracking a family on an exchange, if any (first match). */
    suspend fun byFamily(family: String, exchangeIDRaw: String): WatchlistEntity? =
        dao.byFamily(family, exchangeIDRaw)

    /** The entry tracking a specific contract on an exchange, if any. */
    suspend fun bySymbol(symbol: String, exchangeIDRaw: String): WatchlistEntity? =
        dao.bySymbol(symbol, exchangeIDRaw)

    /**
     * Add an entry for a specific contract, or refresh the existing one. De-duplication is per
     * *contract* (symbol), so different contracts of the same family coexist. Not a unique index:
     * rolling forward onto an already tracked contract must stay possible.
     */
    suspend fun add(
        exchangeIDRaw: String,
        family: String,
        activeSymbol: String,
        displayName: String? = null,
        activeExpiration: Instant? = null,
        iconUrl: String? = null,
        now: Instant = Instant.now(),
    ): WatchlistEntity = database.withTransaction {
        val existing = dao.bySymbol(activeSymbol, exchangeIDRaw)
        if (existing != null) {
            existing.copy(activeExpiration = activeExpiration, iconUrl = iconUrl).also { dao.update(it) }
        } else {
            WatchlistEntity(
                exchangeIDRaw = exchangeIDRaw,
                family = family,
                activeSymbol = activeSymbol,
                displayName = displayName ?: family,
                activeExpiration = activeExpiration,
                iconUrl = iconUrl,
                createdAt = now,
            ).also { dao.insert(it) }
        }
    }

    /** Roll an entry forward to a new front contract after expiration. */
    suspend fun roll(
        entry: WatchlistEntity,
        activeSymbol: String,
        expiration: Instant? = null,
        iconUrl: String? = null,
    ): WatchlistEntity =
        entry.copy(activeSymbol = activeSymbol, activeExpiration = expiration, iconUrl = iconUrl)
            .also { dao.update(it) }

    /**
     * Persist an explicit ordering after a drag-to-reorder: each entry's order becomes its index.
     * Pass the entries of a single exchange; other exchanges are untouched.
     */
    suspend fun reorder(ordered: List<WatchlistEntity>) =
        dao.update(ordered.mapIndexed { index, entry -> entry.copy(sortOrder = index) })

    /** Persist notification preferences for a tracked entry. Lead days clamp to 0...7. */
    suspend fun saveNotification(entry: WatchlistEntity, enabled: Boolean, leadDays: Int): WatchlistEntity =
        entry.copy(notificationEnabled = enabled, notificationLeadDays = leadDays.coerceIn(0, 7))
            .also { dao.update(it) }

    suspend fun delete(entry: WatchlistEntity) = dao.delete(entry)
}

/**
 * Per-instrument calculator drafts, so a screen can pre-fill the user's previous inputs. One draft
 * per (exchange, symbol, kind). The payload's shape is owned by the features layer.
 */
class CalcDraftStore(database: TraderSuiteDatabase) {
    private val dao = database.calcDrafts()

    suspend fun draft(exchangeIDRaw: String, symbol: String, kindRaw: String): CalcDraftEntity? =
        dao.draft(exchangeIDRaw, symbol, kindRaw)

    suspend fun save(
        exchangeIDRaw: String,
        symbol: String,
        kindRaw: String,
        payload: String,
        now: Instant = Instant.now(),
    ) = dao.upsert(CalcDraftEntity(exchangeIDRaw, symbol, kindRaw, payload, now))

    suspend fun delete(exchangeIDRaw: String, symbol: String, kindRaw: String) =
        dao.delete(exchangeIDRaw, symbol, kindRaw)
}

/**
 * On-device cache of contract specifications. Specs change slowly: caching avoids a network
 * round-trip on every calculation and lets the app work offline against the last-known values.
 */
class SpecCache(database: TraderSuiteDatabase) {
    private val dao = database.specs()

    /** The raw cached entity for a symbol, regardless of age. */
    suspend fun entity(symbol: String, exchangeIDRaw: String): CachedSpecEntity? = dao.entity(symbol, exchangeIDRaw)

    /** A cached spec only if still fresh; null signals the caller to refetch from the exchange. */
    suspend fun freshSpec(
        symbol: String,
        exchangeIDRaw: String,
        maxAge: Duration = DEFAULT_MAX_AGE,
        now: Instant = Instant.now(),
    ): ContractSpec? {
        val entity = dao.entity(symbol, exchangeIDRaw) ?: return null
        return if (Duration.between(entity.updatedAt, now) <= maxAge) entity.asContractSpec() else null
    }

    /** Insert or refresh the cached spec for a symbol, stamping `updatedAt`. */
    suspend fun upsert(
        spec: ContractSpec,
        exchangeIDRaw: String,
        isPerpetual: Boolean = false,
        expiration: Instant? = null,
        now: Instant = Instant.now(),
    ): CachedSpecEntity {
        val entity = CachedSpecEntity(
            symbol = spec.symbol,
            exchangeIDRaw = exchangeIDRaw,
            minStep = spec.minStep,
            stepPrice = spec.stepPrice,
            initialMargin = spec.initialMargin,
            exchangeFeePerSide = spec.exchangeFeePerSide,
            isPerpetual = isPerpetual,
            expiration = expiration,
            updatedAt = now,
        )
        dao.upsert(entity)
        return entity
    }

    /** Drop cache entries older than [maxAge]. Returns the number removed. */
    suspend fun purgeStale(maxAge: Duration = DEFAULT_MAX_AGE, now: Instant = Instant.now()): Int =
        dao.deleteOlderThan(now - maxAge)

    companion object {
        /** FORTS margin/fee figures are revised at most daily. */
        val DEFAULT_MAX_AGE: Duration = Duration.ofHours(6)
    }
}

/** CRUD access to the trade journal. */
class TradeJournalStore(database: TraderSuiteDatabase) {
    private val dao = database.trades()

    /** All trades, newest first (open and closed alike). */
    suspend fun all(): List<TradeEntity> = dao.all()

    suspend fun trades(exchangeIDRaw: String): List<TradeEntity> = dao.forExchange(exchangeIDRaw)

    /**
     * An already-saved OPEN trade with the same plan — same contract, direction and prices. Prevents
     * duplicate journal entries; closed trades don't count, so re-trading a setup can be journaled.
     */
    suspend fun openTrade(
        exchangeIDRaw: String,
        symbol: String,
        directionRaw: String,
        entryPrice: BigDecimal,
        stopPrice: BigDecimal,
    ): TradeEntity? = dao.openByPlan(exchangeIDRaw, TradeEntity.planKey(symbol, directionRaw, entryPrice, stopPrice))

    /** Insert a new open trade. */
    suspend fun add(
        exchangeIDRaw: String,
        family: String,
        symbol: String,
        depositID: UUID?,
        currencyCode: String,
        directionRaw: String,
        entryPrice: BigDecimal,
        stopPrice: BigDecimal,
        lots: Int,
        riskPercent: BigDecimal,
        plannedRisk: BigDecimal,
        minStep: BigDecimal,
        stepPrice: BigDecimal,
        commissionRoundTripPerLot: BigDecimal,
        now: Instant = Instant.now(),
    ): TradeEntity {
        val trade = TradeEntity(
            exchangeIDRaw = exchangeIDRaw,
            family = family,
            symbol = symbol,
            depositID = depositID,
            currencyCode = currencyCode,
            directionRaw = directionRaw,
            entryPrice = entryPrice,
            stopPrice = stopPrice,
            lots = lots,
            riskPercent = riskPercent,
            plannedRisk = plannedRisk,
            minStep = minStep,
            stepPrice = stepPrice,
            commissionRoundTripPerLot = commissionRoundTripPerLot,
            openedAt = now,
            planKey = TradeEntity.planKey(symbol, directionRaw, entryPrice, stopPrice),
        )
        dao.insert(trade)
        return trade
    }

    /**
     * Mark a trade closed with its exit price and the computed money result. The result comes from
     * the caller (`TradePerformance`); the store only persists it.
     */
    suspend fun close(
        trade: TradeEntity,
        exitPrice: BigDecimal,
        profit: BigDecimal,
        closedAt: Instant = Instant.now(),
    ): TradeEntity =
        trade.copy(
            exitPrice = exitPrice,
            profit = profit,
            closedAt = closedAt,
            statusRaw = TradeStatus.CLOSED.rawValue,
        ).also { dao.update(it) }

    suspend fun update(trade: TradeEntity) = dao.update(trade)

    suspend fun delete(trade: TradeEntity) = dao.delete(trade)
}

/** CRUD access to saved bond ladders. The rung payload is owned by the features layer. */
class LadderStore(database: TraderSuiteDatabase) {
    private val dao = database.ladders()

    /** Newest first. */
    suspend fun all(exchangeIDRaw: String): List<BondLadderEntity> = dao.forExchange(exchangeIDRaw)

    /** The portfolio's ladder, if built (one per portfolio). */
    suspend fun ladder(portfolioID: UUID): BondLadderEntity? = dao.forPortfolio(portfolioID).firstOrNull()

    suspend fun create(
        exchangeIDRaw: String,
        portfolioID: UUID? = null,
        name: String,
        startDate: Instant,
        stepMonths: Int,
        rungCount: Int,
        budget: BigDecimal = BigDecimal.ZERO,
        rungsJSON: String = "",
        now: Instant = Instant.now(),
    ): BondLadderEntity {
        val ladder = BondLadderEntity(
            exchangeIDRaw = exchangeIDRaw,
            portfolioID = portfolioID,
            name = name,
            budget = budget,
            startDate = startDate,
            stepMonths = stepMonths,
            rungCount = rungCount,
            rungsJSON = rungsJSON,
            createdAt = now,
        )
        dao.insert(ladder)
        return ladder
    }

    /** Persist the editor's changes (budget, rung payload). */
    suspend fun update(ladder: BondLadderEntity) = dao.update(ladder)

    suspend fun delete(ladder: BondLadderEntity) = dao.delete(ladder)
}

/**
 * CRUD access to saved bond-portfolio bucket strategies (bullet, barbell, income). The payload is
 * owned by the features layer. One strategy per kind per portfolio.
 */
class BondStrategyStore(database: TraderSuiteDatabase) {
    private val dao = database.bondStrategies()

    /** Every strategy built on one portfolio, oldest first (stable cell order). */
    suspend fun strategies(portfolioID: UUID): List<BondStrategyEntity> = dao.forPortfolio(portfolioID)

    /** Every bucket strategy on one exchange: the orphan purge must keep rows ANY draft references. */
    suspend fun all(exchangeIDRaw: String): List<BondStrategyEntity> = dao.forExchange(exchangeIDRaw)

    /** The portfolio's strategy of one kind, if built. */
    suspend fun strategy(portfolioID: UUID, kindRaw: String): BondStrategyEntity? = dao.strategy(portfolioID, kindRaw)

    suspend fun create(
        exchangeIDRaw: String,
        portfolioID: UUID?,
        kindRaw: String,
        name: String,
        budget: BigDecimal = BigDecimal.ZERO,
        payloadJSON: String = "",
        now: Instant = Instant.now(),
    ): BondStrategyEntity {
        val strategy = BondStrategyEntity(
            exchangeIDRaw = exchangeIDRaw,
            portfolioID = portfolioID,
            kindRaw = kindRaw,
            name = name,
            budget = budget,
            payloadJSON = payloadJSON,
            createdAt = now,
            updatedAt = now,
        )
        dao.insert(strategy)
        return strategy
    }

    /** Persist the editor's changes (budget, payload). */
    suspend fun update(strategy: BondStrategyEntity) = dao.update(strategy)

    suspend fun delete(strategy: BondStrategyEntity) = dao.delete(strategy)
}

/** CRUD access to saved option strategies. The leg payload is owned by the features layer. */
class OptionStrategyStore(database: TraderSuiteDatabase) {
    private val dao = database.optionStrategies()

    /** Most recently edited first. */
    suspend fun all(exchangeIDRaw: String): List<OptionStrategyEntity> = dao.forExchange(exchangeIDRaw)

    suspend fun create(
        exchangeIDRaw: String,
        underlyingFamily: String,
        name: String,
        legsJSON: String = "",
        now: Instant = Instant.now(),
    ): OptionStrategyEntity {
        val strategy = OptionStrategyEntity(
            exchangeIDRaw = exchangeIDRaw,
            underlyingFamily = underlyingFamily,
            name = name,
            legsJSON = legsJSON,
            createdAt = now,
            updatedAt = now,
        )
        dao.insert(strategy)
        return strategy
    }

    /** Persist the editor's changes (name, leg payload). */
    suspend fun update(strategy: OptionStrategyEntity) = dao.update(strategy)

    suspend fun delete(strategy: OptionStrategyEntity) = dao.delete(strategy)
}
