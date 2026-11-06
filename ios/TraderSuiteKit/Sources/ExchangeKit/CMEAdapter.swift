import Foundation
import Core

/// CME Group adapter (CME, NYMEX, COMEX, CBOT).
///
/// `fetchInstruments()` generates active contracts locally from the CME
/// rulebook — no network call required, so it never returns 404.
///
/// `fetchSpec(symbol:)` is offline too: tick specs are immutable per the CME
/// rulebook, margins are the approximate static values in `CMEParsing.products`.
/// There is no live margin: CME's site answers such requests with 403 "blocked
/// due to suspected web scraping" (2026-11-04).
public struct CMEAdapter: ExchangeAdapter {
    public let exchangeID: ExchangeID = .cme

    public init() {}

    // MARK: ExchangeAdapter

    public func fetchInstruments() async throws -> [InstrumentSummary] {
        CMEParsing.generateActiveContracts(asOf: Date())
    }

    public func fetchSpec(symbol: String) async throws -> ContractSpec {
        try CMEParsing.parseSpec(symbol: symbol)
    }

    public func resolveFrontContract(family: String) async throws -> ContractSpec {
        let front = try await frontInstrument(family: family)
        return try await fetchSpec(symbol: front.symbol)
    }
}
