import Testing
import Foundation
import ExchangeKit
@testable import Features

@MainActor
@Suite("Price and expiration formatting")
struct FormattingTests {
    private let us = Locale(identifier: "en_US")

    private func d(_ s: String) -> Decimal { Decimal(string: s)! }

    @Test("A price shows as many decimals as the tick has, at least two")
    func prices() {
        #expect(formatPrice(d("0.0000005"), tick: d("0.0000005"), locale: us) == "0.0000005")
        #expect(formatPrice(d("0.0065005"), tick: d("0.0000005"), locale: us) == "0.0065005")
        #expect(formatPrice(d("1.0855"), tick: d("0.00005"), locale: us) == "1.0855")
        #expect(formatPrice(d("85000"), tick: 1, locale: us) == "85 000")
        #expect(formatPrice(d("79500.5"), tick: 1, locale: us) == "79 500.5")
    }

    @Test("A value too small to show reads as plain zero, without a minus")
    func noNegativeZero() {
        #expect(formatDecimal(d("-0.0000001")) == "0")
        #expect(formatMoney(d("-0.004"), currencyCode: "RUB") == "0 RUB")
        #expect(formatPrice(d("-0.001"), tick: d("0.01"), locale: us) == "0")
        #expect(formatDecimal(d("-0.5")).hasPrefix("-"))
        #expect(formatPrice(d("-0.01"), tick: d("0.01"), locale: us) == "-0.01")
    }

    @Test("A computed average rounds to the price's precision")
    func averages() {
        let average = Decimal(2_942_500) / 37   // 79527.027027…
        #expect(formatPrice(average, tick: 1, locale: us) == "79 527.03")
    }

    @Test("A tick with double-precision noise from the store still reads clean")
    func noisyTick() {
        let noisy = d("0.00000050000000000001")
        #expect(fractionDigits(of: noisy) == 7)
        #expect(fractionDigits(of: d("0.25")) == 2)
        #expect(fractionDigits(of: 1) == 0)
    }

    private func midnight(_ zone: TimeZone, _ y: Int, _ m: Int, _ day: Int) -> Date {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return calendar.date(from: DateComponents(year: y, month: m, day: day))!
    }

    @Test("An SGX expiration reads as its own date, not the day before in Moscow")
    func sgxDate() {
        let expiration = midnight(ExchangeID.sgx.timeZone, 2026, 3, 12)
        #expect(formatDate(expiration, in: ExchangeID.sgx.timeZone, locale: us) == "Mar 12, 2026")
    }

    @Test("An SGX contract is alive through its last trading day")
    func sgxStatus() {
        let zone = ExchangeID.sgx.timeZone
        let expiration = midnight(zone, 2026, 3, 12)
        let lastDayNoon = midnight(zone, 2026, 3, 12).addingTimeInterval(12 * 3600)
        #expect(ExpirationPolicy.status(expiration: expiration, now: lastDayNoon, timeZone: zone) == .expiringSoon(daysLeft: 0))
        // The same instant in Moscow time wrongly reads as already past.
        #expect(ExpirationPolicy.status(expiration: expiration, now: lastDayNoon) == .expired)
        let nextDay = midnight(zone, 2026, 3, 13)
        #expect(ExpirationPolicy.status(expiration: expiration, now: nextDay, timeZone: zone) == .expired)
    }

    @Test("A reminder keeps the trade date of the exchange")
    func sgxReminder() {
        let zone = ExchangeID.sgx.timeZone
        let contract = WatchlistExpiry(
            family: "NK", symbol: "NKH26",
            expiration: midnight(zone, 2026, 3, 12), exchangeTimeZone: zone
        )
        let tz = TimeZone(identifier: "Europe/Moscow")!
        let fire = ExpirationNotificationBuilder.build(
            for: [contract], now: midnight(zone, 2026, 1, 1), leadDays: [0], timeZone: tz
        )[0].fireDate
        var local = Calendar(identifier: .gregorian)
        local.timeZone = tz
        #expect(local.component(.day, from: fire) == 12)
    }

    @Test("A strike keeps its own decimals: MOEX lists 1.195 and 0.081")
    func strikeDecimals() {
        let ru = Locale(identifier: "ru_RU")
        #expect(formatStrike(Decimal(string: "1.195")!, locale: ru) == "1,195")
        #expect(formatStrike(Decimal(string: "0.081")!, locale: ru) == "0,081")
        #expect(formatStrike(Decimal(string: "182.5")!, locale: ru) == "182,5")
        #expect(formatStrike(Decimal(90_000), locale: ru) == "90 000")
    }
}
