import Foundation
import Core

/// Pure functions mapping ESMA FIRDS reference docs and Bundesbank BBSSY
/// price rows to domain types for German federal securities.
///
/// Verified sources (2026-07-07):
///   reference <- FIRDS (exact `bnd_maturity_date`, `bnd_fixed_rate` %,
///                `gnr_full_name`; one doc per venue — dedupe by ISIN)
///   prices    <- BBSSY `KCP` (clean, percent of face, daily; "." = holiday)
///
/// Bund/Bobl/Schatz pay ONE annual coupon on the maturity anniversary and
/// have no amortization or offers, so the schedule is generated locally.
/// STRIPS, inflation linkers (DBRi) and discount bills are excluded — different
/// math. The issuer query also returns paper of other issuers (NRW, KfW, corporates
/// with maturity 9999-12-31; verified live 2026-11-04), so the name must also
/// identify a federal bond: see `isPlainFederalBond`.
enum GermanBondParsing {

    /// The Bund's issuer LEI — the FIRDS list query key.
    static let bundLEI = "529900AQBND3S6YJLY83"

    /// FIRDS instants are UTC midnights; day math sticks to UTC.
    static let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC") ?? .current
        return calendar
    }()

    private static let dateFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: "UTC")
        formatter.dateFormat = "yyyy-MM-dd'T'HH:mm:ss'Z'"
        return formatter
    }()

    static func parseDate(_ raw: String?) -> Date? {
        guard let raw, !raw.isEmpty else { return nil }
        // Publication instants carry fractional seconds; maturities don't.
        return dateFormatter.date(from: raw)
            ?? ISO8601DateFormatter().date(from: raw)
    }

    /// Name markers of instruments that are NOT plain fixed-coupon bonds.
    private static let excludedMarkers = [
        "DBRR", "DBRS", "DBRI",          // STRIPS bodies/coupons, linkers
        "BUBILL", "UNV.SCHATZ",          // discount money-market paper
        "O.ZINSSCH", "KUPONS PER",       // stripped principal / coupon lines
        "STRIP",                         // "Bund STRIP 27", "Bund Kapitalstrip 40"
        "INFLATIONSINDEX",
    ]

    /// First words of the names plain federal bonds actually carry.
    private static let federalNames: Set<String> = ["DBR", "OBL", "BKO"]

    /// Long-form names. Only with a coupon: at zero they are STRIPS in this
    /// feed ("Bundesrepublik Deutschland  Bond", rate 0), while real zero-coupon
    /// issues are named "DBR 0 15/08/30".
    private static let federalNamesWithCoupon: Set<String> = [
        "BUND", "BUNDESREP", "BUNDESREPUBLIK", "BUNDESOBL", "BUNDESSCHATZANW",
    ]

    static func isExcluded(name: String) -> Bool {
        let upper = name.uppercased()
        return excludedMarkers.contains { upper.contains($0) }
    }

    /// A plain fixed-coupon bond of the Federal Republic, judged by its name.
    static func isPlainFederalBond(name: String, rate: Double) -> Bool {
        guard !isExcluded(name: name) else { return false }
        let upper = name.uppercased()
        guard let word = upper.split(whereSeparator: { !$0.isLetter }).first.map(String.init),
              upper.hasPrefix(word) else { return false }
        return federalNames.contains(word) || (rate > 0 && federalNamesWithCoupon.contains(word))
    }

    /// Outstanding fixed-coupon issues: per-venue docs deduped by ISIN
    /// (newest publication wins), matured and non-vanilla rows dropped.
    static func summaries(from docs: [FIRDSBondDoc], now: Date) -> [BondSummary] {
        var newestByISIN: [String: FIRDSBondDoc] = [:]
        for doc in docs {
            guard let isin = doc.isin, !isin.isEmpty else { continue }
            guard let name = doc.gnr_full_name, let rate = doc.bnd_fixed_rate,
                  isPlainFederalBond(name: name, rate: rate) else { continue }
            guard let maturity = parseDate(doc.bnd_maturity_date), maturity > now else { continue }
            if let current = newestByISIN[isin],
               (current.publication_date ?? "") >= (doc.publication_date ?? "") {
                continue
            }
            newestByISIN[isin] = doc
        }
        return newestByISIN.values
            .compactMap { summary(from: $0, now: now) }
            .sorted { ($0.maturityDate ?? .distantFuture) < ($1.maturityDate ?? .distantFuture) }
    }

    static func summary(from doc: FIRDSBondDoc, now: Date) -> BondSummary? {
        guard let isin = doc.isin,
              let maturity = parseDate(doc.bnd_maturity_date),
              let rateDouble = doc.bnd_fixed_rate,
              let rate = Decimal(string: String(rateDouble)) else { return nil }
        let schedule = schedule(maturity: maturity, ratePercent: rate, now: now)
        let nextCoupon = schedule.flows.first { $0.kind == .coupon && $0.date > now }?.date

        return BondSummary(
            symbol: isin,
            isin: isin,
            displayName: displayName(fullName: doc.gnr_full_name ?? "", rate: rate, maturity: maturity),
            faceValue: 100,
            currencyCode: "EUR",
            couponValue: rate > 0 ? rate : nil,   // one annual coupon per 100 face
            couponPercent: rate,
            couponPeriodDays: rate > 0 ? 365 : nil,
            nextCouponDate: nextCoupon,
            maturityDate: maturity,
            offerDate: nil,
            buybackPrice: nil,
            accruedInterest: accrued(schedule: schedule, ratePercent: rate, now: now),
            listingLevel: nil,
            category: .government
        )
    }

    /// "Bund 2.5% · 08/2046" — built from reference data (the feed's names
    /// are inconsistent: "DBR 0 15/11/27", "Bund 41", "Bundesobl.Ser.193…").
    static func displayName(fullName: String, rate: Decimal, maturity: Date) -> String {
        let upper = fullName.uppercased()
        let kind: String
        if upper.contains("OBL") || upper.contains("BUNDESOBL") {
            kind = "Bobl"
        } else if upper.contains("BKO") || upper.contains("SCHATZANW") {
            kind = "Schatz"
        } else {
            kind = "Bund"
        }
        let components = calendar.dateComponents([.month, .year], from: maturity)
        let month = String(format: "%02d", components.month ?? 0)
        let rateText = NSDecimalNumber(decimal: rate).stringValue
        return "\(kind) \(rateText)% · \(month)/\(components.year ?? 0)"
    }

    /// The schedule, generated: ONE coupon of `rate` per 100 face each year
    /// on the maturity anniversary, plus the principal. Reaches ~400 days
    /// into the past so НКД always has the previous coupon to anchor on.
    static func schedule(maturity: Date, ratePercent: Decimal, now: Date) -> BondSchedule {
        var flows: [BondCashFlow] = []
        if ratePercent > 0 {
            let floor = min(now, maturity).addingTimeInterval(-400 * 86_400)
            var dates: [Date] = []
            var cursor = maturity
            while cursor > floor {
                dates.append(cursor)
                guard let previous = calendar.date(byAdding: .year, value: -1, to: cursor) else { break }
                cursor = previous
            }
            flows = dates.sorted().map {
                BondCashFlow(date: $0, amount: ratePercent, kind: .coupon)
            }
        }
        flows.append(BondCashFlow(date: maturity, amount: 100, kind: .principal))
        return BondSchedule(flows: flows, hasUndeterminedCoupons: false)
    }

    /// НКД per 100 face at `now`: the elapsed fraction of the running annual
    /// coupon, actual/actual in whole calendar days (the ICMA convention).
    static func accrued(schedule: BondSchedule, ratePercent: Decimal, now: Date) -> Decimal? {
        guard ratePercent > 0 else { return 0 }
        let coupons = schedule.flows.filter { $0.kind == .coupon }
        guard let next = coupons.first(where: { $0.date > now }) else { return nil }
        guard let previous = calendar.date(byAdding: .year, value: -1, to: next.date),
              previous <= now else { return 0 }
        let periodDays = calendar.dateComponents([.day], from: previous, to: next.date).day ?? 0
        guard periodDays > 0 else { return 0 }
        let elapsedDays = calendar.dateComponents([.day], from: previous, to: now).day ?? 0
        return ratePercent * Decimal(elapsedDays) / Decimal(periodDays)
    }

    // MARK: Prices (BBSSY CSV)

    /// Latest clean price (percent of face) + relative day change per ISIN
    /// from a BBSSY CSV. Holiday observations ("." values) are skipped.
    static func parsePrices(csv: String) -> [String: BondPrice] {
        var seriesByISIN: [String: [(date: String, value: Decimal)]] = [:]

        let lines = csv.split(whereSeparator: \.isNewline)
        guard let header = lines.first else { return [:] }
        // German responses (and no Accept-Language) use ';'; English ones (URLSession sends the
        // device's Accept-Language) use ',' with quoted titles that contain commas.
        let delimiter: Character = header.contains(";") ? ";" : ","
        let columns = splitCSVLine(header, delimiter: delimiter).map {
            $0.trimmingCharacters(in: CharacterSet(charactersIn: "\u{FEFF}\" "))
        }
        guard let isinIndex = columns.firstIndex(of: "BBK_SEIS_ISIN"),
              let itemIndex = columns.firstIndex(of: "BBK_SEIS_ITEM"),
              let dateIndex = columns.firstIndex(of: "TIME_PERIOD"),
              let valueIndex = columns.firstIndex(of: "OBS_VALUE") else { return [:] }

        for line in lines.dropFirst() {
            let cells = splitCSVLine(line, delimiter: delimiter)
            let maxIndex = max(isinIndex, itemIndex, dateIndex, valueIndex)
            guard cells.count > maxIndex else { continue }
            guard cells[itemIndex] == "KCP" else { continue }
            guard let value = Decimal(string: String(cells[valueIndex])), value > 0 else { continue }
            seriesByISIN[String(cells[isinIndex]), default: []]
                .append((String(cells[dateIndex]), value))
        }

        var prices: [String: BondPrice] = [:]
        for (isin, observations) in seriesByISIN {
            let ordered = observations.sorted { $0.date < $1.date }
            guard let last = ordered.last else { continue }
            var change: Decimal?
            if ordered.count >= 2 {
                let previous = ordered[ordered.count - 2].value
                if previous > 0 {
                    change = (last.value - previous) / previous * 100
                }
            }
            prices[isin] = BondPrice(percent: last.value, changePercent: change)
        }
        return prices
    }

    /// One CSV line split on `delimiter`, quotes removed ("" inside quotes is a literal quote).
    static func splitCSVLine<S: StringProtocol>(_ line: S, delimiter: Character) -> [String] {
        var cells: [String] = []
        var cell = ""
        var quoted = false
        var iterator = line.makeIterator()
        var pending: Character? = nil
        while let char = pending ?? iterator.next() {
            pending = nil
            if quoted {
                if char == "\"" {
                    if let next = iterator.next() {
                        if next == "\"" { cell.append("\"") } else { quoted = false; pending = next }
                    } else {
                        quoted = false
                    }
                } else {
                    cell.append(char)
                }
            } else if char == "\"" {
                quoted = true
            } else if char == delimiter {
                cells.append(cell)
                cell = ""
            } else {
                cell.append(char)
            }
        }
        cells.append(cell)
        return cells
    }
}
