package com.mesterra.tradersuite.features

import android.content.Context
import androidx.room.Room
import com.mesterra.tradersuite.core.ContractSpec
import com.mesterra.tradersuite.core.bonds.BondCashFlow
import com.mesterra.tradersuite.core.options.OptionType
import com.mesterra.tradersuite.exchange.BondPrice
import com.mesterra.tradersuite.exchange.BondProviding
import com.mesterra.tradersuite.exchange.BondSchedule
import com.mesterra.tradersuite.exchange.BondSummary
import com.mesterra.tradersuite.exchange.ExchangeAdapter
import com.mesterra.tradersuite.exchange.ExchangeError
import com.mesterra.tradersuite.exchange.ExchangeID
import com.mesterra.tradersuite.exchange.ExchangeRegistry
import com.mesterra.tradersuite.exchange.InstrumentSummary
import com.mesterra.tradersuite.exchange.OptionChainProviding
import com.mesterra.tradersuite.exchange.OptionSummary
import com.mesterra.tradersuite.exchange.OptionUnderlying
import com.mesterra.tradersuite.persistence.DepositAssetClass
import com.mesterra.tradersuite.persistence.TraderSuiteDatabase
import java.math.BigDecimal
import java.math.RoundingMode
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.UUID

/**
 * A seeded, offline environment for the Google Play screenshots, the Android twin of iOS's
 * `ScreenshotSupport.swift`: the same demo instruments, deposits, journal, bond portfolio and gold
 * options, driven by `app/src/androidTest/.../ScreenshotTest.kt` and `android/scripts/screenshots.sh`.
 * Reached only from a debug build's launch intent; a normal launch never touches it.
 *
 * Every language showcases its region's exchanges, as on iOS: RU = MOEX everywhere; DE/FR/IT = EUREX
 * futures + German federal bonds + US options; everyone else = CME futures + US Treasuries + US options.
 *
 * Unlike iOS the dates are relative to today, so the shots never show an expired contract: the futures
 * expire in the next quarterly month (at least a month away) and the symbols follow that month.
 */
object ScreenshotDemo {
    /** Launch-intent extras read by `MainActivity` in debug builds. */
    const val EXTRA_ENABLED = "screenshots"
    const val EXTRA_TAB = "screenshots.tab"

    /** The seeded gold call's uniform symbol: the test taps `optionCell.DEMO-GOLD-HERO` in any language. */
    const val HERO_OPTION_SYMBOL = "DEMO-GOLD-HERO"

    /**
     * A fresh in-memory environment, seeded and opened on [tab] (an [AppTab.rawValue]). Blocks while
     * seeding: it runs once per launch, before the first frame, which must already show the data.
     */
    fun makeEnvironment(context: Context, tab: String?, now: Instant = Instant.now()): AppEnvironment {
        val language = context.resources.configuration.locales[0].language
        val catalog = DemoCatalog(language, now)
        val database = Room.inMemoryDatabaseBuilder(context.applicationContext, TraderSuiteDatabase::class.java).build()
        val preferences = InMemoryKeyValueStore()
        val env = AppEnvironment(
            database = database,
            registry = catalog.registry(),
            preferences = preferences,
            // PRO, so no paywall or cap is in frame (iOS: -UITestProUnlocked).
            subscriptions = SubscriptionStatus { true },
            isDemo = true,
        )
        kotlinx.coroutines.runBlocking { DemoSeed(env, catalog, context, now).populate() }
        AppTab.entries.firstOrNull { it.rawValue == tab }?.let { env.router.selectedTab = it }
        return env
    }
}

private fun dec(text: String) = BigDecimal(text)
private fun dec(value: Int) = BigDecimal(value)

private class DemoInstrument(val family: String, val symbol: String, val name: String, val spec: ContractSpec)

private class DemoExchange(
    val id: ExchangeID,
    val expiration: Instant,
    val deposits: List<Pair<Int, BigDecimal>>,
    val instruments: List<DemoInstrument>,
    val heroSymbol: String,
) {
    val currency get() = id.currencyCode
}

private class DemoOptionMarket(
    val exchange: ExchangeID,
    val family: String,
    val boardDisplayName: String,
    val underlyingSymbol: String,
    val underlyingPriceText: String,
    val expiration: Instant,
    val chain: List<OptionSummary>,
    val heroPremiumText: String,
    val strategyLegs: List<Triple<String, String, Boolean>>,
    val pointValueText: String,
)

private class DemoBond(
    val symbol: String,
    val isin: String,
    val name: String,
    val faceValue: BigDecimal,
    val couponValue: BigDecimal,
    val couponPercent: BigDecimal,
    val couponPeriodDays: Int,
    val nextCoupon: Instant,
    val maturity: Instant,
    val quantity: Int,
    val priceText: String,
) {
    val price get() = dec(priceText)

    /** Coupons every period from [nextCoupon] until maturity, plus the principal on the maturity date. */
    fun flows(): List<BondCashFlow> = buildList {
        var date = nextCoupon
        while (date < maturity) {
            add(BondCashFlow(date, couponValue, BondCashFlow.Kind.COUPON))
            date += Duration.ofDays(couponPeriodDays.toLong())
        }
        add(BondCashFlow(maturity, couponValue, BondCashFlow.Kind.COUPON))
        add(BondCashFlow(maturity, faceValue, BondCashFlow.Kind.PRINCIPAL))
    }

    fun summary(currency: String) = BondSummary(
        symbol = symbol, isin = isin, displayName = name, faceValue = faceValue, currencyCode = currency,
        couponValue = couponValue, couponPercent = couponPercent, couponPeriodDays = couponPeriodDays,
        nextCouponDate = nextCoupon, maturityDate = maturity, offerDate = null, buybackPrice = null,
        accruedInterest = couponValue.divide(dec(2)), listingLevel = 1,
        category = com.mesterra.tradersuite.exchange.BondCategory.GOVERNMENT,
        lastPricePercent = price.multiply(dec(100)).divide(faceValue, 4, RoundingMode.HALF_UP),
    )
}

private class DemoBondMarket(val exchange: ExchangeID, val bonds: List<DemoBond>, val budget: BigDecimal)

/** The demo data of one language, mirroring iOS's `DemoCatalog`. */
private class DemoCatalog(language: String, private val now: Instant) {
    private val region = when (language) {
        "ru" -> "ru"
        "de", "fr", "it" -> "eu"
        else -> "us"
    }

    /** Midnight of a calendar day in [zone]: how the app reads contract dates. */
    private fun date(day: LocalDate, zone: ZoneId): Instant = day.atStartOfDay(zone).toInstant()

    private fun today(zone: ZoneId): LocalDate = now.atZone(zone).toLocalDate()

    /** The 15th of the first quarterly month at least a month away. */
    private fun expiryDay(zone: ZoneId): LocalDate {
        var month = today(zone).plusMonths(1).withDayOfMonth(15)
        while (month.monthValue % 3 != 0) month = month.plusMonths(1)
        return month
    }

    private val monthCodes = "FGHJKMNQUVXZ"

    // MARK: Futures

    val futures: DemoExchange = when (region) {
        "ru" -> {
            val day = expiryDay(ExchangeID.MOEX.zone)
            val suffix = "-${day.monthValue}.${day.year % 100}"
            fun inst(family: String, name: String, step: String, price: String, margin: Int, fee: String) =
                DemoInstrument(family, family + suffix, name, ContractSpec(family + suffix, dec(step), dec(price), dec(margin), dec(fee)))
            DemoExchange(
                ExchangeID.MOEX, date(day, ExchangeID.MOEX.zone),
                listOf(R.string.demo_deposit_main to dec(500_000), R.string.demo_deposit_secondary to dec(150_000)),
                listOf(
                    inst("Si", "Доллар-рубль", "1", "1", 12_000, "0.5"),
                    inst("RTS", "Индекс РТС", "10", "13", 22_000, "1"),
                    inst("BR", "Нефть Brent", "0.01", "7", 18_000, "1"),
                    inst("GAZR", "Газпром", "1", "1", 3_000, "0.5"),
                    inst("SBRF", "Сбербанк", "1", "1", 4_000, "0.5"),
                ),
                heroSymbol = "Si$suffix",
            )
        }
        "eu" -> {
            val day = expiryDay(ExchangeID.EUREX.zone)
            val suffix = "${monthCodes[day.monthValue - 1]}${day.year % 100}"
            fun inst(family: String, name: String, step: String, price: Int, margin: Int, fee: String) =
                DemoInstrument(family, family + suffix, name, ContractSpec(family + suffix, dec(step), dec(price), dec(margin), dec(fee)))
            DemoExchange(
                ExchangeID.EUREX, date(day, ExchangeID.EUREX.zone),
                listOf(R.string.demo_deposit_main to dec(100_000), R.string.demo_deposit_secondary to dec(25_000)),
                listOf(
                    inst("FESX", "EURO STOXX 50", "1", 10, 3_500, "0.5"),
                    inst("FDAX", "DAX", "1", 25, 18_000, "0.5"),
                    inst("FDXS", "Mini-DAX", "1", 5, 3_600, "0.3"),
                    inst("FGBL", "Euro-Bund", "0.01", 10, 2_400, "0.4"),
                    inst("FGBM", "Euro-Bobl", "0.01", 10, 1_300, "0.4"),
                ),
                heroSymbol = "FESX$suffix",
            )
        }
        else -> cmeFutures()
    }

    private fun cmeFutures(): DemoExchange {
        val day = expiryDay(ExchangeID.CME.zone)
        val suffix = "${monthCodes[day.monthValue - 1]}${day.year % 10}"
        fun inst(family: String, name: String, step: String, price: String, margin: Int, fee: String) =
            DemoInstrument(family, family + suffix, name, ContractSpec(family + suffix, dec(step), dec(price), dec(margin), dec(fee)))
        return DemoExchange(
            ExchangeID.CME, date(day, ExchangeID.CME.zone),
            listOf(R.string.demo_deposit_main to dec(150_000), R.string.demo_deposit_secondary to dec(40_000)),
            listOf(
                inst("ES", "E-mini S&P 500", "0.25", "12.5", 13_200, "2.32"),
                inst("NQ", "E-mini Nasdaq-100", "0.25", "5", 19_000, "2.32"),
                inst("CL", "Crude Oil WTI", "0.01", "10", 6_500, "2.5"),
                inst("GC", "Gold", "0.1", "10", 11_000, "2.5"),
                inst("MES", "Micro E-mini S&P 500", "0.25", "1.25", 1_320, "0.62"),
            ),
            heroSymbol = "ES$suffix",
        )
    }

    // MARK: Options (gold)

    val options: DemoOptionMarket = if (region == "ru") moexGold() else cboeGold()

    private fun moexGold(): DemoOptionMarket {
        val zone = ExchangeID.MOEX.zone
        val day = expiryDay(zone).plusDays(2)
        val expiration = date(day, zone)
        val underlying = "GOLD-${day.monthValue}.${day.year % 100}"
        val code = day.format(DateTimeFormatter.ofPattern("ddMMyy"))
        // (strike, call premium, put premium) around futures 3345.
        val rows = listOf(
            Triple(3200, "168.4", "23.1"), Triple(3250, "127.9", "32.4"), Triple(3300, "92.6", "47.0"),
            Triple(3350, "63.8", "68.0"), Triple(3400, "41.9", "95.9"), Triple(3450, "26.2", "129.9"),
            Triple(3500, "15.7", "169.1"),
        )
        val chain = rows.flatMap { (strike, call, put) ->
            listOf(OptionType.CALL to call, OptionType.PUT to put).map { (type, premium) ->
                val letter = if (type == OptionType.CALL) "C" else "P"
                OptionSummary(
                    symbol = if (type == OptionType.CALL && strike == 3400) ScreenshotDemo.HERO_OPTION_SYMBOL else "GOLD-$letter-$strike",
                    displayName = "${underlying}M$code${letter}A $strike",
                    type = type,
                    strike = dec(strike),
                    underlyingSymbol = underlying,
                    underlyingFamily = "GOLD",
                    expiration = expiration,
                    minStep = dec("0.1"),
                    stepPrice = dec(8),
                    marginBuy = dec(premium).multiply(dec(28)).setScale(0, RoundingMode.HALF_UP),
                    marginSell = dec(46_000),
                    exchangeFeePerSide = BigDecimal.ONE,
                    exerciseFee = BigDecimal.ONE,
                )
            }
        }
        return DemoOptionMarket(
            ExchangeID.MOEX, "GOLD", "Золото", underlying, "3345.1", expiration, chain,
            heroPremiumText = "41.9",
            strategyLegs = listOf(Triple("3300", "92.6", true), Triple("3400", "41.9", false)),
            pointValueText = "80",
        )
    }

    private fun cboeGold(): DemoOptionMarket {
        val zone = ExchangeID.CME.zone
        val day = expiryDay(zone).plusDays(3)
        val expiration = date(day, zone)
        // (strike, call premium, put premium) around spot 309.85.
        val rows = listOf(
            Triple(290, "23.9", "3.1"), Triple(295, "20.1", "4.2"), Triple(300, "16.6", "5.6"),
            Triple(305, "13.4", "7.4"), Triple(310, "10.6", "9.5"), Triple(315, "8.2", "12.1"),
            Triple(320, "6.2", "15.1"), Triple(325, "4.6", "18.4"), Triple(330, "3.4", "22.1"),
        )
        val chain = rows.flatMap { (strike, call, put) ->
            listOf(OptionType.CALL to call, OptionType.PUT to put).map { (type, premium) ->
                val letter = if (type == OptionType.CALL) "C" else "P"
                OptionSummary(
                    symbol = if (type == OptionType.CALL && strike == 315) ScreenshotDemo.HERO_OPTION_SYMBOL else "GLD-$letter-$strike",
                    displayName = "GLD $strike $letter · $day",
                    type = type,
                    strike = dec(strike),
                    underlyingSymbol = "GLD",
                    underlyingFamily = "GLD",
                    expiration = expiration,
                    minStep = dec("0.01"),
                    stepPrice = BigDecimal.ONE,
                    marginBuy = null, // premium-style
                    marginSell = null,
                    exchangeFeePerSide = BigDecimal.ZERO,
                    exerciseFee = BigDecimal.ZERO,
                    referencePremium = dec(premium),
                )
            }
        }
        return DemoOptionMarket(
            ExchangeID.CME, "GLD", "SPDR Gold Shares", "GLD", "309.85", expiration, chain,
            heroPremiumText = "8.2",
            strategyLegs = listOf(Triple("305", "13.4", true), Triple("320", "6.2", false)),
            pointValueText = "100",
        )
    }

    // MARK: Bonds

    val bonds: DemoBondMarket = when (region) {
        "ru" -> {
            val zone = ExchangeID.MOEX.zone
            val today = today(zone)
            fun bond(symbol: String, isin: String, name: String, coupon: String, percent: String, nextIn: Long, maturity: LocalDate, qty: Int, price: String) =
                DemoBond(symbol, isin, name, dec(1000), dec(coupon), dec(percent), 182, date(today.plusDays(nextIn), zone), date(maturity, zone), qty, price)
            DemoBondMarket(
                ExchangeID.MOEX,
                listOf(
                    bond("SU26242RMFS0", "RU000A105RP3", "ОФЗ 26242", "44.88", "9", 27, LocalDate.of(2029, 8, 29), 15, "986.5"),
                    bond("SU26230RMFS1", "RU000A100EF5", "ОФЗ 26230", "38.39", "7.7", 62, LocalDate.of(2039, 3, 16), 12, "742"),
                    bond("SU26238RMFS4", "RU000A1038V6", "ОФЗ 26238", "35.40", "7.1", 104, LocalDate.of(2041, 5, 15), 10, "628"),
                ),
                dec(1_000_000),
            )
        }
        "eu" -> {
            val zone = ExchangeID.EUREX.zone
            val today = today(zone)
            fun bond(isin: String, name: String, coupon: String, nextIn: Long, maturity: LocalDate, qty: Int, price: String) =
                DemoBond(isin, isin, name, dec(100), dec(coupon), dec(coupon), 365, date(today.plusDays(nextIn), zone), date(maturity, zone), qty, price)
            DemoBondMarket(
                ExchangeID.EUREX,
                listOf(
                    bond("DE000BU2Z023", "Bund 2.6% 2034", "2.6", 40, LocalDate.of(2034, 8, 15), 25, "99.2"),
                    bond("DE000BU25026", "Bobl 2.4% 2029", "2.4", 95, LocalDate.of(2029, 10, 18), 30, "99.8"),
                    bond("DE000BU3Z005", "Bund 2.5% 2044", "2.5", 240, LocalDate.of(2044, 7, 4), 15, "94.5"),
                ),
                dec(25_000),
            )
        }
        else -> {
            val zone = ZoneId.of("America/New_York")
            val today = today(zone)
            fun bond(cusip: String, isin: String, name: String, coupon: String, percent: String, nextIn: Long, maturity: LocalDate, qty: Int, price: String) =
                DemoBond(cusip, isin, name, dec(100), dec(coupon), dec(percent), 182, date(today.plusDays(nextIn), zone), date(maturity, zone), qty, price)
            DemoBondMarket(
                ExchangeID.CME,
                listOf(
                    bond("91282CLF6", "US91282CLF66", "US Treasury 4.25% 2034", "2.125", "4.25", 9, LocalDate.of(2034, 11, 15), 40, "98.4"),
                    bond("91282CHT8", "US91282CHT88", "US Treasury 3.875% 2033", "1.9375", "3.875", 100, LocalDate.of(2033, 8, 15), 30, "96.1"),
                    bond("912810TZ1", "US912810TZ12", "US Treasury 4.5% 2036", "2.25", "4.5", 100, LocalDate.of(2036, 2, 15), 20, "101.2"),
                ),
                dec(50_000),
            )
        }
    }

    /**
     * One adapter per exchange; the one owning the bond market also provides bonds (the Android bonds
     * tab lists only bond-capable exchanges). A DE run gets EUREX plus a CME adapter for the US options.
     */
    fun registry(): ExchangeRegistry {
        val adapters = mutableListOf<ExchangeAdapter>()
        val futuresOptions = options.takeIf { it.exchange == futures.id }
        adapters += if (bonds.exchange == futures.id) DemoBondAdapter(futures, futuresOptions, bonds) else DemoAdapter(futures, futuresOptions)
        if (options.exchange != futures.id) adapters += DemoAdapter(cmeFutures(), options)
        return ExchangeRegistry(adapters)
    }
}

/** Serves the demo catalogue without any network, so captures are deterministic and work offline. */
private open class DemoAdapter(private val exchange: DemoExchange, private val options: DemoOptionMarket?) :
    ExchangeAdapter, OptionChainProviding {
    override val exchangeID: ExchangeID get() = exchange.id

    override suspend fun fetchInstruments(): List<InstrumentSummary> =
        exchange.instruments.map { InstrumentSummary(it.symbol, it.family, it.name, false, exchange.expiration) }

    override suspend fun fetchSpec(symbol: String): ContractSpec =
        exchange.instruments.firstOrNull { it.symbol == symbol }?.spec ?: throw ExchangeError.InstrumentNotFound(symbol)

    override suspend fun resolveFrontContract(family: String): ContractSpec =
        exchange.instruments.firstOrNull { it.family == family }?.spec ?: throw ExchangeError.InstrumentNotFound(family)

    override suspend fun fetchOptionUnderlyings(): List<OptionUnderlying> {
        val options = options ?: return emptyList()
        val expirations = options.chain.mapNotNull { it.expiration }.toSet()
        return listOf(OptionUnderlying(options.family, options.boardDisplayName, options.chain.size, expirations.size, expirations.minOrNull()))
    }

    override suspend fun fetchOptionChain(underlyingAsset: String): List<OptionSummary> =
        options?.takeIf { it.family == underlyingAsset }?.chain.orEmpty()

    override suspend fun fetchUnderlyingPrice(symbol: String): BigDecimal? =
        options?.takeIf { it.underlyingSymbol == symbol }?.let { dec(it.underlyingPriceText) }
}

private class DemoBondAdapter(exchange: DemoExchange, options: DemoOptionMarket?, private val market: DemoBondMarket) :
    DemoAdapter(exchange, options), BondProviding {
    private val currency = market.exchange.currencyCode

    override suspend fun fetchBonds(): List<BondSummary> = market.bonds.map { it.summary(currency) }

    override suspend fun fetchBondPrices(symbols: List<String>): Map<String, BondPrice> =
        market.bonds.filter { it.symbol in symbols }.associate { bond ->
            bond.symbol to BondPrice(bond.summary(currency).lastPricePercent!!, dec("0.12"))
        }

    override suspend fun fetchBond(symbol: String): BondSummary? =
        market.bonds.firstOrNull { it.symbol == symbol }?.summary(currency)

    override suspend fun fetchBondSchedule(symbol: String): BondSchedule =
        BondSchedule(market.bonds.firstOrNull { it.symbol == symbol }?.flows().orEmpty(), hasUndeterminedCoupons = false)
}

/** Fills the stores, as iOS's `ScreenshotSeed` does. */
private class DemoSeed(
    private val env: AppEnvironment,
    private val catalog: DemoCatalog,
    private val context: Context,
    private val now: Instant,
) {
    private fun string(id: Int) = context.getString(id)

    suspend fun populate() {
        val futures = catalog.futures
        env.selectedExchange = futures.id
        val mainDeposit = seedDeposits(futures)
        env.setSelectedDepositID(futures.id, mainDeposit)
        seedFutures(futures, mainDeposit)
        seedBonds(catalog.bonds)
        seedOptions(catalog.options)

        // Deterministic tab state: segments at their defaults, the markets the showcase seeded (this
        // also suppresses the first-visit region notices), onboarding done.
        with(env.preferences) {
            putString("onboarding.completed", "1")
            putString("futures.segment", "watchlist")
            putString("bonds.segment", "portfolios")
            putString("options.segment", "board")
            putString("bonds.exchange", catalog.bonds.exchange.rawValue)
            putString("options.exchange", catalog.options.exchange.rawValue)
            putString("bonds.portfolio.displayMode", "calendar")
            putString("bonds.regionNoticeShown", "1")
            putString("options.regionNoticeShown", "1")
        }
    }

    private suspend fun seedDeposits(ex: DemoExchange): UUID =
        ex.deposits.map { (name, balance) ->
            env.deposits.add(string(name), ex.id.rawValue, DepositAssetClass.FUTURES, balance, ex.currency, now)
        }.first().id

    // MARK: Futures tab

    private suspend fun seedFutures(ex: DemoExchange, mainDepositID: UUID) {
        // The full watchlist, hero first, with specs cached so the calculators work offline.
        val ordered = ex.instruments.mapIndexed { index, inst ->
            env.specCache.upsert(inst.spec, ex.id.rawValue, expiration = ex.expiration, now = now)
            env.watchlist.add(ex.id.rawValue, inst.family, inst.symbol, inst.name, ex.expiration, now = now.plusMillis(index.toLong()))
        }
        env.watchlist.reorder(ordered)

        // Pre-filled calculators, so the shots show a result.
        when (ex.id) {
            ExchangeID.MOEX -> {
                saveLot(ex, entry = "92000", stop = "91200", risk = "2")
                saveAveraging(ex, legEntry = "92500", newEntry = "91500", stop = "91000", risk = "2")
            }
            ExchangeID.EUREX -> {
                saveLot(ex, entry = "5410", stop = "5395", risk = "1")
                saveAveraging(ex, legEntry = "5430", newEntry = "5395", stop = "5380", risk = "1")
            }
            else -> {
                saveLot(ex, entry = "5600.00", stop = "5594.00", risk = "1")
                saveAveraging(ex, legEntry = "5600.00", newEntry = "5588.00", stop = "5580.00", risk = "1")
            }
        }
        seedJournal(ex, mainDepositID)
    }

    private suspend fun saveLot(ex: DemoExchange, entry: String, stop: String, risk: String) {
        val draft = LotCalcDraft(isLong = true, entryText = entry, stopText = stop, riskPreset = risk)
        env.calcDrafts.save(ex.id.rawValue, ex.heroSymbol, CalcKind.LOT.rawValue, DraftJson.encodeToString(draft), now)
    }

    private suspend fun saveAveraging(ex: DemoExchange, legEntry: String, newEntry: String, stop: String, risk: String) {
        val draft = AveragingCalcDraft(
            isLong = true,
            legs = listOf(AveragingLegDraft(legEntry, "1")),
            newEntryText = newEntry,
            stopText = stop,
            riskPreset = risk,
        )
        env.calcDrafts.save(ex.id.rawValue, ex.heroSymbol, CalcKind.AVERAGING.rawValue, DraftJson.encodeToString(draft), now)
    }

    private class DemoTrade(
        val family: String, val isLong: Boolean, val entry: String, val stop: String, val lots: Int,
        val exit: String?, val profit: Int?, val daysAgo: Long,
    )

    /** Two closed trades (a win and a loss) plus an open one, so the journal shows real-looking stats. */
    private suspend fun seedJournal(ex: DemoExchange, depositID: UUID) {
        val trades = when (ex.id) {
            ExchangeID.MOEX -> listOf(
                DemoTrade("Si", true, "90850", "90350", 3, "91750", 2_685, 6),
                DemoTrade("RTS", false, "113500", "114200", 2, "114200", -1_824, 3),
                DemoTrade("GAZR", true, "14850", "14650", 5, null, null, 1),
            )
            ExchangeID.EUREX -> listOf(
                DemoTrade("FESX", true, "5390", "5372", 2, "5424", 678, 6),
                DemoTrade("FDAX", true, "23890", "23800", 1, "23800", -2_251, 3),
                DemoTrade("FGBL", true, "129.45", "128.95", 3, null, null, 1),
            )
            else -> listOf(
                DemoTrade("ES", true, "5588", "5580", 2, "5612.5", 2_441, 6),
                DemoTrade("CL", false, "78.40", "79.10", 1, "79.10", -705, 3),
                DemoTrade("NQ", true, "20480", "20390", 1, null, null, 1),
            )
        }
        for (demo in trades) {
            val inst = ex.instruments.firstOrNull { it.family == demo.family } ?: continue
            val spec = inst.spec
            val opened = now - Duration.ofDays(demo.daysAgo)
            val entry = dec(demo.entry)
            val stop = dec(demo.stop)
            val adverseTicks = (entry - stop).abs().divide(spec.minStep)
            val trade = env.trades.add(
                exchangeIDRaw = ex.id.rawValue, family = demo.family, symbol = inst.symbol,
                depositID = depositID, currencyCode = ex.currency,
                directionRaw = if (demo.isLong) "long" else "short",
                entryPrice = entry, stopPrice = stop, lots = demo.lots,
                riskPercent = dec("0.02"),
                plannedRisk = adverseTicks * spec.stepPrice * dec(demo.lots),
                minStep = spec.minStep, stepPrice = spec.stepPrice,
                commissionRoundTripPerLot = spec.exchangeFeePerSide * dec(2),
                now = opened,
            )
            if (demo.exit != null && demo.profit != null) {
                env.trades.close(trade, dec(demo.exit), dec(demo.profit), opened + Duration.ofDays(1))
            }
        }
    }

    // MARK: Bonds tab

    /** A strategy-managed portfolio with positions, cached schedules and a bullet strategy pinned on top. */
    private suspend fun seedBonds(market: DemoBondMarket) {
        val exRaw = market.exchange.rawValue
        val currency = market.exchange.currencyCode
        val portfolio = env.portfolios.createPortfolio(string(R.string.demo_portfolio_name), exRaw, isStrategyManaged = true, now = now)
        for (bond in market.bonds) {
            val entity = env.bonds.add(
                exchangeIDRaw = exRaw, symbol = bond.symbol, isin = bond.isin, displayName = bond.name,
                currencyCode = currency, faceValue = bond.faceValue, couponValue = bond.couponValue,
                couponPercent = bond.couponPercent, couponPeriodDays = bond.couponPeriodDays,
                nextCouponDate = bond.nextCoupon, maturityDate = bond.maturity, offerDate = null, buybackPrice = null,
                accruedInterest = bond.couponValue.divide(dec(2)), listingLevel = 1,
                categoryRaw = com.mesterra.tradersuite.exchange.BondCategory.GOVERNMENT.rawValue, now = now,
            )
            env.bonds.saveCashFlows(entity, bond.flows(), updatedAt = now)
            env.portfolios.upsertPosition(portfolio.id, exRaw, bond.symbol, bond.name, bond.quantity, bond.price, now)
        }
        val payload = BondStrategyPayload(
            buckets = listOf(market.bonds.map { RungBond(it.symbol, it.name, it.maturity, it.priceText) }),
            targetDate = market.bonds[1].maturity,
            windowMonths = 6,
        )
        env.bondStrategies.create(
            exRaw, portfolio.id, BondStrategyKind.BULLET.rawValue, string(R.string.strategy_bullet_title),
            market.budget, DraftJson.encodeToString(payload), now,
        )
    }

    // MARK: Options tab

    /** An options deposit, the hero call's drafted inputs and a saved bull spread. */
    private suspend fun seedOptions(market: DemoOptionMarket) {
        val exRaw = market.exchange.rawValue
        env.deposits.add(
            string(R.string.demo_deposit_main), exRaw, DepositAssetClass.OPTIONS,
            if (market.exchange == ExchangeID.MOEX) dec(500_000) else dec(100_000), market.exchange.currencyCode, now,
        )
        val draft = OptionCalcDraft(
            isLong = true,
            futuresPriceText = market.underlyingPriceText,
            premiumText = market.heroPremiumText,
            riskPreset = "2",
        )
        env.calcDrafts.save(exRaw, ScreenshotDemo.HERO_OPTION_SYMBOL, CalcKind.OPTION.rawValue, DraftJson.encodeToString(draft), now)

        val payload = StrategyPayload(
            legs = market.strategyLegs.map { (strike, premium, isLong) ->
                StrategyLeg(kind = StrategyLeg.Kind.CALL, isLong = isLong, strikeText = strike, premiumText = premium)
            },
            expiration = market.expiration,
            pointValueText = market.pointValueText,
            futuresPriceText = market.underlyingPriceText,
        )
        env.optionStrategies.create(exRaw, market.family, string(R.string.option_template_bull_spread), DraftJson.encodeToString(payload), now)
    }
}
