import Foundation
import Core

/// Shared clients — the adapter is a value type, so the actors live at file
/// scope (extensions cannot add stored properties).
private let firdsClient = FIRDSClient()
private let bundesbankClient = BundesbankClient()

/// German federal securities (Bund/Bobl/Schatz), attached to the Eurex
/// exchange context (the app's "EU market": EUR deposits, euro-area region
/// default). Reference data comes from ESMA FIRDS (exact maturities and
/// coupons), daily prices from the Bundesbank BBSSY dataset. Yields follow
/// the ICMA effective-annual convention — `yieldCompounding` stays at the
/// protocol default.
extension EurexAdapter: BondProviding {

    public func fetchBonds() async throws -> [BondSummary] {
        let now = Date()
        let docs = try await firdsClient.fetchIssuerBonds(
            lei: GermanBondParsing.bundLEI, maturedAfter: now
        )
        return GermanBondParsing.summaries(from: docs, now: now)
    }

    public func fetchBond(symbol: String) async throws -> BondSummary? {
        let docs = try await firdsClient.fetchBond(isin: symbol)
        return GermanBondParsing.summaries(from: docs, now: Date()).first
    }

    public func fetchBondSchedule(symbol: String) async throws -> BondSchedule {
        let now = Date()
        guard let summary = try await fetchBond(symbol: symbol),
              let maturity = summary.maturityDate,
              let rate = summary.couponPercent else {
            throw ExchangeError.instrumentNotFound(symbol)
        }
        return GermanBondParsing.schedule(maturity: maturity, ratePercent: rate, now: now)
    }

    public func fetchBondPrices(symbols: [String]) async throws -> [String: BondPrice] {
        guard !symbols.isEmpty else { return [:] }
        // A ~10-day window guarantees a last price plus the prior trading day
        // for the change, across weekends and holidays.
        let start = Date().addingTimeInterval(-10 * 86_400)
        let csv = try await bundesbankClient.fetchCleanPrices(
            isins: symbols,
            startPeriod: Self.periodFormatter.string(from: start)
        )
        return GermanBondParsing.parsePrices(csv: csv)
    }

    private static let periodFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: "UTC")
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter
    }()
}
