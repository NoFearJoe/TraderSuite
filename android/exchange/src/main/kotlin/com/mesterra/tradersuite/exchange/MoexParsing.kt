package com.mesterra.tradersuite.exchange

import com.mesterra.tradersuite.core.ContractSpec
import com.mesterra.tradersuite.core.bonds.BondCashFlow
import com.mesterra.tradersuite.core.options.OptionType
import java.math.BigDecimal
import java.time.DateTimeException
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/**
 * Pure functions that map ISS FORTS documents to domain types. Field mapping verified against the
 * FORTS `securities` block; see the root CLAUDE.md.
 */
internal object MoexParsing {
    val moscow: ZoneId = ZoneId.of("Europe/Moscow")

    /** Parses "YYYY-MM-DD" as a Moscow-time date; null for anything else, "0000-00-00" included. */
    fun parseDate(string: String): Instant? {
        val parts = string.split("-")
        if (parts.size != 3) return null
        val year = parts[0].toIntOrNull() ?: return null
        val month = parts[1].toIntOrNull() ?: return null
        val day = parts[2].toIntOrNull() ?: return null
        return try {
            LocalDate.of(year, month, day).atStartOfDay(moscow).toInstant()
        } catch (_: DateTimeException) {
            null
        }
    }

    fun parseInstruments(document: ISSDocument): List<InstrumentSummary> {
        val block = document["securities"] ?: return emptyList()
        return block.rows().mapNotNull { row ->
            val secid = row["SECID"]?.stringValue?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            InstrumentSummary(
                symbol = secid,
                family = row["ASSETCODE"]?.stringValue ?: secid,
                displayName = row["SHORTNAME"]?.stringValue ?: secid,
                isPerpetual = false, // all MOEX FORTS contracts are dated
                expiration = row["LASTTRADEDATE"]?.stringValue?.let(::parseDate),
            )
        }
    }

    fun parseSpec(document: ISSDocument, symbol: String): ContractSpec {
        // INITIALMARGIN / STEPPRICE live in `securities`; merge with `marketdata` defensively in
        // case a field moves between blocks.
        val merged = HashMap<String, ISSValue>()
        for (blockName in listOf("securities", "marketdata")) {
            val block = document[blockName] ?: continue
            for (row in block.rows()) {
                val rowSecid = row["SECID"]?.stringValue
                if (rowSecid == null || rowSecid == symbol) merged.putAll(row.nonNullCells())
            }
        }
        val minStep = merged["MINSTEP"]?.decimalValue
        val stepPrice = merged["STEPPRICE"]?.decimalValue
        if (minStep == null || stepPrice == null) {
            throw ExchangeError.Decoding("Missing MINSTEP/STEPPRICE for $symbol")
        }
        return ContractSpec(
            symbol = symbol,
            minStep = minStep,
            stepPrice = stepPrice,
            initialMargin = merged["INITIALMARGIN"]?.decimalValue ?: BigDecimal.ZERO,
            exchangeFeePerSide = merged["BUYSELLFEE"]?.decimalValue ?: BigDecimal.ZERO,
        )
    }

    /** Nearest non-expired contract for a family — the rollover target. */
    fun frontContract(instruments: List<InstrumentSummary>, family: String, now: Instant): InstrumentSummary? =
        InstrumentSelection.frontContract(instruments, family, now)
}

/**
 * Pure functions mapping ISS bond documents to domain types. The list contains one row per trading
 * board — the same SECID repeats — so rows are deduplicated by SECID keeping the first occurrence.
 * Schedules come from `securities/{secid}/bondization` (blocks `coupons` + `amortizations`,
 * lowercase columns).
 */
internal object MoexBondParsing {

    /**
     * Verified MOEX SECTYPE codes on the bonds market: 3 = ОФЗ, 4 = субфедеральные,
     * C = муниципальные, 6 = корпоративные, 7 = МФО, 8 = биржевые.
     */
    fun category(secType: String?): BondCategory? = when (secType) {
        "3" -> BondCategory.GOVERNMENT
        "4", "C" -> BondCategory.REGIONAL
        "6", "7", "8" -> BondCategory.CORPORATE
        else -> null
    }

    /** ISS uses the legacy "SUR" code for the ruble — normalize to ISO "RUB". */
    fun normalizeCurrency(raw: String?): String =
        if (raw.isNullOrEmpty() || raw == "SUR") "RUB" else raw

    /** ISS marks "no date" as "0000-00-00" — treat those as null. */
    fun parseOptionalDate(value: ISSValue?): Instant? {
        val string = value?.stringValue ?: return null
        return if (string.startsWith("0000")) null else MoexParsing.parseDate(string)
    }

    /**
     * Per-SECID market prices from the `marketdata` block (also one row per board — the first row
     * with a price wins). LAST = intraday last trade, MARKETPRICE = weighted average,
     * LASTTOPREVPRICE = day change in %.
     */
    fun parsePrices(document: ISSDocument): Map<String, BondPrice> {
        val block = document["marketdata"] ?: return emptyMap()
        val prices = HashMap<String, BondPrice>()
        for (row in block.rows()) {
            val secid = row["SECID"]?.stringValue ?: continue
            if (secid in prices) continue
            val price = row["LAST"]?.decimalValue ?: row["MARKETPRICE"]?.decimalValue ?: continue
            if (price.signum() <= 0) continue
            prices[secid] = BondPrice(price, row["LASTTOPREVPRICE"]?.decimalValue)
        }
        return prices
    }

    fun parseBonds(document: ISSDocument): List<BondSummary> {
        val block = document["securities"] ?: return emptyList()
        val prices = parsePrices(document)
        val seen = HashSet<String>()
        return block.rows().mapNotNull { row ->
            val secid = row["SECID"]?.stringValue?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            if (!seen.add(secid)) return@mapNotNull null
            val faceValue = row["FACEVALUE"]?.decimalValue?.takeIf { it.signum() > 0 } ?: return@mapNotNull null
            BondSummary(
                symbol = secid,
                isin = row["ISIN"]?.stringValue,
                displayName = row["SHORTNAME"]?.stringValue ?: secid,
                faceValue = faceValue,
                currencyCode = normalizeCurrency(row["FACEUNIT"]?.stringValue),
                couponValue = row["COUPONVALUE"]?.decimalValue,
                couponPercent = row["COUPONPERCENT"]?.decimalValue,
                couponPeriodDays = row["COUPONPERIOD"]?.decimalValue?.toInt(),
                nextCouponDate = parseOptionalDate(row["NEXTCOUPON"]),
                maturityDate = parseOptionalDate(row["MATDATE"]),
                offerDate = parseOptionalDate(row["OFFERDATE"]),
                buybackPrice = row["BUYBACKPRICE"]?.decimalValue,
                accruedInterest = row["ACCRUEDINT"]?.decimalValue,
                listingLevel = row["LISTLEVEL"]?.decimalValue?.toInt(),
                category = category(row["SECTYPE"]?.stringValue),
                lastPricePercent = prices[secid]?.percent,
                priceChangePercent = prices[secid]?.changePercent,
            )
        }
    }

    /**
     * One page of a `bondization` document. [rowCount] is the raw row count (needed for paging).
     * Coupons with a not-yet-determined value (floaters) are counted in [undeterminedCoupons] and,
     * when an earlier coupon value is known, emitted as ESTIMATED flows carrying that value —
     * dropping them entirely hid the payments and understated yields.
     * [lastKnownCouponValue] carries the estimation seed to the next page.
     */
    data class CashFlowPage(
        val flows: List<BondCashFlow>,
        val rowCount: Int,
        val undeterminedCoupons: Int,
        val lastKnownCouponValue: BigDecimal?,
    )

    fun parseCashFlows(document: ISSDocument, previousKnownCouponValue: BigDecimal? = null): CashFlowPage {
        val flows = ArrayList<BondCashFlow>()
        var rowCount = 0
        var undetermined = 0
        var lastKnown = previousKnownCouponValue

        document["coupons"]?.rows()?.let { rows ->
            rowCount = maxOf(rowCount, rows.size)
            for (row in rows) {
                val date = parseOptionalDate(row["coupondate"]) ?: continue
                val amount = (row["value_rub"] ?: row["value"])?.decimalValue
                if (amount != null) {
                    lastKnown = amount
                    flows += BondCashFlow(date, amount, BondCashFlow.Kind.COUPON)
                } else {
                    undetermined += 1
                    lastKnown?.let { estimate ->
                        flows += BondCashFlow(date, estimate, BondCashFlow.Kind.COUPON, isEstimated = true)
                    }
                }
            }
        }
        document["amortizations"]?.rows()?.let { rows ->
            rowCount = maxOf(rowCount, rows.size)
            for (row in rows) {
                val date = parseOptionalDate(row["amortdate"]) ?: continue
                val amount = (row["value_rub"] ?: row["value"])?.decimalValue ?: continue
                flows += BondCashFlow(date, amount, BondCashFlow.Kind.PRINCIPAL)
            }
        }
        return CashFlowPage(flows, rowCount, undetermined, lastKnown)
    }
}

/** Pure functions mapping ISS FORTS option documents to domain types. See the root CLAUDE.md. */
internal object MoexOptionParsing {

    /**
     * The underlying price from a single-security document of ANY market (futures, TQBR share,
     * CETS pair, index): the live trade/value first, else yesterday's settlement/close. Rows are
     * scanned in order, so pass board-scoped documents when a market lists several boards.
     */
    fun parseUnderlyingPrice(document: ISSDocument): BigDecimal? {
        document["marketdata"]?.rows()?.forEach { row ->
            val live = row["LAST"]?.decimalValue ?: row["CURRENTVALUE"]?.decimalValue
            if (live != null && live.signum() > 0) return live
        }
        document["securities"]?.rows()?.forEach { row ->
            val settled = row["LASTSETTLEPRICE"]?.decimalValue
                ?: row["PREVSETTLEPRICE"]?.decimalValue
                ?: row["PREVPRICE"]?.decimalValue
            if (settled != null && settled.signum() > 0) return settled
        }
        return null
    }

    fun parseOptionChain(document: ISSDocument): List<OptionSummary> {
        val block = document["securities"] ?: return emptyList()
        return block.rows().mapNotNull { row ->
            val secid = row["SECID"]?.stringValue?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            val type = optionType(row["OPTIONTYPE"]?.stringValue) ?: return@mapNotNull null
            val strike = row["STRIKE"]?.decimalValue?.takeIf { it.signum() > 0 } ?: return@mapNotNull null
            val underlying = row["UNDERLYINGASSET"]?.stringValue ?: return@mapNotNull null
            OptionSummary(
                symbol = secid,
                displayName = row["SHORTNAME"]?.stringValue ?: secid,
                type = type,
                strike = strike,
                underlyingSymbol = underlying,
                underlyingFamily = row["ASSETCODE"]?.stringValue ?: underlying,
                expiration = row["LASTTRADEDATE"]?.stringValue?.let(MoexParsing::parseDate),
                minStep = row["MINSTEP"]?.decimalValue ?: BigDecimal.ONE,
                stepPrice = row["STEPPRICE"]?.decimalValue ?: BigDecimal.ONE,
                marginBuy = row["IMBUY"]?.decimalValue,
                marginSell = row["IMNP"]?.decimalValue,
                exchangeFeePerSide = row["BUYSELLFEE"]?.decimalValue ?: BigDecimal.ZERO,
                exerciseFee = row["EXERCISEFEE"]?.decimalValue ?: BigDecimal.ZERO,
            )
        }
    }

    private fun optionType(raw: String?): OptionType? = when (raw) {
        "C" -> OptionType.CALL
        "P" -> OptionType.PUT
        else -> null
    }

    /**
     * The board grouped by underlying family, most-traded first (the busiest underlyings list the
     * most strikes), then by code for a stable order.
     */
    fun underlyings(board: List<OptionSummary>, now: Instant): List<OptionUnderlying> =
        board.groupBy { it.underlyingFamily }
            .map { (family, options) ->
                val expirations = options.mapNotNull { it.expiration }.toSet()
                OptionUnderlying(
                    family = family,
                    displayName = family,
                    optionCount = options.size,
                    expirationCount = expirations.size,
                    nearestExpiration = expirations.filter { it >= now }.minOrNull(),
                )
            }
            .sortedWith(compareByDescending<OptionUnderlying> { it.optionCount ?: 0 }.thenBy { it.family })
}
