import Foundation

/// Which calculator a saved draft belongs to. The raw value is the persisted
/// `CalcDraftEntity.kindRaw` discriminator.
enum CalcKind: String {
    case lot
    case averaging
    case bond
    case option
}

/// A snapshot of the lot-sizing screen's input fields, persisted between visits. Fields added later
/// (mode, lots, take-profits) decode with defaults from older drafts.
struct LotCalcDraft: Codable, Equatable {
    var isLong: Bool = true
    /// What the calculator solves for (iOS 2026-12-20, as on the web).
    var mode: LotCalcMode = .lots
    var entryText: String = ""
    var stopText: String = ""
    /// The typed lots, an input of the risk and stop modes.
    var lotsText: String = ""
    var risk: RiskChoice = .preset(1)
    var customRiskText: String = ""
    var takeProfits: [TakeProfitDraft] = []

    init(isLong: Bool = true, mode: LotCalcMode = .lots, entryText: String = "", stopText: String = "",
         lotsText: String = "", risk: RiskChoice = .preset(1), customRiskText: String = "",
         takeProfits: [TakeProfitDraft] = []) {
        self.isLong = isLong
        self.mode = mode
        self.entryText = entryText
        self.stopText = stopText
        self.lotsText = lotsText
        self.risk = risk
        self.customRiskText = customRiskText
        self.takeProfits = takeProfits
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        isLong = try c.decodeIfPresent(Bool.self, forKey: .isLong) ?? true
        mode = (try? c.decodeIfPresent(LotCalcMode.self, forKey: .mode)) ?? .lots
        entryText = try c.decodeIfPresent(String.self, forKey: .entryText) ?? ""
        stopText = try c.decodeIfPresent(String.self, forKey: .stopText) ?? ""
        lotsText = try c.decodeIfPresent(String.self, forKey: .lotsText) ?? ""
        risk = try c.decodeIfPresent(RiskChoice.self, forKey: .risk) ?? .preset(1)
        customRiskText = try c.decodeIfPresent(String.self, forKey: .customRiskText) ?? ""
        takeProfits = try c.decodeIfPresent([TakeProfitDraft].self, forKey: .takeProfits) ?? []
    }

    /// Nothing worth restoring — the price and lot fields are blank and no take-profit is typed.
    var isEmpty: Bool {
        entryText.trimmingCharacters(in: .whitespaces).isEmpty
            && stopText.trimmingCharacters(in: .whitespaces).isEmpty
            && lotsText.trimmingCharacters(in: .whitespaces).isEmpty
            && takeProfits.allSatisfy(\.isBlank)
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
    /// Levels for the WHOLE position from the average price (iOS 2026-12-20, as on the web).
    var takeProfits: [TakeProfitDraft] = []

    init(isLong: Bool = true, legs: [AveragingLegDraft] = [], newEntryText: String = "", stopText: String = "",
         risk: RiskChoice = .preset(1), customRiskText: String = "", takeProfits: [TakeProfitDraft] = []) {
        self.isLong = isLong
        self.legs = legs
        self.newEntryText = newEntryText
        self.stopText = stopText
        self.risk = risk
        self.customRiskText = customRiskText
        self.takeProfits = takeProfits
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        isLong = try c.decodeIfPresent(Bool.self, forKey: .isLong) ?? true
        legs = try c.decodeIfPresent([AveragingLegDraft].self, forKey: .legs) ?? []
        newEntryText = try c.decodeIfPresent(String.self, forKey: .newEntryText) ?? ""
        stopText = try c.decodeIfPresent(String.self, forKey: .stopText) ?? ""
        risk = try c.decodeIfPresent(RiskChoice.self, forKey: .risk) ?? .preset(1)
        customRiskText = try c.decodeIfPresent(String.self, forKey: .customRiskText) ?? ""
        takeProfits = try c.decodeIfPresent([TakeProfitDraft].self, forKey: .takeProfits) ?? []
    }

    /// Nothing worth restoring — no new entry, no stop, no filled legs and no take-profit.
    var isEmpty: Bool {
        newEntryText.trimmingCharacters(in: .whitespaces).isEmpty
            && stopText.trimmingCharacters(in: .whitespaces).isEmpty
            && takeProfits.allSatisfy(\.isBlank)
            && legs.allSatisfy {
                $0.entryText.trimmingCharacters(in: .whitespaces).isEmpty
                    && $0.lotsText.trimmingCharacters(in: .whitespaces).isEmpty
            }
    }
}
