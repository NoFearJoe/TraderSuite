package com.mesterra.tradersuite.persistence

import androidx.room.withTransaction
import com.mesterra.tradersuite.core.bonds.BondCashFlow
import java.math.BigDecimal
import java.time.Instant
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json

/** CRUD access to tracked bonds, plus the cached payment schedule. */
class BondStore(private val database: TraderSuiteDatabase) {
    private val dao = database.bonds()

    /** In user order (newest first within an equal order). */
    suspend fun all(): List<BondEntity> = dao.all()

    suspend fun bonds(exchangeIDRaw: String): List<BondEntity> = dao.forExchange(exchangeIDRaw)

    /** The watch list of the bonds tab. */
    suspend fun favorites(exchangeIDRaw: String): List<BondEntity> = dao.favorites(exchangeIDRaw)

    suspend fun bond(symbol: String, exchangeIDRaw: String): BondEntity? = dao.bond(symbol, exchangeIDRaw)

    /**
     * Add a bond, or refresh the snapshot of the existing entry. Re-adding refreshes the snapshot
     * only: the row keeps its favorite flag, cached schedule and position in the list.
     */
    suspend fun add(
        exchangeIDRaw: String,
        symbol: String,
        isin: String,
        displayName: String,
        currencyCode: String,
        faceValue: BigDecimal,
        couponValue: BigDecimal?,
        couponPercent: BigDecimal?,
        couponPeriodDays: Int,
        nextCouponDate: Instant?,
        maturityDate: Instant?,
        offerDate: Instant?,
        buybackPrice: BigDecimal?,
        accruedInterest: BigDecimal?,
        listingLevel: Int = 0,
        categoryRaw: String = "",
        isFavorite: Boolean = true,
        now: Instant = Instant.now(),
    ): BondEntity = database.withTransaction {
        val base = dao.bond(symbol, exchangeIDRaw)
        val bond = (base ?: BondEntity(isFavorite = isFavorite, createdAt = now)).copy(
            exchangeIDRaw = exchangeIDRaw,
            symbol = symbol,
            isin = isin,
            displayName = displayName,
            currencyCode = currencyCode,
            faceValue = faceValue,
            couponValue = couponValue,
            couponPercent = couponPercent,
            couponPeriodDays = couponPeriodDays,
            nextCouponDate = nextCouponDate,
            maturityDate = maturityDate,
            offerDate = offerDate,
            buybackPrice = buybackPrice,
            accruedInterest = accruedInterest,
            listingLevel = listingLevel,
            categoryRaw = categoryRaw,
            snapshotUpdatedAt = now,
        )
        if (base == null) dao.insert(bond) else dao.update(bond)
        bond
    }

    /** Cache a freshly fetched payment schedule on the row. */
    suspend fun saveCashFlows(
        bond: BondEntity,
        flows: List<BondCashFlow>,
        hasUndeterminedCoupons: Boolean = false,
        updatedAt: Instant = Instant.now(),
    ): BondEntity =
        bond.withCashFlows(flows)
            .copy(hasUndeterminedCoupons = hasUndeterminedCoupons, flowsUpdatedAt = updatedAt)
            .also { dao.update(it) }

    suspend fun setFavorite(bond: BondEntity, isFavorite: Boolean): BondEntity =
        bond.copy(isFavorite = isFavorite).also { dao.update(it) }

    /**
     * Remove from the watch list honoring the roles: while any portfolio holds the bond
     * ([hasPosition], checked via [PortfolioStore] by the caller) the row only loses its flag;
     * otherwise it is deleted.
     */
    suspend fun removeFromFavorites(bond: BondEntity, hasPosition: Boolean) {
        if (hasPosition) setFavorite(bond, false) else dao.delete(bond)
    }

    /**
     * Delete cache rows that hold no role: not favorites and not referenced by any portfolio
     * position or strategy draft ([keepingSymbols]). Called on portfolio reloads, not on every edit.
     */
    suspend fun purgeOrphans(exchangeIDRaw: String, keepingSymbols: Set<String>) = database.withTransaction {
        dao.delete(dao.nonFavorites(exchangeIDRaw).filter { it.symbol !in keepingSymbols })
    }

    /** Persist an explicit ordering after a drag-to-reorder (see [WatchlistStore.reorder]). */
    suspend fun reorder(ordered: List<BondEntity>) =
        dao.update(ordered.mapIndexed { index, bond -> bond.copy(sortOrder = index) })

    suspend fun update(bond: BondEntity) = dao.update(bond)

    suspend fun delete(bond: BondEntity) = dao.delete(bond)
}

/** JSON shape for one cached payment. */
@Serializable
private data class BondCashFlowDTO(
    val date: Long,
    val amount: String,
    val kind: String,
    val estimated: Boolean? = null,
)

private val CashFlowJson = Json { ignoreUnknownKeys = true }

/** Decode the cached payment schedule. Empty when never fetched or unreadable. */
fun BondEntity.cashFlows(): List<BondCashFlow> {
    if (cashFlowsJSON.isEmpty()) return emptyList()
    val dtos = try {
        CashFlowJson.decodeFromString<List<BondCashFlowDTO>>(cashFlowsJSON)
    } catch (_: SerializationException) {
        return emptyList()
    }
    return dtos.mapNotNull { dto ->
        val amount = dto.amount.toBigDecimalOrNull() ?: return@mapNotNull null
        BondCashFlow(
            date = Instant.ofEpochMilli(dto.date),
            amount = amount,
            kind = if (dto.kind == "principal") BondCashFlow.Kind.PRINCIPAL else BondCashFlow.Kind.COUPON,
            isEstimated = dto.estimated ?: false,
        )
    }
}

/** A copy of this row carrying the schedule. Persist through [BondStore.saveCashFlows]. */
fun BondEntity.withCashFlows(flows: List<BondCashFlow>): BondEntity {
    val dtos = flows.map { flow ->
        BondCashFlowDTO(
            date = flow.date.toEpochMilli(),
            amount = flow.amount.toString(),
            kind = if (flow.kind == BondCashFlow.Kind.PRINCIPAL) "principal" else "coupon",
            estimated = if (flow.isEstimated) true else null,
        )
    }
    return copy(cashFlowsJSON = CashFlowJson.encodeToString(dtos))
}
