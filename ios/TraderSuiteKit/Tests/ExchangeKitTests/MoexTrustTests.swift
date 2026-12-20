import CryptoKit
import Foundation
import Security
import Testing
@testable import ExchangeKit

@Suite("MOEX TLS trust")
struct MoexTrustTests {
    @Test("The bundled root is the Russian Trusted Root CA Gosuslugi publishes")
    func rootFingerprint() {
        let digest = SHA256.hash(data: MoexTrust.rootDER)
        let hex = digest.map { String(format: "%02X", $0) }.joined(separator: ":")
        #expect(hex == MoexTrust.rootSHA256)
        let summary = SecCertificateCopySubjectSummary(MoexTrust.rootCertificate) as String?
        #expect(summary == "Russian Trusted Root CA")
    }

    @Test("Only moex.com and its subdomains get the extra root")
    func hostMatching() {
        #expect(MoexTrust.isMoexHost("iss.moex.com"))
        #expect(MoexTrust.isMoexHost("moex.com"))
        #expect(MoexTrust.isMoexHost("ISS.MOEX.COM"))
        #expect(!MoexTrust.isMoexHost("notmoex.com"))
        #expect(!MoexTrust.isMoexHost("moex.com.evil.example"))
        #expect(!MoexTrust.isMoexHost("cdn.cboe.com"))
    }

    @Test("ISS answers through the trusting session", .enabled(if: ProcessInfo.processInfo.environment["LIVE_EXCHANGE_TESTS"] == "1"))
    func liveISS() async throws {
        let url = URL(string: "https://iss.moex.com/iss/engines.json")!
        let (_, response) = try await MoexTrust.session.data(from: url)
        #expect((response as? HTTPURLResponse)?.statusCode == 200)
    }
}
