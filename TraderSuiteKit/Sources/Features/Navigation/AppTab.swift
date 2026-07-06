import Foundation

/// Top-level tabs of the app. One tab per asset class plus the dashboard —
/// users typically trade ONE class (a bonds person rarely opens futures), so
/// the split mirrors the audience, and the dashboard gives cross-class
/// shortcuts via widgets (future phase).
public enum AppTab: String, Sendable, Hashable, CaseIterable {
    /// Customizable widget dashboard (quick actions + summaries).
    case home
    /// Watchlist, search and calculators for futures — the original app.
    case futures
    /// Bond watchlist, yield/duration card, ladder (Phase: bonds UI).
    case bonds
    /// Option board, pricer and strategy builder (Phase: options UI).
    case options

    /// SF Symbol shown in the tab bar (and later on dashboard widgets).
    public var systemImage: String {
        switch self {
        case .home:    return "square.grid.2x2"
        case .futures: return "chart.line.uptrend.xyaxis"
        case .bonds:   return "banknote"
        case .options: return "chart.dots.scatter"
        }
    }
    
    public var image: String {
        switch self {
        case .home:    return "tab.home"
        case .futures: return "tab.futures"
        case .bonds:   return "tab.bonds"
        case .options: return "tab.options"
        }
    }
}
