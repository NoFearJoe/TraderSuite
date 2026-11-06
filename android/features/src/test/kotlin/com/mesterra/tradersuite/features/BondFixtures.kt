package com.mesterra.tradersuite.features

import com.mesterra.tradersuite.core.ContractSpec
import com.mesterra.tradersuite.core.bonds.BondCashFlow
import com.mesterra.tradersuite.core.bonds.YieldCompounding
import com.mesterra.tradersuite.exchange.BondCategory
import com.mesterra.tradersuite.exchange.BondPrice
import com.mesterra.tradersuite.exchange.BondProviding
import com.mesterra.tradersuite.exchange.BondSchedule
import com.mesterra.tradersuite.exchange.BondSummary
import com.mesterra.tradersuite.exchange.ExchangeAdapter
import com.mesterra.tradersuite.exchange.ExchangeError
import com.mesterra.tradersuite.exchange.ExchangeID
import com.mesterra.tradersuite.exchange.InstrumentSummary
import java.math.BigDecimal
import java.time.Instant

/** A MOEX-like adapter with a fixed bond list and schedules. */
class FakeBondAdapter(
    val list: List<BondSummary> = emptyList(),
    val flowsBySymbol: Map<String, List<BondCashFlow>> = emptyMap(),
    /** Symbols whose schedule reports not-yet-determined coupons (floaters). */
    val undeterminedSymbols: Set<String> = emptySet(),
    override val yieldCompounding: YieldCompounding = YieldCompounding.ANNUAL,
) : ExchangeAdapter, BondProviding {
    override val exchangeID = ExchangeID.MOEX
    var listFetches = 0

    override suspend fun fetchInstruments(): List<InstrumentSummary> = emptyList()
    override suspend fun fetchSpec(symbol: String): ContractSpec = throw ExchangeError.InstrumentNotFound(symbol)
    override suspend fun fetchBonds(): List<BondSummary> {
        listFetches += 1
        return list
    }

    override suspend fun fetchBondPrices(symbols: List<String>): Map<String, BondPrice> =
        list.filter { it.symbol in symbols && it.lastPricePercent != null }
            .associate { it.symbol to BondPrice(it.lastPricePercent!!, it.priceChangePercent) }

    override suspend fun fetchBond(symbol: String): BondSummary? = list.firstOrNull { it.symbol == symbol }
    override suspend fun fetchBondSchedule(symbol: String) =
        BondSchedule(flowsBySymbol[symbol].orEmpty(), symbol in undeterminedSymbols)
}

fun bondSummary(
    symbol: String = "SU26238RMFS4",
    name: String = "ОФЗ 26238",
    isin: String? = "RU000A1038V6",
    faceValue: BigDecimal = d("1000"),
    couponValue: BigDecimal? = d("35.4"),
    couponPercent: BigDecimal? = d("7.1"),
    couponPeriodDays: Int? = 182,
    nextCoupon: Instant? = at(1_790_000_000),
    maturity: Instant? = at(2_250_000_000),
    accrued: BigDecimal? = d("17.7"),
    listingLevel: Int? = 1,
    lastPricePercent: BigDecimal? = null,
    priceChangePercent: BigDecimal? = null,
) = BondSummary(
    symbol, isin, name, faceValue, "RUB", couponValue, couponPercent, couponPeriodDays, nextCoupon, maturity,
    null, null, accrued, listingLevel, BondCategory.GOVERNMENT, lastPricePercent, priceChangePercent,
)

fun coupon(date: Instant, amount: String) = BondCashFlow(date, d(amount), BondCashFlow.Kind.COUPON)

fun principal(date: Instant, amount: String) = BondCashFlow(date, d(amount), BondCashFlow.Kind.PRINCIPAL)
