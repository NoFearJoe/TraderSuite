import SwiftUI
import ExchangeKit

/// Reliability presentation of a bond, derived from the exchange listing
/// level. MOEX quotes three levels: 1 is the top tier -> 3 stars, 3 is the
/// bottom -> 1 star.
enum BondReliability {
    static let maxStars = 3

    /// Star count for a listing level; nil = unknown level, show nothing.
    static func stars(forListingLevel level: Int?) -> Int? {
        guard let level, (1...maxStars).contains(level) else { return nil }
        return maxStars + 1 - level
    }
}

/// A row of three stars: `stars` are filled yellow, the rest stay dimmed.
struct ReliabilityStars: View {
    let stars: Int
    var size: CGFloat = 12

    var body: some View {
        HStack(spacing: 2) {
            ForEach(0..<BondReliability.maxStars, id: \.self) { index in
                Image(systemName: "star.fill")
                    .font(.system(size: size))
                    .foregroundStyle(
                        index < stars ? AnyShapeStyle(Color.yellow) : AnyShapeStyle(.quaternary)
                    )
            }
        }
        .accessibilityLabel(String(
            format: String(localized: "bond_reliability_accessibility"),
            stars, BondReliability.maxStars
        ))
    }
}

/// Locally-generated bond icon: MOEX ISS publishes no issuer artwork (and no
/// freely-licensed source of RU issuer logos exists), so — like futures'
/// `InstrumentArtwork` — the icon is derived from the issue itself. The glyph
/// follows the exchange-reported category (SECTYPE on MOEX); a name/symbol
/// heuristic and the issuer's letter remain as fallbacks for old entities
/// stored before categories existed.
struct BondIcon: View {
    @Environment(\.colorScheme) private var colorScheme
    let category: BondCategory?
    let displayName: String
    let symbol: String
    var size: CGFloat = 40

    /// White in light mode / black in dark, matching `InstrumentIcon`.
    private var glyphColor: Color { colorScheme == .dark ? .black : .white }

    /// Glyph + tint per category. nil = no category glyph, use the letter.
    static func artwork(for category: BondCategory?) -> (systemName: String, tint: Color)? {
        switch category {
        case .government: return ("building.columns", .indigo)
        case .regional:   return ("building.2", .brown)
        case .corporate:  return ("briefcase", .teal)
        case nil:         return nil
        }
    }

    private var resolvedCategory: BondCategory? {
        if let category { return category }
        // Pre-category entities: ОФЗ are recognizable by name/SECID prefix.
        if displayName.hasPrefix("ОФЗ") || symbol.hasPrefix("SU") { return .government }
        return nil
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: size * 0.25, style: .continuous)
        if let artwork = Self.artwork(for: resolvedCategory) {
            Image(systemName: artwork.systemName)
                .font(.system(size: size * 0.42, weight: .semibold))
                .foregroundStyle(glyphColor)
                .frame(width: size, height: size)
                .instrumentIconSurface(tint: artwork.tint, in: shape)
        } else {
            Text(String(displayName.prefix(1)).uppercased())
                .font(.system(size: size * 0.42, weight: .semibold))
                .foregroundStyle(glyphColor)
                .frame(width: size, height: size)
                .instrumentIconSurface(tint: .teal, in: shape)
        }
    }
}
