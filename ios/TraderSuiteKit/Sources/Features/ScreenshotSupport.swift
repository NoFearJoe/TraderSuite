import Foundation
import SwiftData
import Core
import ExchangeKit
import Persistence

/// Deterministic in-memory environments + demo data used **only** for App Store
/// asset capture (screenshots and preview videos), driven by the UI-test target.
/// None of this ships in a normal launch — it is reached solely when the app is
/// started with a UI-test launch argument.
///
/// - `-UITestScreenshots` boots a fully seeded market for still screenshots.
/// - `-UITestTab <futures|bonds|options>` picks the tab a screenshot launch
///   opens on (the test relaunches once per tab instead of tapping the tab
///   bar, which renders differently on iPad).
/// - `-UITestVideo` boots a reduced watchlist so the preview can show adding an
///   instrument from search, then sizing a position.
/// - `-UITestProUnlocked` forces the PRO entitlement (no paywall, no caps).
///
/// Every language showcases its region's exchanges: RU = MOEX everywhere;
/// DE/FR/IT = EUREX futures + German federal bonds + US options;
/// EN (and the rest) = CME futures + US Treasuries + US options.
public enum UITestMode {
    static let screenshotsFlag = "-UITestScreenshots"
    static let videoFlag = "-UITestVideo"
    static let proFlag = "-UITestProUnlocked"
    static let tabFlag = "-UITestTab"

    private static var args: [String] { ProcessInfo.processInfo.arguments }

    public static var isScreenshots: Bool { args.contains(screenshotsFlag) }
    public static var isVideo: Bool { args.contains(videoFlag) }
    /// Any demo capture mode — used by views to expand result cards and skip the
    /// auto-focus that would otherwise raise the keyboard at the wrong moment.
    public static var isActive: Bool { isScreenshots || isVideo }
    public static var proUnlocked: Bool { args.contains(proFlag) }

    /// The `AppTab` raw value a screenshot launch opens on; nil = default.
    static var demoTab: String? {
        guard let index = args.firstIndex(of: tabFlag),
              args.indices.contains(index + 1) else { return nil }
        return args[index + 1]
    }

    // MARK: Video timing markers
    //
    // The recorder (`scripts/record_preview.sh`) can't see when the app becomes
    // foreground, so in video mode the app drops marker files the script polls
    // (via `simctl get_app_container`): it starts recording on `start` and stops
    // on `end`. This bounds the clip to the demo, excluding XCUITest's launch /
    // teardown springboard. No-ops outside video mode.

    private static var documents: URL? {
        FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first
    }

    static func writeMarker(_ name: String) {
        guard isVideo, let url = documents?.appendingPathComponent("uitest.\(name)") else { return }
        try? Data("1".utf8).write(to: url)
    }

    static func clearMarkers() {
        guard let documents else { return }
        for name in ["start", "end"] {
            try? FileManager.default.removeItem(at: documents.appendingPathComponent("uitest.\(name)"))
        }
    }
}

@MainActor
public extension AppEnvironment {
    /// Throwaway, fully-seeded environment for still screenshots. Runs on
    /// offline stub adapters so every screen (futures, bonds, options chains)
    /// renders deterministically without network.
    static func makeForScreenshots() -> AppEnvironment {
        let futures = DemoCatalog.showcase
        let options = DemoCatalog.optionsShowcase
        var adapters: [any ExchangeAdapter] = [
            DemoStubAdapter(
                exchange: futures,
                options: futures.id == options.exchangeID ? options : nil
            ),
        ]
        if futures.id != options.exchangeID {
            // e.g. a DE run: EUREX futures/bonds + the US options market.
            adapters.append(DemoStubAdapter(exchange: DemoCatalog.cme, options: options))
        }
        let env = makeDemoEnvironment(registry: ExchangeRegistry(adapters: adapters))
        ScreenshotSeed.populate(env, futures: futures, options: options)
        return env
    }

    /// Throwaway environment for the preview video. Uses an offline stub adapter
    /// so search returns canned results deterministically (no network), and
    /// starts with a reduced watchlist so the video can add an instrument.
    static func makeForVideo() -> AppEnvironment {
        let showcase = DemoCatalog.showcase
        let registry = ExchangeRegistry(adapters: [DemoStubAdapter(exchange: showcase)])
        let env = makeDemoEnvironment(registry: registry)
        UITestMode.clearMarkers() // drop any stale timing markers from a prior run
        VideoSeed.populate(env, showcase: showcase)
        return env
    }

    private static func makeDemoEnvironment(registry: ExchangeRegistry) -> AppEnvironment {
        // Onboarding must not cover the first frame we capture.
        UserDefaults.standard.set(true, forKey: "onboarding.completed")
        let container = try! PersistenceContainer.make(inMemory: true)
        return AppEnvironment(
            container: container,
            registry: registry,
            notificationScheduler: NoopNotificationScheduler()
        )
    }
}

// MARK: - Demo catalogue

/// One instrument's display data + numeric spec for the demo exchanges.
struct DemoInstrument {
    let family: String
    let symbol: String
    let name: String
    let spec: ContractSpec
}

/// A showcase exchange: its deposits, instruments, and the "hero" instrument the
/// video adds and sizes. Deposit names are localization keys — the demo renders
/// in five languages.
struct DemoExchange {
    let id: ExchangeID
    let currency: String
    let expiration: Date
    let deposits: [(nameKey: String.LocalizationValue, balance: Decimal)]
    let instruments: [DemoInstrument]
    /// Symbol added + sized in the video (excluded from the video's start state).
    let heroSymbol: String
    /// Watchlist the video starts with (the hero is added live from search).
    let videoStartSymbols: [String]

    var heroInstrument: DemoInstrument { instruments.first { $0.symbol == heroSymbol }! }
}

/// A gold option market for the options-tab screenshots: the chain, the
/// underlying's live price, and the drafted hero call the card opens on.
struct DemoOptionMarket {
    let exchangeID: ExchangeID
    let family: String
    /// Fallback board title when no `InstrumentArtwork` exists for the family.
    let boardDisplayName: String
    let underlyingSymbol: String
    let underlyingPriceText: String
    let expiration: Date
    let chain: [OptionSummary]
    /// The call the test taps (`optionCell.<heroSymbol>`) — a uniform id
    /// across markets so the UI test stays language-agnostic.
    let heroSymbol: String
    let heroPremiumText: String
    let heroRiskPreset: Decimal
    /// Bull-spread legs for the seeded strategy: (strike, premium, isLong).
    let strategyLegs: [(strike: String, premium: String, isLong: Bool)]
    let pointValueText: String

    var underlyingPrice: Decimal { Decimal(string: underlyingPriceText)! }
}

/// One demo bond: reference data + a locally generated coupon schedule.
struct DemoBond {
    let symbol: String
    let isin: String
    let name: String
    let faceValue: Decimal
    let couponValue: Decimal
    let couponPercent: Decimal
    let couponPeriodDays: Int
    /// The next coupon date; the schedule repeats every period until maturity.
    let nextCoupon: Date
    let maturity: Date
    let quantity: Int
    /// Purchase price per bond (dirty), canonical string.
    let priceText: String

    var price: Decimal { Decimal(string: priceText)! }

    /// Coupons every period from `nextCoupon` until maturity, plus the
    /// principal on the maturity date — the cache the calendar renders from.
    func flows() -> [BondCashFlow] {
        var flows: [BondCashFlow] = []
        var date = nextCoupon
        while date < maturity {
            flows.append(BondCashFlow(date: date, amount: couponValue, kind: .coupon))
            date = date.addingTimeInterval(TimeInterval(couponPeriodDays) * 86_400)
        }
        flows.append(BondCashFlow(date: maturity, amount: couponValue, kind: .coupon))
        flows.append(BondCashFlow(date: maturity, amount: faceValue, kind: .principal))
        return flows
    }
}

/// A bond market showcase: the exchange context and the portfolio's bonds.
struct DemoBondMarket {
    let exchangeID: ExchangeID
    let currency: String
    let bonds: [DemoBond]
    let budget: Decimal
}

@MainActor
enum DemoCatalog {
    private static var language: String {
        (Locale.preferredLanguages.first ?? "en").prefix(2).lowercased()
    }

    /// Futures showcase: RU → MOEX, DE/FR/IT → EUREX, everyone else → CME.
    static var showcase: DemoExchange {
        switch language {
        case "ru": moex
        case "de", "fr", "it": eurex
        default: cme
        }
    }

    /// Options showcase: RU → MOEX gold options, everyone else → US GLD options.
    static var optionsShowcase: DemoOptionMarket {
        language == "ru" ? moexGoldOptions : cboeGoldOptions
    }

    /// Bonds showcase: RU → ОФЗ, DE/FR/IT → Bunds, everyone else → Treasuries.
    static var bondsShowcase: DemoBondMarket {
        switch language {
        case "ru": moexBonds
        case "de", "fr", "it": eurexBonds
        default: cmeBonds
        }
    }

    // MARK: Futures

    static let moex = DemoExchange(
        id: .moex,
        currency: "RUB",
        expiration: date(2026, 9, 15),
        deposits: [("demo_deposit_main", 500_000), ("demo_deposit_secondary", 150_000)],
        instruments: [
            DemoInstrument(family: "Si",   symbol: "Si-9.26",   name: "Доллар-рубль", spec: ContractSpec(symbol: "Si-9.26",   minStep: 1,    stepPrice: 1,  initialMargin: 12_000, exchangeFeePerSide: 0.5)),
            DemoInstrument(family: "RTS",  symbol: "RTS-9.26",  name: "Индекс РТС",    spec: ContractSpec(symbol: "RTS-9.26",  minStep: 10,   stepPrice: 13, initialMargin: 22_000, exchangeFeePerSide: 1)),
            DemoInstrument(family: "BR",   symbol: "BR-9.26",   name: "Нефть Brent",   spec: ContractSpec(symbol: "BR-9.26",   minStep: 0.01, stepPrice: 7,  initialMargin: 18_000, exchangeFeePerSide: 1)),
            DemoInstrument(family: "GAZR", symbol: "GAZR-9.26", name: "Газпром",       spec: ContractSpec(symbol: "GAZR-9.26", minStep: 1,    stepPrice: 1,  initialMargin: 3_000,  exchangeFeePerSide: 0.5)),
            DemoInstrument(family: "SBRF", symbol: "SBRF-9.26", name: "Сбербанк",      spec: ContractSpec(symbol: "SBRF-9.26", minStep: 1,    stepPrice: 1,  initialMargin: 4_000,  exchangeFeePerSide: 0.5)),
        ],
        heroSymbol: "Si-9.26",
        videoStartSymbols: ["RTS-9.26", "BR-9.26"]
    )

    static let cme = DemoExchange(
        id: .cme,
        currency: "USD",
        expiration: date(2026, 9, 18),
        deposits: [("demo_deposit_main", 150_000), ("demo_deposit_secondary", 40_000)],
        instruments: [
            DemoInstrument(family: "ES",  symbol: "ESU6",  name: "E-mini S&P 500",       spec: ContractSpec(symbol: "ESU6",  minStep: 0.25, stepPrice: 12.5, initialMargin: 13_200, exchangeFeePerSide: 2.32)),
            DemoInstrument(family: "NQ",  symbol: "NQU6",  name: "E-mini Nasdaq-100",    spec: ContractSpec(symbol: "NQU6",  minStep: 0.25, stepPrice: 5,    initialMargin: 19_000, exchangeFeePerSide: 2.32)),
            DemoInstrument(family: "CL",  symbol: "CLU6",  name: "Crude Oil WTI",        spec: ContractSpec(symbol: "CLU6",  minStep: 0.01, stepPrice: 10,   initialMargin: 6_500,  exchangeFeePerSide: 2.5)),
            DemoInstrument(family: "GC",  symbol: "GCQ6",  name: "Gold",                 spec: ContractSpec(symbol: "GCQ6",  minStep: 0.1,  stepPrice: 10,   initialMargin: 11_000, exchangeFeePerSide: 2.5)),
            DemoInstrument(family: "MES", symbol: "MESU6", name: "Micro E-mini S&P 500", spec: ContractSpec(symbol: "MESU6", minStep: 0.25, stepPrice: 1.25, initialMargin: 1_320,  exchangeFeePerSide: 0.62)),
        ],
        heroSymbol: "ESU6",
        videoStartSymbols: ["NQU6", "CLU6"]
    )

    static let eurex = DemoExchange(
        id: .eurex,
        currency: "EUR",
        expiration: date(2026, 9, 18),
        deposits: [("demo_deposit_main", 100_000), ("demo_deposit_secondary", 25_000)],
        instruments: [
            DemoInstrument(family: "FESX", symbol: "FESXU26", name: "EURO STOXX 50", spec: ContractSpec(symbol: "FESXU26", minStep: 1,    stepPrice: 10, initialMargin: 3_500,  exchangeFeePerSide: 0.5)),
            DemoInstrument(family: "FDAX", symbol: "FDAXU26", name: "DAX",           spec: ContractSpec(symbol: "FDAXU26", minStep: 1,    stepPrice: 25, initialMargin: 18_000, exchangeFeePerSide: 0.5)),
            DemoInstrument(family: "FDXS", symbol: "FDXSU26", name: "Mini-DAX",      spec: ContractSpec(symbol: "FDXSU26", minStep: 1,    stepPrice: 5,  initialMargin: 3_600,  exchangeFeePerSide: 0.3)),
            DemoInstrument(family: "FGBL", symbol: "FGBLU26", name: "Euro-Bund",     spec: ContractSpec(symbol: "FGBLU26", minStep: 0.01, stepPrice: 10, initialMargin: 2_400,  exchangeFeePerSide: 0.4)),
            DemoInstrument(family: "FGBM", symbol: "FGBMU26", name: "Euro-Bobl",     spec: ContractSpec(symbol: "FGBMU26", minStep: 0.01, stepPrice: 10, initialMargin: 1_300,  exchangeFeePerSide: 0.4)),
        ],
        heroSymbol: "FESXU26",
        videoStartSymbols: ["FDAXU26", "FGBLU26"]
    )

    // MARK: Options (gold)

    /// The uniform id of the call the UI test opens — symbols never render.
    static let heroOptionSymbol = "DEMO-GOLD-HERO"

    static let moexGoldOptions: DemoOptionMarket = {
        let expiration = date(2026, 9, 17)
        // (strike, call premium, put premium) around futures 3345.
        let rows: [(Decimal, Decimal, Decimal)] = [
            (3200, 168.4, 23.1), (3250, 127.9, 32.4), (3300, 92.6, 47.0),
            (3350, 63.8, 68.0), (3400, 41.9, 95.9), (3450, 26.2, 129.9),
            (3500, 15.7, 169.1),
        ]
        var chain: [OptionSummary] = []
        for (strike, call, put) in rows {
            for (type, premium) in [(OptionType.call, call), (.put, put)] {
                let letter = type == .call ? "C" : "P"
                let symbol = type == .call && strike == 3400
                    ? heroOptionSymbol
                    : "GOLD-\(letter)-\(strike)"
                chain.append(OptionSummary(
                    symbol: symbol,
                    displayName: "GOLD-9.26M170926\(letter)A \(strike)",
                    type: type,
                    strike: strike,
                    underlyingSymbol: "GOLD-9.26",
                    underlyingFamily: "GOLD",
                    expiration: expiration,
                    minStep: Decimal(string: "0.1")!,
                    stepPrice: 8,
                    marginBuy: (premium * 28).rounded(0),   // ≈ premium money ×0.35
                    marginSell: 46_000,
                    exchangeFeePerSide: 1,
                    exerciseFee: 1
                ))
            }
        }
        return DemoOptionMarket(
            exchangeID: .moex,
            family: "GOLD",
            boardDisplayName: "Золото",
            underlyingSymbol: "GOLD-9.26",
            underlyingPriceText: "3345.1",
            expiration: expiration,
            chain: chain,
            heroSymbol: heroOptionSymbol,
            heroPremiumText: "41.9",
            heroRiskPreset: 2,
            strategyLegs: [
                (strike: "3300", premium: "92.6", isLong: true),
                (strike: "3400", premium: "41.9", isLong: false),
            ],
            pointValueText: "80"
        )
    }()

    static let cboeGoldOptions: DemoOptionMarket = {
        let expiration = date(2026, 9, 18)
        // (strike, call premium, put premium) around spot 309.85.
        let rows: [(Decimal, Decimal, Decimal)] = [
            (290, 23.9, 3.1), (295, 20.1, 4.2), (300, 16.6, 5.6),
            (305, 13.4, 7.4), (310, 10.6, 9.5), (315, 8.2, 12.1),
            (320, 6.2, 15.1), (325, 4.6, 18.4), (330, 3.4, 22.1),
        ]
        var chain: [OptionSummary] = []
        for (strike, call, put) in rows {
            for (type, premium) in [(OptionType.call, call), (.put, put)] {
                let letter = type == .call ? "C" : "P"
                let symbol = type == .call && strike == 315
                    ? heroOptionSymbol
                    : "GLD-\(letter)-\(strike)"
                chain.append(OptionSummary(
                    symbol: symbol,
                    displayName: "GLD \(strike) \(letter) · 2026-09-18",
                    type: type,
                    strike: strike,
                    underlyingSymbol: "GLD",
                    underlyingFamily: "GLD",
                    expiration: expiration,
                    minStep: Decimal(string: "0.01")!,
                    stepPrice: 1,
                    marginBuy: nil,                          // premium-style
                    marginSell: nil,
                    exchangeFeePerSide: 0,
                    exerciseFee: 0,
                    referencePremium: premium
                ))
            }
        }
        return DemoOptionMarket(
            exchangeID: .cme,
            family: "GLD",
            boardDisplayName: "SPDR Gold Shares",
            underlyingSymbol: "GLD",
            underlyingPriceText: "309.85",
            expiration: expiration,
            chain: chain,
            heroSymbol: heroOptionSymbol,
            heroPremiumText: "8.2",
            heroRiskPreset: 2,
            strategyLegs: [
                (strike: "305", premium: "13.4", isLong: true),
                (strike: "320", premium: "6.2", isLong: false),
            ],
            pointValueText: "100"
        )
    }()

    // MARK: Bonds

    static let moexBonds = DemoBondMarket(
        exchangeID: .moex,
        currency: "RUB",
        bonds: [
            DemoBond(symbol: "SU26242RMFS0", isin: "RU000A105RP3", name: "ОФЗ 26242",
                     faceValue: 1000, couponValue: Decimal(string: "44.88")!, couponPercent: 9,
                     couponPeriodDays: 182, nextCoupon: date(2026, 9, 2), maturity: date(2029, 8, 29),
                     quantity: 15, priceText: "986.5"),
            DemoBond(symbol: "SU26230RMFS1", isin: "RU000A100EF5", name: "ОФЗ 26230",
                     faceValue: 1000, couponValue: Decimal(string: "38.39")!, couponPercent: Decimal(string: "7.7")!,
                     couponPeriodDays: 182, nextCoupon: date(2026, 10, 7), maturity: date(2039, 3, 16),
                     quantity: 12, priceText: "742"),
            DemoBond(symbol: "SU26238RMFS4", isin: "RU000A1038V6", name: "ОФЗ 26238",
                     faceValue: 1000, couponValue: Decimal(string: "35.40")!, couponPercent: Decimal(string: "7.1")!,
                     couponPeriodDays: 182, nextCoupon: date(2026, 11, 18), maturity: date(2041, 5, 15),
                     quantity: 10, priceText: "628"),
        ],
        budget: 1_000_000
    )

    static let cmeBonds = DemoBondMarket(
        exchangeID: .cme,
        currency: "USD",
        bonds: [
            DemoBond(symbol: "91282CLF6", isin: "US91282CLF66", name: "US Treasury 4.25% 2034",
                     faceValue: 100, couponValue: Decimal(string: "2.125")!, couponPercent: Decimal(string: "4.25")!,
                     couponPeriodDays: 182, nextCoupon: date(2026, 11, 15), maturity: date(2034, 11, 15),
                     quantity: 40, priceText: "98.4"),
            DemoBond(symbol: "91282CHT8", isin: "US91282CHT88", name: "US Treasury 3.875% 2033",
                     faceValue: 100, couponValue: Decimal(string: "1.9375")!, couponPercent: Decimal(string: "3.875")!,
                     couponPeriodDays: 182, nextCoupon: date(2026, 8, 15), maturity: date(2033, 8, 15),
                     quantity: 30, priceText: "96.1"),
            DemoBond(symbol: "912810TZ1", isin: "US912810TZ12", name: "US Treasury 4.5% 2036",
                     faceValue: 100, couponValue: Decimal(string: "2.25")!, couponPercent: Decimal(string: "4.5")!,
                     couponPeriodDays: 182, nextCoupon: date(2026, 8, 15), maturity: date(2036, 2, 15),
                     quantity: 20, priceText: "101.2"),
        ],
        budget: 50_000
    )

    static let eurexBonds = DemoBondMarket(
        exchangeID: .eurex,
        currency: "EUR",
        bonds: [
            DemoBond(symbol: "DE000BU2Z023", isin: "DE000BU2Z023", name: "Bund 2.6% 2034",
                     faceValue: 100, couponValue: Decimal(string: "2.6")!, couponPercent: Decimal(string: "2.6")!,
                     couponPeriodDays: 365, nextCoupon: date(2026, 8, 15), maturity: date(2034, 8, 15),
                     quantity: 25, priceText: "99.2"),
            DemoBond(symbol: "DE000BU25026", isin: "DE000BU25026", name: "Bobl 2.4% 2029",
                     faceValue: 100, couponValue: Decimal(string: "2.4")!, couponPercent: Decimal(string: "2.4")!,
                     couponPeriodDays: 365, nextCoupon: date(2026, 10, 18), maturity: date(2029, 10, 18),
                     quantity: 30, priceText: "99.8"),
            DemoBond(symbol: "DE000BU3Z005", isin: "DE000BU3Z005", name: "Bund 2.5% 2044",
                     faceValue: 100, couponValue: Decimal(string: "2.5")!, couponPercent: Decimal(string: "2.5")!,
                     couponPeriodDays: 365, nextCoupon: date(2027, 7, 4), maturity: date(2044, 7, 4),
                     quantity: 15, priceText: "94.5"),
        ],
        budget: 25_000
    )

    /// Fixed calendar date in Europe/Moscow (matches how the app treats expiry).
    static func date(_ year: Int, _ month: Int, _ day: Int) -> Date {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "Europe/Moscow")!
        return cal.date(from: DateComponents(year: year, month: month, day: day))!
    }
}

private extension Decimal {
    func rounded(_ scale: Int) -> Decimal {
        var value = self
        var result = Decimal()
        NSDecimalRound(&result, &value, scale, .plain)
        return result
    }
}

// MARK: - Offline stub adapter

/// Returns the demo catalogue without any network, so demo captures are
/// deterministic and work offline. Only the read paths the demos exercise are
/// implemented; the optional gold option market backs the options tab.
struct DemoStubAdapter: ExchangeAdapter, OptionChainProviding {
    let exchange: DemoExchange
    var options: DemoOptionMarket?

    var exchangeID: ExchangeID { exchange.id }

    func fetchInstruments() async throws -> [InstrumentSummary] {
        exchange.instruments.map {
            InstrumentSummary(
                symbol: $0.symbol, family: $0.family, displayName: $0.name,
                isPerpetual: false, expiration: exchange.expiration, iconURL: nil)
        }
    }

    func fetchSpec(symbol: String) async throws -> ContractSpec {
        guard let found = exchange.instruments.first(where: { $0.symbol == symbol }) else {
            throw ExchangeError.instrumentNotFound(symbol)
        }
        return found.spec
    }

    func resolveFrontContract(family: String) async throws -> ContractSpec {
        guard let found = exchange.instruments.first(where: { $0.family == family }) else {
            throw ExchangeError.instrumentNotFound(family)
        }
        return found.spec
    }

    // MARK: Options

    func fetchOptionUnderlyings() async throws -> [OptionUnderlying] {
        guard let options else { return [] }
        let expirations = Set(options.chain.compactMap(\.expiration))
        return [OptionUnderlying(
            family: options.family,
            displayName: options.boardDisplayName,
            optionCount: options.chain.count,
            expirationCount: expirations.count,
            nearestExpiration: expirations.min()
        )]
    }

    func fetchOptionChain(underlyingAsset: String) async throws -> [OptionSummary] {
        guard let options, options.family == underlyingAsset else { return [] }
        return options.chain
    }

    func fetchUnderlyingPrice(symbol: String) async throws -> Decimal? {
        guard let options, options.underlyingSymbol == symbol else { return nil }
        return options.underlyingPrice
    }
}

// MARK: - Seeding

@MainActor
enum ScreenshotSeed {
    static func populate(
        _ env: AppEnvironment,
        futures: DemoExchange,
        options: DemoOptionMarket
    ) {
        env.selectedExchange = futures.id
        let mainDeposit = seedDeposits(env, futures)
        env.selectedDepositID = mainDeposit

        seedFutures(env, ex: futures, mainDepositID: mainDeposit)
        seedBonds(env, market: DemoCatalog.bondsShowcase)
        seedOptions(env, market: options)

        // Deterministic tab state: segments at their defaults, the markets the
        // showcase seeded (also suppresses the first-visit region notices).
        let defaults = UserDefaults.standard
        defaults.set(FuturesSegment.watchlist.rawValue, forKey: "futures.segment")
        defaults.set(BondsSegment.portfolios.rawValue, forKey: "bonds.segment")
        defaults.set(OptionsSegment.board.rawValue, forKey: "options.segment")
        defaults.set(DemoCatalog.bondsShowcase.exchangeID.rawValue, forKey: "bonds.exchange")
        defaults.set(options.exchangeID.rawValue, forKey: "options.exchange")
        if let tab = UITestMode.demoTab.flatMap(AppTab.init(rawValue:)) {
            env.router.selectedTab = tab
        }
    }

    // MARK: Futures tab

    private static func seedFutures(_ env: AppEnvironment, ex: DemoExchange, mainDepositID: UUID) {
        // Full watchlist, hero first, with specs cached so calc works offline.
        var ordered: [WatchlistEntity] = []
        for inst in ex.instruments {
            let entity = try! env.watchlist.add(
                exchangeIDRaw: ex.id.rawValue, family: inst.family,
                activeSymbol: inst.symbol, displayName: inst.name,
                activeExpiration: ex.expiration, iconURLString: nil)
            ordered.append(entity)
            try! env.specCache.upsert(inst.spec, exchangeIDRaw: ex.id.rawValue, expiration: ex.expiration)
        }
        try! env.watchlist.reorder(ordered)

        // Pre-fill the hero's calculators so the still screenshots show a result.
        switch ex.id {
        case .moex:
            DemoDrafts.saveLot(env, ex: ex, symbol: ex.heroSymbol,
                               entry: "92000", stop: "91200", risk: 2)
            DemoDrafts.saveAveraging(env, ex: ex, symbol: ex.heroSymbol,
                                     legEntry: "92500", legLots: "1",
                                     newEntry: "91500", stop: "91000", risk: 2)
        case .eurex:
            DemoDrafts.saveLot(env, ex: ex, symbol: ex.heroSymbol,
                               entry: "5410", stop: "5395", risk: 1)
            DemoDrafts.saveAveraging(env, ex: ex, symbol: ex.heroSymbol,
                                     legEntry: "5430", legLots: "1",
                                     newEntry: "5395", stop: "5380", risk: 1)
        default:
            DemoDrafts.saveLot(env, ex: ex, symbol: ex.heroSymbol,
                               entry: "5600.00", stop: "5594.00", risk: 1)
            DemoDrafts.saveAveraging(env, ex: ex, symbol: ex.heroSymbol,
                                     legEntry: "5600.00", legLots: "1",
                                     newEntry: "5588.00", stop: "5580.00", risk: 1)
        }

        seedJournal(env, ex: ex, depositID: mainDepositID)
    }

    /// Two closed trades (a win and a loss) plus an open one, so the journal
    /// segment shows real-looking stats.
    private static func seedJournal(_ env: AppEnvironment, ex: DemoExchange, depositID: UUID) {
        struct DemoTrade {
            let family: String, symbol: String, isLong: Bool
            let entry: Decimal, stop: Decimal, lots: Int
            let exit: Decimal?, profit: Decimal?
            let daysAgo: Int
        }
        let trades: [DemoTrade]
        switch ex.id {
        case .moex:
            trades = [
                DemoTrade(family: "Si", symbol: "Si-9.26", isLong: true,
                          entry: 90_850, stop: 90_350, lots: 3, exit: 91_750, profit: 2_685, daysAgo: 6),
                DemoTrade(family: "RTS", symbol: "RTS-9.26", isLong: false,
                          entry: 113_500, stop: 114_200, lots: 2, exit: 114_200, profit: -1_824, daysAgo: 3),
                DemoTrade(family: "GAZR", symbol: "GAZR-9.26", isLong: true,
                          entry: 14_850, stop: 14_650, lots: 5, exit: nil, profit: nil, daysAgo: 1),
            ]
        case .eurex:
            trades = [
                DemoTrade(family: "FESX", symbol: "FESXU26", isLong: true,
                          entry: 5_390, stop: 5_372, lots: 2, exit: 5_424, profit: 678, daysAgo: 6),
                DemoTrade(family: "FDAX", symbol: "FDAXU26", isLong: true,
                          entry: 23_890, stop: 23_800, lots: 1, exit: 23_800, profit: -2_251, daysAgo: 3),
                DemoTrade(family: "FGBL", symbol: "FGBLU26", isLong: true,
                          entry: Decimal(string: "129.45")!, stop: Decimal(string: "128.95")!,
                          lots: 3, exit: nil, profit: nil, daysAgo: 1),
            ]
        default:
            trades = [
                DemoTrade(family: "ES", symbol: "ESU6", isLong: true,
                          entry: 5_588, stop: 5_580, lots: 2, exit: Decimal(string: "5612.5")!, profit: 2_441, daysAgo: 6),
                DemoTrade(family: "CL", symbol: "CLU6", isLong: false,
                          entry: Decimal(string: "78.40")!, stop: Decimal(string: "79.10")!,
                          lots: 1, exit: Decimal(string: "79.10")!, profit: -705, daysAgo: 3),
                DemoTrade(family: "NQ", symbol: "NQU6", isLong: true,
                          entry: 20_480, stop: 20_390, lots: 1, exit: nil, profit: nil, daysAgo: 1),
            ]
        }
        for demo in trades {
            guard let spec = ex.instruments.first(where: { $0.symbol == demo.symbol })?.spec else { continue }
            let opened = Date().addingTimeInterval(TimeInterval(-demo.daysAgo * 86_400))
            let adverseTicks = abs(demo.entry - demo.stop) / spec.minStep
            let trade = try! env.trades.add(
                exchangeIDRaw: ex.id.rawValue, family: demo.family, symbol: demo.symbol,
                depositID: depositID, currencyCode: ex.currency,
                directionRaw: demo.isLong ? "long" : "short",
                entryPrice: demo.entry, stopPrice: demo.stop, lots: demo.lots,
                riskPercent: Decimal(string: "0.02")!,
                plannedRisk: adverseTicks * spec.stepPrice * Decimal(demo.lots),
                minStep: spec.minStep, stepPrice: spec.stepPrice,
                commissionRoundTripPerLot: spec.exchangeFeePerSide * 2,
                now: opened
            )
            if let exit = demo.exit, let profit = demo.profit {
                try! env.trades.close(
                    trade, exitPrice: exit, profit: profit,
                    closedAt: opened.addingTimeInterval(86_400)
                )
            }
        }
    }

    // MARK: Bonds tab

    /// A portfolio with positions, cached schedules (the payment calendar
    /// renders offline from them) and a built bullet strategy pinned on top.
    private static func seedBonds(_ env: AppEnvironment, market: DemoBondMarket) {
        let exRaw = market.exchangeID.rawValue
        // Strategy-managed: the seeded bullet strategy is the portfolio's
        // management surface (the pinned cell the screenshot shows).
        let portfolio = try! env.portfolios.createPortfolio(
            name: String(localized: "demo_portfolio_name"), exchangeIDRaw: exRaw,
            isStrategyManaged: true
        )
        for bond in market.bonds {
            let entity = try! env.bonds.add(
                exchangeIDRaw: exRaw, symbol: bond.symbol, isin: bond.isin,
                displayName: bond.name, currencyCode: market.currency,
                faceValue: bond.faceValue, couponValue: bond.couponValue,
                couponPercent: bond.couponPercent, couponPeriodDays: bond.couponPeriodDays,
                nextCouponDate: bond.nextCoupon, maturityDate: bond.maturity,
                offerDate: nil, buybackPrice: nil,
                accruedInterest: bond.couponValue / 2,
                listingLevel: 1, categoryRaw: BondCategory.government.rawValue
            )
            try! env.bonds.saveCashFlows(entity, flows: bond.flows())
            try! env.portfolios.upsertPosition(
                portfolioID: portfolio.id, exchangeIDRaw: exRaw,
                symbol: bond.symbol, displayName: bond.name,
                quantity: bond.quantity, price: bond.price
            )
        }

        let payload = BondStrategyPayload(
            buckets: [market.bonds.map {
                RungBond(symbol: $0.symbol, displayName: $0.name,
                         maturityDate: $0.maturity, priceString: $0.priceText)
            }],
            targetDate: market.bonds[1].maturity,
            windowMonths: 6
        )
        try! env.bondStrategies.create(
            exchangeIDRaw: exRaw,
            portfolioID: portfolio.id,
            kindRaw: BondStrategyKind.bullet.rawValue,
            name: String(localized: "strategy_bullet_title"),
            budget: market.budget,
            payloadJSON: (try? JSONEncoder().encode(payload)) ?? Data()
        )
    }

    // MARK: Options tab

    /// An options-class deposit, the hero call's drafted inputs (the "Оценка"
    /// section computes from them) and a saved bull-spread strategy.
    private static func seedOptions(_ env: AppEnvironment, market: DemoOptionMarket) {
        let exchange = ExchangeID(rawValue: market.exchangeID.rawValue) ?? .moex
        try! env.deposits.add(
            name: String(localized: "demo_deposit_main"),
            exchangeIDRaw: market.exchangeID.rawValue,
            assetClass: .options,
            balance: market.exchangeID == .moex ? 500_000 : 100_000,
            currencyCode: exchange.currencyCode
        )

        let draft = OptionCalcDraft(
            isLong: true,
            futuresPriceText: market.underlyingPriceText,
            premiumText: market.heroPremiumText,
            risk: .preset(market.heroRiskPreset)
        )
        if let data = try? JSONEncoder().encode(draft) {
            try? env.calcDrafts.save(
                exchangeIDRaw: market.exchangeID.rawValue, symbol: market.heroSymbol,
                kindRaw: CalcKind.option.rawValue, payload: data
            )
        }

        let payload = StrategyPayload(
            legs: market.strategyLegs.map { leg in
                StrategyLeg(kind: .call, isLong: leg.isLong,
                            strikeText: leg.strike, premiumText: leg.premium)
            },
            expiration: market.expiration,
            pointValueText: market.pointValueText,
            futuresPriceText: market.underlyingPriceText
        )
        try! env.optionStrategies.create(
            exchangeIDRaw: market.exchangeID.rawValue,
            underlyingFamily: market.family,
            name: String(localized: "option_template_bull_spread"),
            legsJSON: (try? JSONEncoder().encode(payload)) ?? Data()
        )
    }
}

@MainActor
enum VideoSeed {
    static func populate(_ env: AppEnvironment, showcase ex: DemoExchange) {
        env.selectedExchange = ex.id
        let main = seedDeposits(env, ex)
        env.selectedDepositID = main

        // Start with a couple of instruments; the hero is added live from search.
        for symbol in ex.videoStartSymbols {
            guard let inst = ex.instruments.first(where: { $0.symbol == symbol }) else { continue }
            try! env.watchlist.add(
                exchangeIDRaw: ex.id.rawValue, family: inst.family,
                activeSymbol: inst.symbol, displayName: inst.name,
                activeExpiration: ex.expiration, iconURLString: nil)
        }
        // No calc draft: the video types entry/stop live. The hero's spec is
        // served by the stub adapter when the calc screen loads.
    }
}

/// Insert the showcase's futures deposits; returns the id of the first (main) one.
@MainActor
private func seedDeposits(_ env: AppEnvironment, _ ex: DemoExchange) -> UUID {
    var mainID: UUID?
    for dep in ex.deposits {
        let entity = try! env.deposits.add(
            name: String(localized: dep.nameKey), exchangeIDRaw: ex.id.rawValue,
            balance: dep.balance, currencyCode: ex.currency)
        if mainID == nil { mainID = entity.id }
    }
    return mainID!
}

@MainActor
enum DemoDrafts {
    static func saveLot(_ env: AppEnvironment, ex: DemoExchange, symbol: String,
                        entry: String, stop: String, risk: Decimal) {
        let draft = LotCalcDraft(isLong: true, entryText: entry, stopText: stop,
                                 risk: .preset(risk), customRiskText: "")
        if let data = try? JSONEncoder().encode(draft) {
            try? env.calcDrafts.save(exchangeIDRaw: ex.id.rawValue, symbol: symbol,
                                     kindRaw: CalcKind.lot.rawValue, payload: data)
        }
    }

    static func saveAveraging(_ env: AppEnvironment, ex: DemoExchange, symbol: String,
                              legEntry: String, legLots: String,
                              newEntry: String, stop: String, risk: Decimal) {
        let draft = AveragingCalcDraft(
            isLong: true,
            legs: [AveragingLegDraft(entryText: legEntry, lotsText: legLots)],
            newEntryText: newEntry, stopText: stop,
            risk: .preset(risk), customRiskText: "")
        if let data = try? JSONEncoder().encode(draft) {
            try? env.calcDrafts.save(exchangeIDRaw: ex.id.rawValue, symbol: symbol,
                                     kindRaw: CalcKind.averaging.rawValue, payload: data)
        }
    }
}
