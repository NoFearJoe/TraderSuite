import Foundation

/// One instrument-reference document from ESMA FIRDS (one exists per trading
/// venue and publication snapshot — dedupe by ISIN, newest publication wins).
///
/// GOTCHA: the index is schema-loose — `bnd_fixed_rate` arrives as a JSON
/// NUMBER on some documents and a STRING on others, so every field decodes
/// leniently (a malformed field drops that doc, never the whole response).
struct FIRDSBondDoc: Decodable, Sendable {
    let isin: String?
    let gnr_full_name: String?
    let bnd_maturity_date: String?
    /// Coupon rate in percent. Converted through the shortest `Double`
    /// description downstream to keep "2.5" exact in `Decimal`.
    let bnd_fixed_rate: Double?
    let publication_date: String?

    init(
        isin: String?,
        gnr_full_name: String?,
        bnd_maturity_date: String?,
        bnd_fixed_rate: Double?,
        publication_date: String?
    ) {
        self.isin = isin
        self.gnr_full_name = gnr_full_name
        self.bnd_maturity_date = bnd_maturity_date
        self.bnd_fixed_rate = bnd_fixed_rate
        self.publication_date = publication_date
    }

    private enum CodingKeys: String, CodingKey {
        case isin, gnr_full_name, bnd_maturity_date, bnd_fixed_rate, publication_date
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        isin = try? container.decodeIfPresent(String.self, forKey: .isin)
        gnr_full_name = try? container.decodeIfPresent(String.self, forKey: .gnr_full_name)
        bnd_maturity_date = try? container.decodeIfPresent(String.self, forKey: .bnd_maturity_date)
        publication_date = try? container.decodeIfPresent(String.self, forKey: .publication_date)
        if let number = try? container.decodeIfPresent(Double.self, forKey: .bnd_fixed_rate) {
            bnd_fixed_rate = number
        } else if let text = try? container.decodeIfPresent(String.self, forKey: .bnd_fixed_rate) {
            bnd_fixed_rate = Double(text)
        } else {
            bnd_fixed_rate = nil
        }
    }
}

/// Thin async client over the public ESMA FIRDS Solr index — the EU's
/// instrument reference register (exact maturity dates and coupon rates per
/// ISIN, which the Bundesbank price feed lacks). Free and unauthenticated.
///
/// GOTCHA (verified live 2026-07-07): the Solr `NOW` keyword matches nothing
/// on this index — date ranges must use explicit ISO instants.
public actor FIRDSClient {
    private let session: URLSession
    private let baseURL = URL(string: "https://registers.esma.europa.eu/solr/esma_registers_firds/select")!
    private static let fields = "isin,gnr_full_name,bnd_maturity_date,bnd_fixed_rate,publication_date"

    public init(session: URLSession = .shared) {
        self.session = session
    }

    /// Every not-yet-matured bond of one issuer (by LEI), one doc per ISIN
    /// (Solr grouping collapses the per-venue duplicates server-side).
    func fetchIssuerBonds(lei: String, maturedAfter: Date) async throws -> [FIRDSBondDoc] {
        let instant = Self.instantFormatter.string(from: maturedAfter)
        let data = try await fetch(query: [
            URLQueryItem(
                name: "q",
                value: "lei:\(lei) AND type_s:parent AND bnd_maturity_date:[\(instant) TO *]"
            ),
            URLQueryItem(name: "rows", value: "400"),
            URLQueryItem(name: "fl", value: Self.fields),
            URLQueryItem(name: "group", value: "true"),
            URLQueryItem(name: "group.field", value: "isin"),
            URLQueryItem(name: "group.limit", value: "1"),
            URLQueryItem(name: "sort", value: "publication_date desc"),
        ])
        do {
            let grouped = try JSONDecoder().decode(GroupedResponse.self, from: data)
            return grouped.grouped.isin.groups.flatMap(\.doclist.docs)
        } catch {
            throw ExchangeError.decoding(String(describing: error))
        }
    }

    /// Every venue/snapshot doc of one ISIN (caller picks the newest).
    func fetchBond(isin: String) async throws -> [FIRDSBondDoc] {
        let data = try await fetch(query: [
            URLQueryItem(name: "q", value: "isin:\(isin) AND type_s:parent"),
            URLQueryItem(name: "rows", value: "10"),
            URLQueryItem(name: "fl", value: Self.fields),
            URLQueryItem(name: "sort", value: "publication_date desc"),
        ])
        do {
            return try JSONDecoder().decode(PlainResponse.self, from: data).response.docs
        } catch {
            throw ExchangeError.decoding(String(describing: error))
        }
    }

    // MARK: Private

    private struct PlainResponse: Decodable {
        struct Body: Decodable { let docs: [FIRDSBondDoc] }
        let response: Body
    }

    private struct GroupedResponse: Decodable {
        struct Grouped: Decodable { let isin: Field }
        struct Field: Decodable { let groups: [Group] }
        struct Group: Decodable { let doclist: DocList }
        struct DocList: Decodable { let docs: [FIRDSBondDoc] }
        let grouped: Grouped
    }

    private static let instantFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: "UTC")
        formatter.dateFormat = "yyyy-MM-dd'T'HH:mm:ss'Z'"
        return formatter
    }()

    /// GOTCHA: ESMA's Solr intermittently answers 5xx (504 under load even
    /// for queries that normally take <1s) — transient failures are retried
    /// with a short backoff before giving up.
    private func fetch(query: [URLQueryItem]) async throws -> Data {
        guard var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else {
            throw ExchangeError.network("Invalid FIRDS URL")
        }
        components.queryItems = query + [URLQueryItem(name: "wt", value: "json")]
        guard let url = components.url else {
            throw ExchangeError.network("Invalid FIRDS query")
        }
        var request = URLRequest(url: url)
        request.setValue("application/json", forHTTPHeaderField: "Accept")

        var lastError = ExchangeError.network("FIRDS unavailable")
        for attempt in 0..<3 {
            if attempt > 0 {
                try? await Task.sleep(nanoseconds: UInt64(attempt) * 800_000_000)
            }
            do {
                let (data, response) = try await session.data(for: request)
                if let http = response as? HTTPURLResponse {
                    guard (200..<300).contains(http.statusCode) else {
                        lastError = ExchangeError.network("HTTP \(http.statusCode)")
                        // Retry server-side hiccups; client errors are final.
                        if (500..<600).contains(http.statusCode) { continue }
                        throw lastError
                    }
                }
                return data
            } catch let error as ExchangeError {
                throw error
            } catch {
                lastError = ExchangeError.network(String(describing: error))
            }
        }
        throw lastError
    }
}
