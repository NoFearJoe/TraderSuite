import Testing
import Foundation
@testable import Features

@MainActor
@Suite("Router")
struct RouterTests {

    /// A unique, empty defaults suite per test so runs don't leak state.
    private func freshDefaults() -> UserDefaults {
        let name = "router-tests-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name)!
        defaults.removePersistentDomain(forName: name)
        return defaults
    }

    @Test("First launch lands on the futures tab")
    func defaultTab() {
        #expect(Router(defaults: freshDefaults()).selectedTab == .futures)
    }

    @Test("The selected tab persists and restores across launches")
    func persistence() {
        let defaults = freshDefaults()
        let router = Router(defaults: defaults)
        router.selectedTab = .bonds
        #expect(Router(defaults: defaults).selectedTab == .bonds)
    }

    @Test("An unknown stored value falls back to futures")
    func garbageFallsBack() {
        let defaults = freshDefaults()
        defaults.set("stocks", forKey: Router.tabKey)
        #expect(Router(defaults: defaults).selectedTab == .futures)
    }

    @Test("Every tab provides a tab-bar icon")
    func icons() {
        for tab in AppTab.allCases {
            #expect(!tab.systemImage.isEmpty)
        }
    }
}
