import Foundation

/// Which calculator a saved draft belongs to. The raw value is the persisted
/// `CalcDraftEntity.kindRaw` discriminator.
enum CalcKind: String {
    case lot
    case averaging
    case bond
    case option
}

/// A snapshot of the lot-sizing screen's input fields, persisted between visits.
struct LotCalcDraft: Codable, Equatable {
    var isLong: Bool = true
    var entryText: String = ""
    var stopText: String = ""
    var risk: RiskChoice = .preset(1)
    var customRiskText: String = ""

    /// Nothing worth restoring — the price fields are blank.
    var isEmpty: Bool {
        entryText.trimmingCharacters(in: .whitespaces).isEmpty
            && stopText.trimmingCharacters(in: .whitespaces).isEmpty
    }
}

/// A snapshot of the bond card's input fields, persisted between visits.
struct BondCalcDraft: Codable, Equatable {
    /// The default tax text a fresh card starts with; a draft that still holds
    /// it (with everything else blank) is not worth restoring.
    static let defaultTaxText = "13"

    var isMoneyPrice: Bool = true
    var priceText: String = ""
    var commissionText: String = ""
    var taxRateText: String = defaultTaxText
    var depositRateText: String = ""
    /// Optional so drafts saved before this field existed still decode.
    var reinvestQuantityText: String?

    /// Nothing worth restoring — every field is blank or at its default.
    var isEmpty: Bool {
        priceText.trimmingCharacters(in: .whitespaces).isEmpty
            && commissionText.trimmingCharacters(in: .whitespaces).isEmpty
            && depositRateText.trimmingCharacters(in: .whitespaces).isEmpty
            && (reinvestQuantityText ?? "").trimmingCharacters(in: .whitespaces).isEmpty
            && taxRateText == Self.defaultTaxText
    }
}

/// A snapshot of the option card's input fields, persisted between visits.
struct OptionCalcDraft: Codable, Equatable {
    var isLong: Bool = true
    var futuresPriceText: String = ""
    var premiumText: String = ""
    var stopPremiumText: String = ""
    var risk: RiskChoice = .preset(1)
    var customRiskText: String = ""
    var whatIfFuturesText: String = ""
    var whatIfVolText: String = ""
    var whatIfDaysText: String = ""

    /// Nothing worth restoring — every price field is blank.
    var isEmpty: Bool {
        [futuresPriceText, premiumText, stopPremiumText,
         whatIfFuturesText, whatIfVolText, whatIfDaysText]
            .allSatisfy { $0.trimmingCharacters(in: .whitespaces).isEmpty }
    }
}

/// One existing leg in a saved averaging draft.
struct AveragingLegDraft: Codable, Equatable {
    var entryText: String = ""
    var lotsText: String = ""
}

/// A snapshot of the averaging screen's input fields, persisted between visits.
struct AveragingCalcDraft: Codable, Equatable {
    var isLong: Bool = true
    var legs: [AveragingLegDraft] = []
    var newEntryText: String = ""
    var stopText: String = ""
    var risk: RiskChoice = .preset(1)
    var customRiskText: String = ""

    /// Nothing worth restoring — no new entry, no stop, and no filled legs.
    var isEmpty: Bool {
        newEntryText.trimmingCharacters(in: .whitespaces).isEmpty
            && stopText.trimmingCharacters(in: .whitespaces).isEmpty
            && legs.allSatisfy {
                $0.entryText.trimmingCharacters(in: .whitespaces).isEmpty
                    && $0.lotsText.trimmingCharacters(in: .whitespaces).isEmpty
            }
    }
}
