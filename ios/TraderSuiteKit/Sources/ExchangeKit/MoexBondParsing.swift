import Foundation
import Core

/// Pure functions mapping ISS bond documents to domain types.
///
/// Verified ISS field mapping (stock/bonds `securities` block):
///   symbol          <- SECID
///   isin            <- ISIN
///   displayName     <- SHORTNAME
///   faceValue       <- FACEVALUE      currency <- FACEUNIT
///   couponValue     <- COUPONVALUE    couponPercent <- COUPONPERCENT
///   couponPeriod    <- COUPONPERIOD   (days)
///   nextCouponDate  <- NEXTCOUPON     maturity <- MATDATE
///   offerDate       <- OFFERDATE      buybackPrice <- BUYBACKPRICE
///   accrued (НКД)   <- ACCRUEDINT
/// The list contains one row per trading board — the same SECID repeats — so
/// rows are deduplicated by SECID keeping the first occurrence.
///
/// Schedules come from `securities/{secid}/bondization` (blocks `coupons` +
/// `amortizations`, lowercase columns `coupondate`/`amortdate`, `value_rub`).
enum MoexBondParsing {

    enum Col {
        static let secid = "SECID"
        static let isin = "ISIN"
        static let shortName = "SHORTNAME"
        static let faceValue = "FACEVALUE"
        static let faceUnit = "FACEUNIT"
        static let couponValue = "COUPONVALUE"
        static let couponPercent = "COUPONPERCENT"
        static let couponPeriod = "COUPONPERIOD"
        static let nextCoupon = "NEXTCOUPON"
        static let maturityDate = "MATDATE"
        static let offerDate = "OFFERDATE"
        static let buybackPrice = "BUYBACKPRICE"
        static let accruedInterest = "ACCRUEDINT"
        static let listLevel = "LISTLEVEL"
        static let secType = "SECTYPE"
    }

    /// Verified MOEX SECTYPE codes on the bonds market:
    ///   3 = ОФЗ, 4 = субфедеральные, C = муниципальные,
    ///   6 = корпоративные, 7 = МФО, 8 = биржевые (корпоративные программы).
    static func category(fromSecType raw: String?) -> BondCategory? {
        switch raw {
        case "3":           return .government
        case "4", "C":      return .regional
        case "6", "7", "8": return .corporate
        default:            return nil
        }
    }

    /// ISS uses the legacy "SUR" code for the ruble — normalize to ISO "RUB".
    static func normalizeCurrency(_ raw: String?) -> String {
        guard let raw, !raw.isEmpty else { return "RUB" }
        return raw == "SUR" ? "RUB" : raw
    }

    /// ISS marks "no date" as "0000-00-00" — treat those as nil.
    static func parseOptionalDate(_ value: ISSValue?) -> Date? {
        guard let string = value?.stringValue, !string.hasPrefix("0000") else { return nil }
        return MoexParsing.parseDate(string)
    }

    /// Per-SECID market prices from the `marketdata` block (also one row per
    /// board — the first row with a price wins). LAST = intraday last trade,
    /// MARKETPRICE = weighted average, LASTTOPREVPRICE = day change in %.
    static func parsePrices(_ document: ISSDocument) -> [String: (price: Decimal, change: Decimal?)] {
        guard let block = document["marketdata"] else { return [:] }
        var prices: [String: (price: Decimal, change: Decimal?)] = [:]
        for row in block.rows() {
            guard let secid = row[Col.secid]?.stringValue,
                  prices[secid] == nil,
                  let price = row["LAST"]?.decimalValue ?? row["MARKETPRICE"]?.decimalValue,
                  price > 0 else { continue }
            prices[secid] = (price, row["LASTTOPREVPRICE"]?.decimalValue)
        }
        return prices
    }

    static func parseBonds(_ document: ISSDocument) -> [BondSummary] {
        guard let block = document["securities"] else { return [] }
        let prices = parsePrices(document)
        let yields = parseYields(document)
        var seen: Set<String> = []
        return block.rows().compactMap { row in
            guard let secid = row[Col.secid]?.stringValue, !secid.isEmpty,
                  seen.insert(secid).inserted,
                  let faceValue = row[Col.faceValue]?.decimalValue, faceValue > 0 else {
                return nil
            }
            let periodDays = row[Col.couponPeriod]?.decimalValue
                .map { NSDecimalNumber(decimal: $0).intValue }
            return BondSummary(
                symbol: secid,
                isin: row[Col.isin]?.stringValue,
                displayName: row[Col.shortName]?.stringValue ?? secid,
                faceValue: faceValue,
                currencyCode: normalizeCurrency(row[Col.faceUnit]?.stringValue),
                couponValue: row[Col.couponValue]?.decimalValue,
                couponPercent: row[Col.couponPercent]?.decimalValue,
                couponPeriodDays: periodDays,
                nextCouponDate: parseOptionalDate(row[Col.nextCoupon]),
                maturityDate: parseOptionalDate(row[Col.maturityDate]),
                offerDate: parseOptionalDate(row[Col.offerDate]),
                buybackPrice: row[Col.buybackPrice]?.decimalValue,
                accruedInterest: row[Col.accruedInterest]?.decimalValue,
                listingLevel: row[Col.listLevel]?.decimalValue
                    .map { NSDecimalNumber(decimal: $0).intValue },
                category: category(fromSecType: row[Col.secType]?.stringValue),
                lastPricePercent: prices[secid]?.price,
                priceChangePercent: prices[secid]?.change
            )
            .with(yields[secid], couponType: couponType(details: row["COUPON_DETAILS"]?.stringValue,
                                                        bondType: row["BONDTYPE"]?.stringValue),
                  isAmortizing: row["BONDTYPE"]?.stringValue.map { $0.lowercased().contains("амортиз") })
        }
    }

    /// Quoted yields beyond this (in percent, either sign) are dropped as noise: a bond days from
    /// redemption at an off price quotes millions of percent (verified live 2026-12-06).
    static let maxSaneYieldPercent: Decimal = 200

    /// A bond's quoted yield figures (`marketdata_yields`).
    struct MarketYield: Equatable {
        let yieldPercent: Decimal?
        let yieldToOffer: Bool
        let durationDays: Int?
        let spreadBp: Int?
    }

    /// The exchange's quoted yield, duration and G-spread per SECID from `marketdata_yields` (one row
    /// per board too: the first row wins). `YIELDDATETYPE` = "OFFER" when the yield runs to the offer.
    static func parseYields(_ document: ISSDocument) -> [String: MarketYield] {
        guard let block = document["marketdata_yields"] else { return [:] }
        var yields: [String: MarketYield] = [:]
        for row in block.rows() {
            guard let secid = row[Col.secid]?.stringValue, yields[secid] == nil else { continue }
            let effective = row["EFFECTIVEYIELD"]?.decimalValue
            let sane = effective.map { $0 != 0 && abs($0) <= maxSaneYieldPercent } ?? false
            let duration = row["DURATION"]?.decimalValue.map(truncatedInt)
            yields[secid] = MarketYield(
                yieldPercent: sane ? effective : nil,
                yieldToOffer: row["YIELDDATETYPE"]?.stringValue == "OFFER",
                durationDays: duration.flatMap { $0 > 0 ? $0 : nil },
                spreadBp: sane ? row["GSPREADBP"]?.decimalValue.map(truncatedInt) : nil
            )
        }
        return yields
    }

    /// Toward zero, as Kotlin's `BigDecimal.toInt()`.
    static func truncatedInt(_ value: Decimal) -> Int {
        var input = value
        var result = Decimal()
        NSDecimalRound(&result, &input, 0, value < 0 ? .up : .down)
        return NSDecimalNumber(decimal: result).intValue
    }

    /// How the coupon is set, from `COUPON_DETAILS` ("Ключевая ставка", "Ставка RUONIA", "ИПЦ",
    /// "Фиксированный …") and, when that is empty, `BONDTYPE` ("Облигация с плавающим купоном",
    /// "Линкер/…"). Nil when neither says.
    static func couponType(details: String?, bondType: String?) -> BondCouponType? {
        let d = details?.lowercased() ?? ""
        if d.contains("ипц") { return .indexed }
        if d.contains("ruonia") || d.contains("ключев") || d.contains("ставк") { return .floating }
        if d.contains("фикс") { return .fixed }
        let t = bondType?.lowercased() ?? ""
        if t.contains("линкер") || t.contains("индексир") { return .indexed }
        if t.contains("плавающ") { return .floating }
        if t.contains("фиксирован") { return .fixed }
        return nil
    }

    /// Issuers by SECID from the `securities` search (`securities.json?q=`, LOWERCASE columns).
    static func parseIssuers(_ document: ISSDocument) -> [String: BondIssuer] {
        guard let block = document["securities"] else { return [:] }
        var issuers: [String: BondIssuer] = [:]
        for row in block.rows() {
            guard let secid = row["secid"]?.stringValue, issuers[secid] == nil,
                  let id = row["emitent_id"]?.decimalValue,
                  let name = row["emitent_title"]?.stringValue?.trimmingCharacters(in: .whitespaces), !name.isEmpty
            else { continue }
            issuers[secid] = BondIssuer(id: NSDecimalNumber(decimal: id).stringValue, name: name)
        }
        return issuers
    }

    /// The G-curve's `yearyields` block (term `period` in years, `value` in percent), ascending; nil
    /// with fewer than two points.
    static func parseYieldCurve(_ document: ISSDocument) -> YieldCurve? {
        guard let block = document["yearyields"] else { return nil }
        var points: [YieldCurve.Point] = []
        var date: String?
        for row in block.rows() {
            guard let years = row["period"]?.decimalValue, let value = row["value"]?.decimalValue, years > 0 else { continue }
            points.append(YieldCurve.Point(years: NSDecimalNumber(decimal: years).doubleValue,
                                           yieldPercent: NSDecimalNumber(decimal: value).doubleValue))
            if date == nil, let day = row["tradedate"]?.stringValue, MoexParsing.parseDate(day) != nil { date = day }
        }
        guard points.count >= 2 else { return nil }
        return YieldCurve(points: points.sorted { $0.years < $1.years }, date: date)
    }

    /// One page of a `bondization` document. `rowCount` is the raw row count
    /// (needed for paging). Coupons with a not-yet-determined value (floaters)
    /// are counted in `undeterminedCoupons` and, when an earlier coupon value
    /// is known, emitted as ESTIMATED flows carrying that value — dropping
    /// them entirely hid the payments and understated yields.
    /// `lastKnownCouponValue` carries the estimation seed to the next page.
    struct CashFlowPage {
        let flows: [BondCashFlow]
        let rowCount: Int
        let undeterminedCoupons: Int
        let lastKnownCouponValue: Decimal?
    }

    static func parseCashFlows(
        _ document: ISSDocument,
        previousKnownCouponValue: Decimal? = nil
    ) -> CashFlowPage {
        var flows: [BondCashFlow] = []
        var rowCount = 0
        var undetermined = 0
        var lastKnown = previousKnownCouponValue

        if let coupons = document["coupons"] {
            let rows = coupons.rows()
            rowCount = max(rowCount, rows.count)
            for row in rows {
                guard let date = parseOptionalDate(row["coupondate"]) else { continue }
                if let amount = (row["value_rub"] ?? row["value"])?.decimalValue {
                    lastKnown = amount
                    flows.append(BondCashFlow(date: date, amount: amount, kind: .coupon))
                } else {
                    undetermined += 1
                    if let estimate = lastKnown {
                        flows.append(BondCashFlow(
                            date: date, amount: estimate, kind: .coupon, isEstimated: true
                        ))
                    }
                }
            }
        }
        if let amortizations = document["amortizations"] {
            let rows = amortizations.rows()
            rowCount = max(rowCount, rows.count)
            for row in rows {
                guard let date = parseOptionalDate(row["amortdate"]),
                      let amount = (row["value_rub"] ?? row["value"])?.decimalValue else {
                    continue
                }
                flows.append(BondCashFlow(date: date, amount: amount, kind: .principal))
            }
        }
        return CashFlowPage(
            flows: flows,
            rowCount: rowCount,
            undeterminedCoupons: undetermined,
            lastKnownCouponValue: lastKnown
        )
    }
}

extension BondSummary {
    /// The summary with the exchange's quoted yield figures and coupon kind.
    func with(_ yield: MoexBondParsing.MarketYield?, couponType: BondCouponType?, isAmortizing: Bool?) -> BondSummary {
        var copy = self
        copy.yieldPercent = yield?.yieldPercent
        copy.yieldToOffer = yield?.yieldToOffer ?? false
        copy.durationDays = yield?.durationDays
        copy.spreadBp = yield?.spreadBp
        copy.couponType = couponType
        copy.isAmortizing = isAmortizing
        return copy
    }
}
