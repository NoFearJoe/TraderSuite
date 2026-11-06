import Testing
import Foundation
import Core
@testable import ExchangeKit

@Suite("Exchange registry")
struct ExchangeRegistryTests {

    @Test("Register and resolve an adapter")
    func registerAndResolve() async {
        let registry = ExchangeRegistry()
        await registry.register(MoexAdapter())

        let adapter = await registry.adapter(for: .moex)
        #expect(adapter != nil)
        #expect(adapter?.exchangeID == .moex)

        let exchanges = await registry.registeredExchanges
        #expect(exchanges == [.moex])
    }

    @Test("Generated expirations are midnights of the exchange's own zone")
    func expirationZones() {
        let now = Date(timeIntervalSince1970: 1_780_000_000)
        let lists: [(ExchangeID, [InstrumentSummary])] = [
            (.cme, CMEParsing.generateActiveContracts(asOf: now)),
            (.eurex, EurexParsing.generateActiveContracts(asOf: now)),
            (.sgx, SGXParsing.generateActiveContracts(asOf: now)),
            (.moex, [InstrumentSummary(
                symbol: "X", family: "X", displayName: "X", isPerpetual: false,
                expiration: MoexParsing.parseDate("2026-06-18")
            )]),
        ]
        for (exchange, contracts) in lists {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = exchange.timeZone
            #expect(!contracts.isEmpty)
            #expect(contracts.allSatisfy { contract in
                calendar.startOfDay(for: contract.expiration!) == contract.expiration!
            }, "\(exchange)")
        }
    }

    @Test("MOEX currency is RUB")
    func moexCurrency() {
        #expect(ExchangeID.moex.currencyCode == "RUB")
    }
}
