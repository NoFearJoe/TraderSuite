import Foundation
import Observation

/// App-wide navigation state: which top-level tab is selected.
///
/// Lives in `AppEnvironment` so any screen can switch tabs programmatically —
/// the seam that cross-tab jumps (futures card -> option board) and dashboard
/// widget deep links will use. Per-tab `NavigationPath`s will move here when
/// those jumps are implemented; today each tab still owns its stack.
///
/// The selection is persisted, so the app reopens on the last-used tab —
/// a bonds-only trader lands in bonds, not on a generic start screen.
@MainActor
@Observable
public final class Router {
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private var _selectedTab: AppTab

    /// Persisted in UserDefaults; managed manually via access/withMutation
    /// (same pattern as `AppEnvironment.selectedExchange`).
    public var selectedTab: AppTab {
        get {
            access(keyPath: \.selectedTab)
            return _selectedTab
        }
        set {
            withMutation(keyPath: \.selectedTab) {
                _selectedTab = newValue
            }
            defaults.set(newValue.rawValue, forKey: Self.tabKey)
        }
    }

    /// First launch lands on futures — the app's original audience — until the
    /// dashboard has real widgets to offer. A saved selection always wins.
    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        let saved = defaults.string(forKey: Self.tabKey) ?? ""
        self._selectedTab = AppTab(rawValue: saved) ?? .futures
    }

    static let tabKey = "app.selectedTab"
}
