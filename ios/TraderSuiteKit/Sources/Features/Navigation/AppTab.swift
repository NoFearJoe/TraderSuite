import Foundation

/// Top-level tabs of the app. One tab per asset class plus Settings —
/// users typically trade ONE class (a bonds person rarely opens futures), so
/// the split mirrors the audience. (The widget dashboard was cut from this
/// version; a persisted "home" selection falls back to futures in `Router`.)
public enum AppTab: String, Sendable, Hashable, CaseIterable {
    /// Watchlist, search and calculators for futures — the original app.
    case futures
    /// Bond watchlist, yield/duration card, ladder (Phase: bonds UI).
    case bonds
    /// Option board, pricer and strategy builder (Phase: options UI).
    case options
    /// App settings — the LAST tab.
    case settings

    /// SF Symbol fallback (empty states reuse these; the settings tab has no
    /// custom asset and renders this symbol directly).
    public var systemImage: String {
        switch self {
        case .futures:  return "chart.line.uptrend.xyaxis"
        case .bonds:    return "banknote"
        case .options:  return "chart.dots.scatter"
        case .settings: return "gearshape"
        }
    }

    /// Asset-catalog icon (plus a ".fill" variant for the selected state).
    public var image: String {
        switch self {
        case .futures:  return "tab.futures"
        case .bonds:    return "tab.bonds"
        case .options:  return "tab.options"
        case .settings: return "tab.settings"
        }
    }
}
