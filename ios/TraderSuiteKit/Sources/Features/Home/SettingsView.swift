import SwiftUI
import StoreKit
import WebKit

/// Legal documents required by App Review for auto-renewable subscriptions.
/// Shown in-app (paywall policy sheets + Settings) via `LegalDocumentView`,
/// so the URL itself is never exposed; the privacy URL must stay in sync with
/// the App Store metadata link.
enum LegalLinks {
    static let privacyPolicy = URL(string: "https://nofearjoe.github.io/TraderSuite/privacy.html")!
    /// Apple's standard Terms of Use (EULA); also referenced in the App Description.
    static let termsOfUse = URL(string: "https://www.apple.com/legal/internet-services/itunes/dev/stdeula/")!
}

/// Renders a legal document in-app with no browser chrome, keeping the URL
/// out of sight. Used as a sheet from Settings and as the paywall's policy
/// destination.
struct LegalDocumentView: View {
    @Environment(\.dismiss) private var dismiss
    let title: LocalizedStringKey
    let url: URL

    var body: some View {
        NavigationStack {
            WebView(url: url)
                .navigationTitle(Text(title))
                #if os(iOS)
                .navigationBarTitleDisplayMode(.inline)
                #endif
        }
        #if os(macOS)
        .frame(minWidth: 540, minHeight: 620)
        #endif
    }
}

/// App settings: deposits management, subscription, sharing/rating and support,
/// with the app version in the footer. Pushed from the gear button on the home
/// screen, so it relies on the surrounding navigation stack.
struct SettingsView: View {
    @Environment(AppEnvironment.self) private var env
    @Environment(\.requestReview) private var requestReview
    @Environment(\.openURL) private var openURL

    @State private var showSubscription = false
    @State private var legalDocument: LegalDocument?

    /// Which legal document sheet is presented from the legal section.
    private enum LegalDocument: String, Identifiable {
        case termsOfUse, privacyPolicy
        var id: String { rawValue }

        var title: LocalizedStringKey {
            switch self {
            case .termsOfUse: "action_terms_of_use"
            case .privacyPolicy: "action_privacy_policy"
            }
        }

        var url: URL {
            switch self {
            case .termsOfUse: LegalLinks.termsOfUse
            case .privacyPolicy: LegalLinks.privacyPolicy
            }
        }
    }

    /// App Store listing, used by the share and "rate the app" actions.
    private let appStoreURL = URL(string: "https://apps.apple.com/app/id6782816260")!
    private let supportEmail = URL(string: "mailto:mesterra.co@gmail.com")!

    var body: some View {
        Form {
            // Deposits moved to the futures tab's navbar — they are the
            // calculators' input, not an app setting.
            Section {
                Button {
                    env.analytics.log(.paywallShown, [.source: AnalyticsSource.settings.rawValue])
                    showSubscription = true
                } label: {
                    HStack {
                        Label {
                            Text(String(localized: "section_subscription"))
                                .foregroundStyle(Color.primary)
                        } icon: {
                            Image(systemName: "crown.fill")
                                .foregroundStyle(Color.accentColor)
                        }
                        Spacer()
                        Text(env.subscriptions.isSubscribed ? L("pro_subscription_title_short") : L("no_subscribtion_title"))
                            .foregroundStyle(.primary)
                            .bold()
                        Image(systemName: "chevron.right")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(.secondary)
                    }
                    .foregroundStyle(Color.primary)
                }
            }
            .sheet(isPresented: $showSubscription) {
                SubscriptionView()
            }

            #if DEBUG
            // Debug builds only: test the paid features on a device without buying.
            Section {
                Toggle(isOn: Binding(
                    get: { env.subscriptions.debugUnlocked },
                    set: { env.subscriptions.debugUnlocked = $0 }
                )) {
                    Label {
                        Text(verbatim: "Все платные функции (отладка)")
                    } icon: {
                        Image(systemName: "hammer.fill").foregroundStyle(Color.proGold)
                    }
                }
                .accessibilityIdentifier("settings.debugPro")
            } footer: {
                Text(verbatim: "Есть только в Debug-сборке. В TestFlight и App Store этого переключателя нет.")
            }
            #endif

            Section {
                ShareLink(item: appStoreURL) {
                    Label {
                        Text(String(localized: "action_share_app"))
                            .foregroundStyle(Color.primary)
                    } icon: {
                        Image(systemName: "square.and.arrow.up.fill")
                            .foregroundStyle(Color.accentColor)
                    }
                }
                .simultaneousGesture(TapGesture().onEnded {
                    env.analytics.log(.appShared)
                })
                Button {
                    env.analytics.log(.appRated)
                    requestReview()
                } label: {
                    Label {
                        Text(String(localized: "action_rate_app"))
                            .foregroundStyle(Color.primary)
                    } icon: {
                        Image(systemName: "star.fill")
                            .foregroundStyle(Color.accentColor)
                    }
                }
                Button {
                    env.analytics.log(.supportContacted)
                    openURL(supportEmail)
                } label: {
                    Label {
                        Text(String(localized: "action_contact_support"))
                            .foregroundStyle(Color.primary)
                    } icon: {
                        Image(systemName: "envelope.fill")
                            .foregroundStyle(Color.accentColor)
                    }
                }
            }

            Section {
                Button {
                    legalDocument = .termsOfUse
                } label: {
                    Label {
                        Text(String(localized: "action_terms_of_use"))
                            .foregroundStyle(Color.primary)
                    } icon: {
                        Image(systemName: "doc.text.fill")
                            .foregroundStyle(Color.accentColor)
                    }
                }
                Button {
                    legalDocument = .privacyPolicy
                } label: {
                    Label {
                        Text(String(localized: "action_privacy_policy"))
                            .foregroundStyle(Color.primary)
                    } icon: {
                        Image(systemName: "hand.raised.fill")
                            .foregroundStyle(Color.accentColor)
                    }
                }
            } footer: {
                Text("\(String(localized: "field_version")) \(appVersion)")
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.top, 8)
            }
        }
        .navigationTitle(Text("settings_title"))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .sheet(item: $legalDocument) { document in
            LegalDocumentView(title: document.title, url: document.url)
        }
        .trackScreen(.settings)
    }

    private var appVersion: String {
        Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0"
    }
}

/// Subscription management via the native StoreKit subscription screen.
struct SubscriptionView: View {
    @Environment(AppEnvironment.self) private var env
    /// The single Premium subscription product.
    private static let premiumProductID = "com.mesterra.tradersuite.pro"

    var body: some View {
        // BALANCED by design: StoreKit appends its own plan picker + subscribe
        // + restore/policy chrome below, so the marketing content must leave
        // it room on small screens. Rich enough to sell (icon chips + a
        // one-line pitch per benefit), tight enough to fit (~350pt): no
        // section headers, descriptions capped at one line.
        SubscriptionStoreView(productIDs: [Self.premiumProductID]) {
            VStack(spacing: 18) {
                VStack(spacing: 8) {
                    Image(systemName: "crown.fill")
                        .font(.system(size: 38))
                        .foregroundStyle(.yellow)
                        .shadow(color: .yellow.opacity(0.4), radius: 12)
                    Text("pro_subscription_title")
                        .font(.title.weight(.bold))
                    Text("premium_description")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                }

                // One benefit per row; the tinted chip carries the grouping.
                VStack(alignment: .leading, spacing: 16) {
                    // Trade analytics went free 2026-12-20; planning took its row.
                    PaywallFeatureRow(
                        icon: "list.bullet.clipboard",
                        tint: .purple,
                        title: "pro_feature_planning_title",
                        description: "pro_feature_planning_desc"
                    )
                    PaywallFeatureRow(
                        icon: "banknote",
                        tint: .green,
                        title: "pro_feature_deposits_title",
                        description: "pro_feature_deposits_desc"
                    )
                    PaywallFeatureRow(
                        icon: "briefcase.fill",
                        tint: .teal,
                        title: "pro_feature_portfolios_title",
                        description: "pro_feature_portfolios_desc"
                    )
                    PaywallFeatureRow(
                        icon: "square.stack.3d.up.fill",
                        tint: .indigo,
                        title: "pro_feature_strategies_title",
                        description: "pro_feature_strategies_desc"
                    )
                    PaywallFeatureRow(
                        icon: "rectangle.3.group.fill",
                        tint: .orange,
                        title: "pro_feature_option_strategies_title",
                        description: "pro_feature_option_strategies_desc"
                    )
                }
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .fill(.quaternary.opacity(0.5))
                )
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 8)
            .environment(\.locale, Locale(identifier: Bundle.main.preferredLocalizations.first ?? "en"))
        }
        .storeButton(.visible, for: .restorePurchases, .policies)
        // View-based destinations (not `url:`) so the documents render in-app
        // without browser chrome exposing the URL.
        .subscriptionStorePolicyDestination(for: .termsOfService) {
            LegalDocumentView(title: "action_terms_of_use", url: LegalLinks.termsOfUse)
        }
        .subscriptionStorePolicyDestination(for: .privacyPolicy) {
            LegalDocumentView(title: "action_privacy_policy", url: LegalLinks.privacyPolicy)
        }
        // StoreKit's own UI chrome (Subscribe / Restore / price / legal text)
        // localizes off the bundle's resolved language. Pin the environment locale
        // to the app's preferred localization so it matches the rest of the UI
        // instead of falling back to English.
        .environment(\.locale, Locale(identifier: Bundle.main.preferredLocalizations.first ?? "en"))
        .trackScreen(.paywall)
        .onInAppPurchaseCompletion { _, result in
            // Fires only on a real completed purchase from this paywall (not on
            // restore or launch-time entitlement refresh), so it's a clean signal.
            if case .success(let purchase) = result, case .success = purchase {
                env.analytics.log(.subscriptionActivated)
            }
        }
    }
}

/// One row in the paywall benefit list: a tinted icon chip, a self-contained
/// title and a ONE-LINE pitch. Kept tight — the whole paywall shares the
/// screen with StoreKit's purchase chrome.
private struct PaywallFeatureRow: View {
    let icon: String
    let tint: Color
    let title: LocalizedStringKey
    let description: LocalizedStringKey

    var body: some View {
        HStack(alignment: .top, spacing: 13) {
            Image(systemName: icon)
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(tint)
                .frame(width: 38, height: 38)
                .background(tint.opacity(0.15), in: RoundedRectangle(cornerRadius: 11, style: .continuous))

            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.body.weight(.semibold))
                    .lineLimit(2)
                    .minimumScaleFactor(0.85)
                Text(description)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                    .minimumScaleFactor(0.85)
            }
            Spacer(minLength: 0)
        }
    }
}
