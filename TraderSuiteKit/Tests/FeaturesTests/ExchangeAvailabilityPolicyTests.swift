import Testing
import ExchangeKit
@testable import Features

@Suite("ExchangeAvailabilityPolicy")
struct ExchangeAvailabilityPolicyTests {
    @Test("MOEX is offered in Russia regardless of language")
    func russiaRegion() {
        #expect(ExchangeAvailabilityPolicy.isMoexAvailable(region: "RU", preferredLanguage: "en-US"))
        #expect(ExchangeAvailabilityPolicy.isMoexAvailable(region: "ru", preferredLanguage: nil))
    }

    @Test("MOEX is offered to Russian-speaking devices anywhere")
    func russianLanguage() {
        #expect(ExchangeAvailabilityPolicy.isMoexAvailable(region: "KZ", preferredLanguage: "ru"))
        #expect(ExchangeAvailabilityPolicy.isMoexAvailable(region: "DE", preferredLanguage: "ru-RU"))
        #expect(ExchangeAvailabilityPolicy.isMoexAvailable(region: "", preferredLanguage: "ru_RU"))
    }

    @Test("Everyone else does not get MOEX")
    func unavailable() {
        #expect(!ExchangeAvailabilityPolicy.isMoexAvailable(region: "US", preferredLanguage: "en-US"))
        #expect(!ExchangeAvailabilityPolicy.isMoexAvailable(region: "DE", preferredLanguage: "de-DE"))
        #expect(!ExchangeAvailabilityPolicy.isMoexAvailable(region: "", preferredLanguage: nil))
        #expect(!ExchangeAvailabilityPolicy.isMoexAvailable(region: "", preferredLanguage: ""))
        // "Rusyn" and other ru-prefixed codes are not Russian.
        #expect(!ExchangeAvailabilityPolicy.isMoexAvailable(region: "UA", preferredLanguage: "rue"))
    }

    @Test("The available list keeps allCases order and only drops MOEX")
    func availableExchanges() {
        let ru = ExchangeAvailabilityPolicy.availableExchanges(region: "RU", preferredLanguage: "ru")
        #expect(ru == ExchangeID.allCases)

        let us = ExchangeAvailabilityPolicy.availableExchanges(region: "US", preferredLanguage: "en")
        #expect(!us.contains(.moex))
        #expect(us == ExchangeID.allCases.filter { $0 != .moex })
    }

    @Test("Language subtag parsing")
    func languageCode() {
        #expect(ExchangeAvailabilityPolicy.languageCode(of: "ru-RU") == "ru")
        #expect(ExchangeAvailabilityPolicy.languageCode(of: "RU_RU") == "ru")
        #expect(ExchangeAvailabilityPolicy.languageCode(of: "en") == "en")
        #expect(ExchangeAvailabilityPolicy.languageCode(of: "") == nil)
        #expect(ExchangeAvailabilityPolicy.languageCode(of: nil) == nil)
    }
}
