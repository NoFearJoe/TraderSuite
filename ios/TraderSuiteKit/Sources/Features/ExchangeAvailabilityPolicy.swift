import Foundation
import ExchangeKit

/// Which exchanges this device is offered. MOEX is reserved for users who
/// live in Russia (device region "RU") or whose primary device language is
/// Russian; CME / Eurex / SGX are offered everywhere. The rule is pure over
/// its region/language inputs so it is unit-testable; `currentExchanges`
/// reads the device locale. `AppEnvironment.makeDefaultRegistry` registers
/// only the available adapters, and every screen lists exchanges from the
/// registry, so an unavailable exchange never shows up in a switcher.
public enum ExchangeAvailabilityPolicy {
    /// `preferredLanguage` is a BCP-47 identifier ("ru", "ru-RU", "ru_RU").
    public static func isMoexAvailable(region: String, preferredLanguage: String?) -> Bool {
        if region.uppercased() == "RU" { return true }
        return languageCode(of: preferredLanguage) == "ru"
    }

    /// `ExchangeID.allCases` minus the exchanges this device may not use.
    public static func availableExchanges(region: String, preferredLanguage: String?) -> [ExchangeID] {
        let moex = isMoexAvailable(region: region, preferredLanguage: preferredLanguage)
        return ExchangeID.allCases.filter { $0 != .moex || moex }
    }

    /// The exchanges available on this device, by its region and primary language.
    public static var currentExchanges: [ExchangeID] {
        availableExchanges(
            region: Locale.current.region?.identifier ?? "",
            preferredLanguage: Locale.preferredLanguages.first
        )
    }

    /// The language subtag of a BCP-47 / POSIX identifier, lowercased.
    static func languageCode(of identifier: String?) -> String? {
        guard let identifier else { return nil }
        let code = identifier.split(whereSeparator: { $0 == "-" || $0 == "_" }).first
        guard let code, !code.isEmpty else { return nil }
        return code.lowercased()
    }
}
