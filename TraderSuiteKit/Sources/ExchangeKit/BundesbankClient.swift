import Foundation

/// Thin async client over the Bundesbank open statistics API (SDMX REST),
/// dataset BBSSY — daily prices of listed Federal securities by ISIN.
/// Free and unauthenticated.
///
/// GOTCHAS (verified live 2026-07-07):
/// - The API is picky about `Accept`: anything but an exact SDMX media type
///   (e.g. `application/vnd.sdmx.data+csv;version=1.0.0`) gets HTTP 406.
/// - `lastNObservations` is ignored — bound the response with `startPeriod`.
/// - Series key: D.{ITEM}.EUR.{CLASS}.{ISIN}.{RATING}; ITEM `KCP` = clean
///   price in percent of face, `KDP` = dirty price; `+` ORs values inside a
///   dimension, an empty position wildcards it.
/// - Non-trading days come as observations with value "." — skip them.
public actor BundesbankClient {
    private let session: URLSession
    private let baseURL = URL(string: "https://api.statistiken.bundesbank.de/rest/data/BBSSY/")!

    public init(session: URLSession = .shared) {
        self.session = session
    }

    /// Raw CSV of daily CLEAN prices (percent of face) for the ISINs since
    /// `startPeriod` — one batched request for the whole watch list.
    func fetchCleanPrices(isins: [String], startPeriod: String) async throws -> String {
        let key = "D.KCP.EUR..\(isins.joined(separator: "+"))."
        let url = baseURL.appendingPathComponent(key)
        guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            throw ExchangeError.network("Invalid Bundesbank URL")
        }
        components.queryItems = [URLQueryItem(name: "startPeriod", value: startPeriod)]
        guard let requestURL = components.url else {
            throw ExchangeError.network("Invalid Bundesbank query")
        }

        var request = URLRequest(url: requestURL)
        request.setValue("application/vnd.sdmx.data+csv;version=1.0.0", forHTTPHeaderField: "Accept")

        // Public statistics services hiccup — retry transient failures once
        // before giving up (same policy as `FIRDSClient`).
        var lastError = ExchangeError.network("Bundesbank unavailable")
        for attempt in 0..<2 {
            if attempt > 0 {
                try? await Task.sleep(nanoseconds: 800_000_000)
            }
            do {
                let (data, response) = try await session.data(for: request)
                if let http = response as? HTTPURLResponse {
                    // 404 = none of the requested series exist (e.g. brand-new
                    // ISINs the Bundesbank does not track yet) — that's "no
                    // prices", not an error.
                    if http.statusCode == 404 { return "" }
                    guard (200..<300).contains(http.statusCode) else {
                        lastError = ExchangeError.network("HTTP \(http.statusCode)")
                        if (500..<600).contains(http.statusCode) { continue }
                        throw lastError
                    }
                }
                return String(decoding: data, as: UTF8.self)
            } catch let error as ExchangeError {
                throw error
            } catch {
                lastError = ExchangeError.network(String(describing: error))
            }
        }
        throw lastError
    }
}
