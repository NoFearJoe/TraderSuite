package com.mesterra.tradersuite.persistence

import androidx.room.withTransaction
import java.math.BigDecimal
import java.time.Instant
import java.util.UUID

/** CRUD access to bond portfolios and their positions. */
class PortfolioStore(private val database: TraderSuiteDatabase) {
    private val dao = database.portfolios()

    /** Oldest first: the default portfolio stays on top. */
    suspend fun portfolios(exchangeIDRaw: String): List<BondPortfolioEntity> = dao.forExchange(exchangeIDRaw)

    /** The portfolio behind an id: strategy editors hold only `portfolioID`. */
    suspend fun portfolio(id: UUID): BondPortfolioEntity? = dao.portfolio(id)

    suspend fun createPortfolio(
        name: String,
        exchangeIDRaw: String,
        isStrategyManaged: Boolean = false,
        now: Instant = Instant.now(),
    ): BondPortfolioEntity {
        val portfolio = BondPortfolioEntity(
            exchangeIDRaw = exchangeIDRaw,
            name = name,
            isStrategyManaged = isStrategyManaged,
            createdAt = now,
        )
        dao.insert(portfolio)
        return portfolio
    }

    suspend fun rename(portfolio: BondPortfolioEntity, name: String): BondPortfolioEntity =
        portfolio.copy(name = name).also { dao.update(it) }

    /**
     * Flip the portfolio type. Deleting a strategy from a strategy-managed portfolio converts it to
     * manual: otherwise it would be left with no way to change its positions.
     */
    suspend fun setStrategyManaged(portfolio: BondPortfolioEntity, managed: Boolean): BondPortfolioEntity =
        portfolio.copy(isStrategyManaged = managed).also { dao.update(it) }

    /**
     * A copy of the portfolio with all its positions. A strategy-managed portfolio is copied
     * together with its strategy draft (the copy's only management surface); a manual one leaves
     * the drafts behind.
     */
    suspend fun duplicatePortfolio(
        portfolio: BondPortfolioEntity,
        name: String,
        now: Instant = Instant.now(),
    ): BondPortfolioEntity = database.withTransaction {
        val copy = BondPortfolioEntity(
            exchangeIDRaw = portfolio.exchangeIDRaw,
            name = name,
            isStrategyManaged = portfolio.isStrategyManaged,
            createdAt = now,
        )
        dao.insert(copy)
        dao.insertPositions(
            dao.positions(portfolio.id).map { it.copy(id = UUID.randomUUID(), portfolioID = copy.id, createdAt = now) },
        )
        if (portfolio.isStrategyManaged) {
            val ladders = database.ladders()
            ladders.insert(
                ladders.forPortfolio(portfolio.id).map { it.copy(id = UUID.randomUUID(), portfolioID = copy.id, createdAt = now) },
            )
            val strategies = database.bondStrategies()
            strategies.insert(
                strategies.forPortfolio(portfolio.id).map {
                    it.copy(id = UUID.randomUUID(), portfolioID = copy.id, createdAt = now, updatedAt = now)
                },
            )
        }
        copy
    }

    /** Deletes the portfolio together with its positions and its strategies. */
    suspend fun deletePortfolio(portfolio: BondPortfolioEntity) = database.withTransaction {
        dao.deletePositions(portfolio.id)
        database.ladders().deleteForPortfolio(portfolio.id)
        database.bondStrategies().deleteForPortfolio(portfolio.id)
        dao.delete(portfolio)
    }

    /** Oldest first: stable row order while editing. */
    suspend fun positions(portfolioID: UUID): List<BondPositionEntity> = dao.positions(portfolioID)

    suspend fun allPositions(exchangeIDRaw: String): List<BondPositionEntity> = dao.allPositions(exchangeIDRaw)

    suspend fun position(symbol: String, portfolioID: UUID): BondPositionEntity? = dao.position(symbol, portfolioID)

    /** Insert or update the (portfolio, symbol) position. A null price keeps the stored one. */
    suspend fun upsertPosition(
        portfolioID: UUID,
        exchangeIDRaw: String,
        symbol: String,
        displayName: String,
        quantity: Int,
        price: BigDecimal? = null,
        now: Instant = Instant.now(),
    ): BondPositionEntity = database.withTransaction {
        val existing = dao.position(symbol, portfolioID)
        if (existing != null) {
            existing.copy(
                displayName = displayName,
                quantity = quantity.coerceAtLeast(0),
                purchasePricePerBond = price?.nonNegative() ?: existing.purchasePricePerBond,
            ).also { dao.update(it) }
        } else {
            BondPositionEntity(
                portfolioID = portfolioID,
                exchangeIDRaw = exchangeIDRaw,
                symbol = symbol,
                displayName = displayName,
                quantity = quantity.coerceAtLeast(0),
                purchasePricePerBond = price?.nonNegative() ?: BigDecimal.ZERO,
                createdAt = now,
            ).also { dao.insert(it) }
        }
    }

    suspend fun setQuantity(position: BondPositionEntity, quantity: Int): BondPositionEntity =
        position.copy(quantity = quantity.coerceAtLeast(0)).also { dao.update(it) }

    suspend fun setPrice(position: BondPositionEntity, price: BigDecimal): BondPositionEntity =
        position.copy(purchasePricePerBond = price.nonNegative()).also { dao.update(it) }

    suspend fun deletePosition(position: BondPositionEntity) = dao.delete(position)

    /** Whether any portfolio holds this bond: the "don't delete the cache row" signal. */
    suspend fun hasPosition(symbol: String, exchangeIDRaw: String): Boolean = dao.hasPosition(symbol, exchangeIDRaw)

    /** Symbols referenced by any position (regardless of portfolio). */
    suspend fun positionSymbols(exchangeIDRaw: String): Set<String> =
        dao.allPositions(exchangeIDRaw).mapTo(HashSet()) { it.symbol }

    private fun BigDecimal.nonNegative(): BigDecimal = if (signum() < 0) BigDecimal.ZERO else this
}
