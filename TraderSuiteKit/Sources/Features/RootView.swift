import SwiftUI

/// App root: one tab per asset class plus the widget dashboard (see `AppTab`).
/// Requires an `AppEnvironment` in the SwiftUI environment.
///
/// - Futures is the fully-built original app (`HomeView`, with its own
///   journal in the toolbar — each asset class keeps its own journal).
/// - Home / Bonds / Options are navigation scaffolding: their real screens
///   come in later phases, only the structure and entry points exist now.
///
/// On first launch it presents the `OnboardingView` tutorial over the root,
/// gated by a persisted flag so it only appears once.
public struct RootView: View {
    @Environment(AppEnvironment.self) private var env
    /// Persisted across launches: becomes `true` once the tutorial is finished
    /// or skipped, so onboarding shows exactly once.
    @AppStorage("onboarding.completed") private var onboardingCompleted = false
    @State private var showOnboarding = false

    public init() {}

    public var body: some View {
        @Bindable var router = env.router
        TabView(selection: $router.selectedTab) {
            Tab(value: AppTab.futures) {
                HomeView()
            } label: {
                Label("tab_futures", image: tabImage(.futures))
            }

            Tab(value: AppTab.bonds) {
                BondsView()
            } label: {
                Label("tab_bonds", image: tabImage(.bonds))
            }

            Tab(value: AppTab.options) {
                OptionsView()
            } label: {
                Label("tab_options", image: tabImage(.options))
            }

            Tab(value: AppTab.settings) {
                NavigationStack {
                    SettingsView()
                }
            } label: {
                Label("settings_title", image: tabImage(.settings))
            }
        }
        // iPhone: bottom bar; iPad/macOS: adaptable sidebar.
        .tabViewStyle(.sidebarAdaptable)
        .onChange(of: router.selectedTab) { _, tab in
            env.analytics.log(.tabSelected, [.tab: tab.rawValue])
        }
        .onAppear { showOnboarding = !onboardingCompleted }
        .task { await env.subscriptions.start() }
        .onboardingCover(isPresented: $showOnboarding) {
            onboardingCompleted = true
            showOnboarding = false
            env.analytics.log(.onboardingCompleted)
        }
    }
    
    private func tabImage(_ tab: AppTab) -> String {
        let base = tab.image
        return env.router.selectedTab == tab ? base + ".fill" : base
    }
}

// MARK: - Onboarding presentation

private extension View {
    /// Presents the onboarding tutorial: full-screen on iOS, a sized sheet on macOS
    /// (where `fullScreenCover` is unavailable).
    @ViewBuilder
    func onboardingCover(isPresented: Binding<Bool>, onFinish: @escaping () -> Void) -> some View {
        #if os(iOS)
        fullScreenCover(isPresented: isPresented) {
            OnboardingView(onFinish: onFinish)
        }
        #else
        sheet(isPresented: isPresented) {
            OnboardingView(onFinish: onFinish)
                .frame(minWidth: 480, minHeight: 620)
        }
        #endif
    }
}

#Preview {
    RootView()
        .environment(AppEnvironment.inMemory())
}
