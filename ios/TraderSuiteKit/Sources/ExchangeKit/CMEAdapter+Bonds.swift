import Foundation
import Core

/// One shared client — the adapter is a value type, so the actor lives at
/// file scope (extensions cannot add stored properties).
private let treasuryClient = TreasuryDirectClient()

/// US Treasuries over the official TreasuryDirect API, attached to the CME
/// exchange context (the app's "US market": USD deposits, region default).
/// Reference data and schedules are complete; there are NO secondary-market
/// prices in the feed — prices are typed manually, which is the app's native
/// mode anyway.
extension CMEAdapter: BondProviding {

    /// The US Treasury market quotes semiannual bond-equivalent yields.
    public var yieldCompounding: YieldCompounding { .semiannual }

    public func fetchBonds() async throws -> [BondSummary] {
        // Fixed-coupon Notes + Bonds; TIPS/FRNs are separate types and stay
        // excluded (variable base/coupon breaks the fixed-schedule math).
        async let notes = treasuryClient.fetchSecurities(type: "Note")
        async let bonds = treasuryClient.fetchSecurities(type: "Bond")
        return TreasuryParsing.summaries(from: try await notes + bonds, now: Date())
    }

    public func fetchBond(symbol: String) async throws -> BondSummary? {
        let records = try await treasuryClient.fetchSecurity(cusip: symbol)
        return TreasuryParsing.summaries(from: records, now: Date()).first
    }

    public func fetchBondSchedule(symbol: String) async throws -> BondSchedule {
        let records = try await treasuryClient.fetchSecurity(cusip: symbol)
        let now = Date()
        guard let record = records
            .filter({ $0.tips != "Yes" })
            .max(by: { (TreasuryParsing.parseDate($0.issueDate) ?? .distantPast)
                < (TreasuryParsing.parseDate($1.issueDate) ?? .distantPast) }),
            let maturity = TreasuryParsing.parseDate(record.maturityDate),
            maturity > now,
            let rate = TreasuryParsing.parseDecimal(record.interestRate) else {
            throw ExchangeError.instrumentNotFound(symbol)
        }
        return TreasuryParsing.schedule(
            maturity: maturity,
            datedDate: TreasuryParsing.parseDate(record.datedDate),
            ratePercent: rate
        )
    }

    public func fetchBondPrices(symbols: [String]) async throws -> [String: BondPrice] {
        // TreasuryDirect carries auction results only, no secondary market.
        [:]
    }
}
