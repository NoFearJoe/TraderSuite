import Foundation

/// One auction record from the TreasuryDirect securities API. Every field the
/// API sends is a string; parsing to domain types happens in `TreasuryParsing`.
/// A security that was reopened appears once PER AUCTION with the same CUSIP.
struct TDSecurityRecord: Decodable, Sendable {
    let cusip: String
    let securityType: String
    let interestRate: String?
    let maturityDate: String?
    let datedDate: String?
    let issueDate: String?
    let firstInterestPaymentDate: String?
    let accruedInterestPer1000: String?
    /// "Yes"/"No" — inflation-linked issues sneak into type queries after
    /// conversions; excluded explicitly.
    let tips: String?
}

/// Thin async HTTP client over the official TreasuryDirect securities API.
/// Base URL: https://www.treasurydirect.gov/TA_WS/securities/
///
/// Free and unauthenticated. GOTCHA (verified live 2026-07-07): the `days`
/// query parameter is IGNORED — a type query returns the FULL auction history
/// of that type (Notes ≈ 2k rows), so outstanding issues are filtered and
/// reopenings deduped client-side (`TreasuryParsing`).
public actor TreasuryDirectClient {
    private let session: URLSession
    private let baseURL = URL(string: "https://www.treasurydirect.gov/TA_WS/securities/")!

    public init(session: URLSession = .shared) {
        self.session = session
    }

    /// Every auction record of one security type ("Note", "Bond").
    func fetchSecurities(type: String) async throws -> [TDSecurityRecord] {
        try await fetch(query: [URLQueryItem(name: "type", value: type)])
    }

    /// Every auction record (reopenings included) of one CUSIP.
    func fetchSecurity(cusip: String) async throws -> [TDSecurityRecord] {
        try await fetch(query: [URLQueryItem(name: "cusip", value: cusip)])
    }

    // MARK: Private

    private func fetch(query: [URLQueryItem]) async throws -> [TDSecurityRecord] {
        let full = baseURL.appendingPathComponent("search")
        guard var components = URLComponents(url: full, resolvingAgainstBaseURL: false) else {
            throw ExchangeError.network("Invalid TreasuryDirect URL")
        }
        components.queryItems = query + [URLQueryItem(name: "format", value: "json")]
        guard let url = components.url else {
            throw ExchangeError.network("Invalid TreasuryDirect query")
        }

        var request = URLRequest(url: url)
        request.setValue("application/json", forHTTPHeaderField: "Accept")

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            throw ExchangeError.network(String(describing: error))
        }
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
            throw ExchangeError.network("HTTP \(http.statusCode)")
        }
        do {
            return try JSONDecoder().decode([TDSecurityRecord].self, from: data)
        } catch {
            throw ExchangeError.decoding(String(describing: error))
        }
    }
}
