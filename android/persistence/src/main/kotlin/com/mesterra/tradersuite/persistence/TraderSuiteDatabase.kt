package com.mesterra.tradersuite.persistence

import android.content.Context
import androidx.room.Dao
import androidx.room.Database
import androidx.room.Delete
import androidx.room.Insert
import androidx.room.Query
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.TypeConverter
import androidx.room.TypeConverters
import androidx.room.Update
import androidx.room.Upsert
import java.math.BigDecimal
import java.time.Instant
import java.util.UUID

internal class Converters {
    /** TEXT with the exact digits and scale: never a REAL, money must not pass through a double. */
    @TypeConverter fun decimalToText(value: BigDecimal?): String? = value?.toString()
    @TypeConverter fun textToDecimal(value: String?): BigDecimal? = value?.let(::BigDecimal)

    /** Epoch milliseconds, so instants sort and compare in SQL. Sub-millisecond digits are dropped. */
    @TypeConverter fun instantToMillis(value: Instant?): Long? = value?.toEpochMilli()
    @TypeConverter fun millisToInstant(value: Long?): Instant? = value?.let(Instant::ofEpochMilli)

    @TypeConverter fun uuidToText(value: UUID?): String? = value?.toString()
    @TypeConverter fun textToUuid(value: String?): UUID? = value?.let(UUID::fromString)
}

@Database(
    version = 1,
    entities = [
        DepositEntity::class,
        WatchlistEntity::class,
        BondEntity::class,
        BondPortfolioEntity::class,
        BondPositionEntity::class,
        BondLadderEntity::class,
        BondStrategyEntity::class,
        OptionStrategyEntity::class,
        CachedSpecEntity::class,
        CalcDraftEntity::class,
        TradeEntity::class,
    ],
)
@TypeConverters(Converters::class)
abstract class TraderSuiteDatabase : RoomDatabase() {
    internal abstract fun deposits(): DepositDao
    internal abstract fun watchlist(): WatchlistDao
    internal abstract fun calcDrafts(): CalcDraftDao
    internal abstract fun specs(): SpecDao
    internal abstract fun trades(): TradeDao
    internal abstract fun bonds(): BondDao
    internal abstract fun portfolios(): PortfolioDao
    internal abstract fun ladders(): LadderDao
    internal abstract fun bondStrategies(): BondStrategyDao
    internal abstract fun optionStrategies(): OptionStrategyDao

    companion object {
        const val FILE_NAME = "tradersuite.db"

        fun create(context: Context): TraderSuiteDatabase =
            Room.databaseBuilder(context, TraderSuiteDatabase::class.java, FILE_NAME).build()
    }
}

@Dao
internal interface DepositDao {
    @Query("SELECT * FROM deposits ORDER BY createdAt DESC")
    suspend fun all(): List<DepositEntity>

    @Query("SELECT * FROM deposits WHERE exchangeIDRaw = :exchange AND assetClassRaw = :assetClass ORDER BY createdAt DESC")
    suspend fun forExchange(exchange: String, assetClass: String): List<DepositEntity>

    @Insert suspend fun insert(deposit: DepositEntity)
    @Update suspend fun update(deposit: DepositEntity)
    @Delete suspend fun delete(deposit: DepositEntity)
}

@Dao
internal interface WatchlistDao {
    @Query("SELECT * FROM watchlist ORDER BY sortOrder, createdAt DESC")
    suspend fun all(): List<WatchlistEntity>

    @Query("SELECT * FROM watchlist WHERE exchangeIDRaw = :exchange ORDER BY sortOrder, createdAt DESC")
    suspend fun forExchange(exchange: String): List<WatchlistEntity>

    @Query("SELECT * FROM watchlist WHERE exchangeIDRaw = :exchange AND family = :family LIMIT 1")
    suspend fun byFamily(family: String, exchange: String): WatchlistEntity?

    @Query("SELECT * FROM watchlist WHERE exchangeIDRaw = :exchange AND activeSymbol = :symbol LIMIT 1")
    suspend fun bySymbol(symbol: String, exchange: String): WatchlistEntity?

    @Insert suspend fun insert(entry: WatchlistEntity)
    @Update suspend fun update(entry: WatchlistEntity)
    @Update suspend fun update(entries: List<WatchlistEntity>)
    @Delete suspend fun delete(entry: WatchlistEntity)
}

@Dao
internal interface CalcDraftDao {
    @Query("SELECT * FROM calc_drafts WHERE exchangeIDRaw = :exchange AND symbol = :symbol AND kindRaw = :kind LIMIT 1")
    suspend fun draft(exchange: String, symbol: String, kind: String): CalcDraftEntity?

    @Query("SELECT COUNT(*) FROM calc_drafts")
    suspend fun count(): Int

    @Upsert suspend fun upsert(draft: CalcDraftEntity)

    @Query("DELETE FROM calc_drafts WHERE exchangeIDRaw = :exchange AND symbol = :symbol AND kindRaw = :kind")
    suspend fun delete(exchange: String, symbol: String, kind: String)
}

@Dao
internal interface SpecDao {
    @Query("SELECT * FROM cached_specs WHERE exchangeIDRaw = :exchange AND symbol = :symbol LIMIT 1")
    suspend fun entity(symbol: String, exchange: String): CachedSpecEntity?

    @Query("SELECT COUNT(*) FROM cached_specs")
    suspend fun count(): Int

    @Upsert suspend fun upsert(spec: CachedSpecEntity)

    @Query("DELETE FROM cached_specs WHERE updatedAt < :cutoff")
    suspend fun deleteOlderThan(cutoff: Instant): Int
}

@Dao
internal interface TradeDao {
    @Query("SELECT * FROM trades ORDER BY openedAt DESC")
    suspend fun all(): List<TradeEntity>

    @Query("SELECT * FROM trades WHERE exchangeIDRaw = :exchange ORDER BY openedAt DESC")
    suspend fun forExchange(exchange: String): List<TradeEntity>

    @Query("SELECT * FROM trades WHERE exchangeIDRaw = :exchange AND statusRaw = 'open' AND planKey = :planKey LIMIT 1")
    suspend fun openByPlan(exchange: String, planKey: String): TradeEntity?

    @Insert suspend fun insert(trade: TradeEntity)
    @Update suspend fun update(trade: TradeEntity)
    @Delete suspend fun delete(trade: TradeEntity)
}

@Dao
internal interface BondDao {
    @Query("SELECT * FROM bonds ORDER BY sortOrder, createdAt DESC")
    suspend fun all(): List<BondEntity>

    @Query("SELECT * FROM bonds WHERE exchangeIDRaw = :exchange ORDER BY sortOrder, createdAt DESC")
    suspend fun forExchange(exchange: String): List<BondEntity>

    @Query("SELECT * FROM bonds WHERE exchangeIDRaw = :exchange AND isFavorite ORDER BY sortOrder, createdAt DESC")
    suspend fun favorites(exchange: String): List<BondEntity>

    @Query("SELECT * FROM bonds WHERE exchangeIDRaw = :exchange AND symbol = :symbol LIMIT 1")
    suspend fun bond(symbol: String, exchange: String): BondEntity?

    @Query("SELECT * FROM bonds WHERE exchangeIDRaw = :exchange AND NOT isFavorite")
    suspend fun nonFavorites(exchange: String): List<BondEntity>

    @Insert suspend fun insert(bond: BondEntity)
    @Update suspend fun update(bond: BondEntity)
    @Update suspend fun update(bonds: List<BondEntity>)
    @Delete suspend fun delete(bond: BondEntity)
    @Delete suspend fun delete(bonds: List<BondEntity>)
}

@Dao
internal interface PortfolioDao {
    @Query("SELECT * FROM bond_portfolios WHERE exchangeIDRaw = :exchange ORDER BY createdAt")
    suspend fun forExchange(exchange: String): List<BondPortfolioEntity>

    @Query("SELECT * FROM bond_portfolios WHERE id = :id LIMIT 1")
    suspend fun portfolio(id: UUID): BondPortfolioEntity?

    @Insert suspend fun insert(portfolio: BondPortfolioEntity)
    @Update suspend fun update(portfolio: BondPortfolioEntity)
    @Delete suspend fun delete(portfolio: BondPortfolioEntity)

    @Query("SELECT * FROM bond_positions WHERE portfolioID = :portfolioID ORDER BY createdAt")
    suspend fun positions(portfolioID: UUID): List<BondPositionEntity>

    @Query("SELECT * FROM bond_positions WHERE exchangeIDRaw = :exchange ORDER BY createdAt")
    suspend fun allPositions(exchange: String): List<BondPositionEntity>

    @Query("SELECT * FROM bond_positions WHERE portfolioID = :portfolioID AND symbol = :symbol LIMIT 1")
    suspend fun position(symbol: String, portfolioID: UUID): BondPositionEntity?

    @Query("SELECT EXISTS(SELECT 1 FROM bond_positions WHERE exchangeIDRaw = :exchange AND symbol = :symbol AND quantity > 0)")
    suspend fun hasPosition(symbol: String, exchange: String): Boolean

    @Insert suspend fun insert(position: BondPositionEntity)
    @Insert suspend fun insertPositions(positions: List<BondPositionEntity>)
    @Update suspend fun update(position: BondPositionEntity)
    @Delete suspend fun delete(position: BondPositionEntity)

    @Query("DELETE FROM bond_positions WHERE portfolioID = :portfolioID")
    suspend fun deletePositions(portfolioID: UUID)
}

@Dao
internal interface LadderDao {
    @Query("SELECT * FROM bond_ladders WHERE exchangeIDRaw = :exchange ORDER BY createdAt DESC")
    suspend fun forExchange(exchange: String): List<BondLadderEntity>

    @Query("SELECT * FROM bond_ladders WHERE portfolioID = :portfolioID")
    suspend fun forPortfolio(portfolioID: UUID): List<BondLadderEntity>

    @Insert suspend fun insert(ladder: BondLadderEntity)
    @Insert suspend fun insert(ladders: List<BondLadderEntity>)
    @Update suspend fun update(ladder: BondLadderEntity)
    @Delete suspend fun delete(ladder: BondLadderEntity)

    @Query("DELETE FROM bond_ladders WHERE portfolioID = :portfolioID")
    suspend fun deleteForPortfolio(portfolioID: UUID)
}

@Dao
internal interface BondStrategyDao {
    @Query("SELECT * FROM bond_strategies WHERE portfolioID = :portfolioID ORDER BY createdAt")
    suspend fun forPortfolio(portfolioID: UUID): List<BondStrategyEntity>

    @Query("SELECT * FROM bond_strategies WHERE exchangeIDRaw = :exchange")
    suspend fun forExchange(exchange: String): List<BondStrategyEntity>

    @Query("SELECT * FROM bond_strategies WHERE portfolioID = :portfolioID AND kindRaw = :kind LIMIT 1")
    suspend fun strategy(portfolioID: UUID, kind: String): BondStrategyEntity?

    @Insert suspend fun insert(strategy: BondStrategyEntity)
    @Insert suspend fun insert(strategies: List<BondStrategyEntity>)
    @Update suspend fun update(strategy: BondStrategyEntity)
    @Delete suspend fun delete(strategy: BondStrategyEntity)

    @Query("DELETE FROM bond_strategies WHERE portfolioID = :portfolioID")
    suspend fun deleteForPortfolio(portfolioID: UUID)
}

@Dao
internal interface OptionStrategyDao {
    @Query("SELECT * FROM option_strategies WHERE exchangeIDRaw = :exchange ORDER BY updatedAt DESC")
    suspend fun forExchange(exchange: String): List<OptionStrategyEntity>

    @Insert suspend fun insert(strategy: OptionStrategyEntity)
    @Update suspend fun update(strategy: OptionStrategyEntity)
    @Delete suspend fun delete(strategy: OptionStrategyEntity)
}
