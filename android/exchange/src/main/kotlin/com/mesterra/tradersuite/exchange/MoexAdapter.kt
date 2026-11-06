package com.mesterra.tradersuite.exchange

import com.mesterra.tradersuite.core.ContractSpec
import com.mesterra.tradersuite.core.bonds.BondCashFlow
import java.math.BigDecimal
import java.time.Duration
import java.time.Instant
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * MOEX over the public ISS API: FORTS futures, the stock-market bonds and FORTS options.
 * Field mappings are in the root CLAUDE.md.
 */
class MoexAdapter(private val client: ISSClient = ISSClient()) :
    ExchangeAdapter,
    BondProviding by MoexBonds(client),
    OptionChainProviding by MoexOptions(client) {

    override val exchangeID: ExchangeID = ExchangeID.MOEX

    override suspend fun fetchInstruments(): List<InstrumentSummary> {
        val document = client.fetchDocument(
            "engines/futures/markets/forts/securities.json",
            listOf(
                "iss.meta" to "off",
                "iss.only" to "securities",
                "securities.columns" to "SECID,SHORTNAME,ASSETCODE,LASTTRADEDATE,SECTYPE",
            ),
        )
        return MoexParsing.parseInstruments(document)
    }

    override suspend fun fetchSpec(symbol: String): ContractSpec {
        val document = client.fetchDocument(
            "engines/futures/markets/forts/securities/$symbol.json",
            listOf("iss.meta" to "off"),
        )
        return MoexParsing.parseSpec(document, symbol)
    }
}

/** MOEX bond market over ISS (`engines/stock/markets/bonds`). */
private class MoexBonds(private val client: ISSClient) : BondProviding {

    override suspend fun fetchBonds(): List<BondSummary> {
        // No `iss.only`: the `marketdata` block rides along and provides current prices for the list.
        val document = client.fetchDocument(
            "$BONDS_PATH/securities.json",
            listOf(
                "iss.meta" to "off",
                "securities.columns" to BOND_COLUMNS,
                "marketdata.columns" to PRICE_COLUMNS,
            ),
        )
        return MoexBondParsing.parseBonds(document)
    }

    override suspend fun fetchBondPrices(symbols: List<String>): Map<String, BondPrice> {
        if (symbols.isEmpty()) return emptyMap()
        // `securities=` filters the market table server-side (verified live: ~0.8s vs ~12s for the list).
        val document = client.fetchDocument(
            "$BONDS_PATH/securities.json",
            listOf(
                "iss.meta" to "off",
                "securities" to symbols.joinToString(","),
                "securities.columns" to "SECID",
                "marketdata.columns" to PRICE_COLUMNS,
            ),
        )
        return MoexBondParsing.parsePrices(document)
    }

    override suspend fun fetchBond(symbol: String): BondSummary? {
        val document = client.fetchDocument(
            "$BONDS_PATH/securities/$symbol.json",
            listOf(
                "iss.meta" to "off",
                "iss.only" to "securities",
                "securities.columns" to BOND_COLUMNS,
            ),
        )
        return MoexBondParsing.parseBonds(document).firstOrNull()
    }

    override suspend fun fetchBondSchedule(symbol: String): BondSchedule {
        // `bondization` is paginated (limit <= 100); page until a short page.
        val limit = 100
        var start = 0
        val flows = ArrayList<BondCashFlow>()
        var undetermined = 0
        var lastKnownCoupon: BigDecimal? = null
        while (true) {
            val document = client.fetchDocument(
                "securities/$symbol/bondization.json",
                listOf("iss.meta" to "off", "limit" to limit.toString(), "start" to start.toString()),
            )
            val page = MoexBondParsing.parseCashFlows(document, lastKnownCoupon)
            flows += page.flows
            undetermined += page.undeterminedCoupons
            lastKnownCoupon = page.lastKnownCouponValue ?: lastKnownCoupon
            if (page.rowCount < limit) break
            start += limit
        }
        return BondSchedule(flows.sortedBy { it.date }, hasUndeterminedCoupons = undetermined > 0)
    }

    private companion object {
        const val BONDS_PATH = "engines/stock/markets/bonds"

        /** Columns shared by the market list and the per-security endpoint. */
        const val BOND_COLUMNS = "SECID,ISIN,SHORTNAME,FACEVALUE,FACEUNIT,COUPONVALUE," +
            "COUPONPERCENT,COUPONPERIOD,NEXTCOUPON,MATDATE,OFFERDATE," +
            "BUYBACKPRICE,ACCRUEDINT,LISTLEVEL,SECTYPE"
        const val PRICE_COLUMNS = "SECID,LAST,MARKETPRICE,LASTTOPREVPRICE"
    }
}

/**
 * The whole FORTS options board, cached — MOEX cannot filter it server-side, so underlyings and
 * every chain slice come from ONE heavy fetch. Concurrent callers wait for the same fetch.
 */
internal class OptionBoardCache(
    private val maxAge: Duration = Duration.ofMinutes(5),
    private val clock: () -> Instant = Instant::now,
) {
    private val mutex = Mutex()
    private var cached: Pair<List<OptionSummary>, Instant>? = null

    /** The cached board while fresh, else the result of [fetch] (cached; failures are not). */
    suspend fun board(fetch: suspend () -> List<OptionSummary>): List<OptionSummary> = mutex.withLock {
        cached?.let { (board, at) ->
            if (Duration.between(at, clock()) < maxAge) return@withLock board
        }
        fetch().also { cached = it to clock() }
    }
}

/** MOEX FORTS options over ISS (`engines/futures/markets/options`). */
private class MoexOptions(private val client: ISSClient) : OptionChainProviding {
    private val boardCache = OptionBoardCache()

    override suspend fun fetchOptionUnderlyings(): List<OptionUnderlying> =
        MoexOptionParsing.underlyings(board(), Instant.now())

    override suspend fun fetchOptionChain(underlyingAsset: String): List<OptionSummary> =
        board().filter { it.underlyingFamily == underlyingAsset }

    private suspend fun board(): List<OptionSummary> =
        // GOTCHA: ISS ignores an `assetcode` query parameter on this endpoint (verified live — the
        // full board comes back regardless), so the whole table is fetched once and cached;
        // underlyings and per-family chains are local slices. Only the needed columns are requested
        // to keep the payload manageable.
        boardCache.board {
            val document = client.fetchDocument(
                "engines/futures/markets/options/securities.json",
                listOf(
                    "iss.meta" to "off",
                    "iss.only" to "securities",
                    "securities.columns" to "SECID,SHORTNAME,OPTIONTYPE,STRIKE,UNDERLYINGASSET," +
                        "ASSETCODE,LASTTRADEDATE,MINSTEP,STEPPRICE,IMBUY,IMNP,BUYSELLFEE,EXERCISEFEE",
                ),
            )
            decodingOffMain { MoexOptionParsing.parseOptionChain(document) }
        }

    override suspend fun fetchUnderlyingPrice(symbol: String): BigDecimal? {
        // GOTCHA (verified live 2026-07-06): UNDERLYINGASSET is a FORTS futures SECID only for
        // futures-style options. Premium-style options sit on a SPOT underlying — a TQBR share
        // ("SBER"), a CETS pair ("USD000UTSTOM", "GLDRUB_TOM") or the IMOEX index — so the price is
        // resolved by probing the markets in likelihood order. Spot markets list several boards per
        // security (odd lots first!), hence the board-scoped paths. ISS silently drops unknown
        // requested columns, which lets one column set serve every market.
        val paths = listOf(
            "engines/futures/markets/forts/securities/$symbol.json",
            "engines/stock/markets/shares/boards/TQBR/securities/$symbol.json",
            "engines/currency/markets/selt/boards/CETS/securities/$symbol.json",
            "engines/stock/markets/index/securities/$symbol.json",
        )
        val query = listOf(
            "iss.meta" to "off",
            "iss.only" to "securities,marketdata",
            "securities.columns" to "SECID,LASTSETTLEPRICE,PREVSETTLEPRICE,PREVPRICE",
            "marketdata.columns" to "SECID,LAST,CURRENTVALUE",
        )
        for (path in paths) {
            val document = try {
                client.fetchDocument(path, query)
            } catch (_: ExchangeError) {
                continue
            }
            MoexOptionParsing.parseUnderlyingPrice(document)?.let { return it }
        }
        return null
    }
}
