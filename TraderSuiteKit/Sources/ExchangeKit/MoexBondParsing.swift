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
        }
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
