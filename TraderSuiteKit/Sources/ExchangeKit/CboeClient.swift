import Foundation

/// One option row from Cboe's delayed-quotes chain feed. The instrument is
/// encoded as an OCC symbol ("SPX260717C04575000"); quote fields are
/// ~15-minute-delayed.
struct CboeOptionRow: Decodable, Sendable {
    let option: String
    let bid: Double?
    let ask: Double?
    let last_trade_price: Double?
}

/// The chain document: every listed option of one underlying plus the
/// underlying's own delayed price.
struct CboeChainDocument: Decodable, Sendable {
    struct Payload: Decodable, Sendable {
        let options: [CboeOptionRow]
        let current_price: Double?
    }
    let data: Payload
}

/// Thin async client over Cboe's public delayed-quotes CDN
/// (`cdn.cboe.com/api/global/delayed_quotes/`). Free and unauthenticated;
/// data is delayed ~15 minutes. Served by Cboe itself and stable for years,
/// but NOT a documented API — parse defensively.
///
/// Symbols: indices are prefixed with "_" ("_SPX", "_XSP"), equities/ETFs are
/// plain tickers ("SPY", "AAPL"). A chain document for SPX is ~13 MB
/// (~30k rows) — always fetch per underlying, never in bulk.
public actor CboeClient {
    private let session: URLSession
    private let baseURL = URL(string: "https://cdn.cboe.com/api/global/delayed_quotes/")!

    public init(session: URLSession = .shared) {
        self.session = session
    }

    /// The full option chain of one underlying (its delayed price included).
    func fetchChain(symbol: String) async throws -> CboeChainDocument {
        let data = try await fetch(path: "options/\(symbol).json")
        do {
            return try JSONDecoder().decode(CboeChainDocument.self, from: data)
        } catch {
            throw ExchangeError.decoding(String(describing: error))
        }
    }

    /// The underlying's delayed price alone — a tiny document.
    func fetchQuote(symbol: String) async throws -> Double? {
        struct Quote: Decodable {
            struct Payload: Decodable { let current_price: Double? }
            let data: Payload
        }
        let data = try await fetch(path: "quotes/\(symbol).json")
        do {
            return try JSONDecoder().decode(Quote.self, from: data).data.current_price
        } catch {
            throw ExchangeError.decoding(String(describing: error))
        }
    }

    // MARK: Private

    private func fetch(path: String) async throws -> Data {
        guard let url = URL(string: path, relativeTo: baseURL) else {
            throw ExchangeError.network("Invalid Cboe URL")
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
            // 404 = Cboe doesn't serve this underlying.
            if http.statusCode == 404 {
                throw ExchangeError.instrumentNotFound(path)
            }
            throw ExchangeError.network("HTTP \(http.statusCode)")
        }
        return data
    }
}
