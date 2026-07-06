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
            Tab(value: AppTab.home) {
                DashboardTab()
            } label: {
                Label("tab_home", image: tabImage(.home))
            }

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
        }
        // iPhone: bottom bar; iPad/macOS: adaptable sidebar.
        .tabViewStyle(.sidebarAdaptable)
        .onChange(of: router.selectedTab) { _, tab in
            env.analytics.log(.tabSelected, [.tab: tab.rawValue])
        }
        .onAppear { showOnboarding = !onboardingCompleted }
        .onboardingCover(isPresented: $showOnboarding) {
            onboardingCompleted = true
            showOnboarding = false
            env.analytics.log(.onboardingCompleted)
        }
    }
    
    private func tabImage(_ tab: AppTab) -> String {
        env.router.selectedTab == tab ? tab.image + ".fill" : tab.image
    }
}

// MARK: - Dashboard (placeholder)

/// The future widget dashboard. Until widgets ship it hosts the app-wide
/// entry point that used to live in the futures toolbar: Settings.
private struct DashboardTab: View {
    var body: some View {
        NavigationStack {
            ContentUnavailableView {
                Label("dashboard_placeholder_title", systemImage: AppTab.home.systemImage)
            } description: {
                Text("dashboard_placeholder_desc")
            }
            .navigationTitle(Text("tab_home"))
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    NavigationLink {
                        SettingsView()
                    } label: {
                        Image(systemName: "gearshape")
                    }
                    .accessibilityLabel(Text("settings_title"))
                    .accessibilityIdentifier("home.settings")
                }
            }
        }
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
