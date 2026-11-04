import SwiftUI

/// Free-tier caps for non-subscribers. The free tier is deliberately roomy:
/// watchlists, favorites, the journal and expiration notifications are all
/// unlimited — the subscription sells deposits, trade analytics, extra bond
/// portfolios and strategies.
enum SubscriptionLimit {
    static let depositsPerExchange = 1
    /// Bond portfolios (creation AND duplication count against it).
    static let bondPortfolios = 1
}

/// Intercepts taps with the paywall when `isBlocked` is true. When false the
/// modifier is a no-op.
struct ProGateModifier: ViewModifier {
    @Environment(AppEnvironment.self) private var env
    let isBlocked: Bool
    /// Which free-tier cap this gate guards — reported on `paywall_blocked`.
    let feature: AnalyticsFeature
    @State private var showPaywall = false

    func body(content: Content) -> some View {
        content
            // While gated, stop the wrapped control from receiving the tap so its
            // own action can't fire alongside the paywall button below. Otherwise a
            // single tap triggers both, and when the wrapped action also presents a
            // sheet (e.g. the notification setup), two presentations race — SwiftUI
            // logs "...already presenting..." and one is immediately dismissed.
            // `allowsHitTesting` (not `disabled`) keeps the control's normal look.
            .allowsHitTesting(!isBlocked)
            .overlay {
                if isBlocked {
                    Button {
                        env.analytics.log(.paywallBlocked, [.feature: feature.rawValue])
                        showPaywall = true
                    } label: {
                        Color.clear.contentShape(Rectangle())
                    }
                }
            }
            .sheet(isPresented: $showPaywall) {
                SubscriptionView()
                    .onAppear { env.analytics.log(.paywallShown, [.source: AnalyticsSource.proGate.rawValue]) }
            }
    }
}

extension View {
    /// Intercepts taps and presents the subscription paywall when `isBlocked` is true.
    /// - Parameter feature: the free-tier cap being guarded, for `paywall_blocked` analytics.
    func proGated(_ isBlocked: Bool, feature: AnalyticsFeature) -> some View {
        modifier(ProGateModifier(isBlocked: isBlocked, feature: feature))
    }
}

// MARK: - Locked-state markers

/// A compact "PRO" capsule marking a subscription-only entry point, so free
/// users see the lock BEFORE tapping (the gates themselves only intercept the
/// tap). Show it only while the feature is locked — pair with an `if` or the
/// `proCrowned` helper below.
struct ProBadge: View {
    var body: some View {
        HStack(spacing: 3) {
            Image(systemName: "crown.fill")
                .font(.system(size: 8, weight: .bold))
            Text(verbatim: "PRO")
                .font(.system(size: 10, weight: .heavy))
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 7)
        .padding(.vertical, 3)
        .background(Capsule().fill(Color.orange.gradient))
        .accessibilityLabel(Text("section_subscription"))
    }
}

extension View {
    /// Gold tint marking a locked, subscription-only toolbar control — the
    /// navbar counterpart of `ProBadge` (a corner badge doesn't fit there:
    /// the button capsule clips anything outside its bounds). No-op when
    /// unlocked.
    @ViewBuilder
    func proTinted(_ locked: Bool) -> some View {
        if locked {
            foregroundStyle(Color.proGold)
        } else {
            self
        }
    }
}

extension Color {
    /// Metallic gold (#D4AF37) shared by the locked-state markers — pure
    /// yellow washes out on the navbar's light background.
    static let proGold = Color(red: 0.83, green: 0.69, blue: 0.22)
}
