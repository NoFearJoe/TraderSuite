import SwiftUI

/// First-launch tutorial. A short paged flow: a one-screen intro (what the
/// app is), one page per asset class — Futures, Bonds, Options — each listing
/// that class's functions, a subscription promo screen (non-subscribers only),
/// and a closing question — "which instrument do you trade most?" — whose
/// answer picks the tab the app lands on after the tutorial. Presented over
/// `RootView` once (gated by a persisted flag) and dismissed via `onFinish`.
///
/// Native paged swiping via `TabView`'s page style on iOS; macOS — where that style
/// is unavailable — falls back to button-driven paging with a fade.
public struct OnboardingView: View {
    @Environment(AppEnvironment.self) private var env

    /// Called when the user finishes or skips the tutorial. The caller persists
    /// the "seen" flag and dismisses.
    private let onFinish: () -> Void

    @State private var page = 0
    @State private var showPaywall = false
    /// The closing question's answer; applied to the router on finish.
    @State private var preferredTab: AppTab?

    public init(onFinish: @escaping () -> Void) {
        self.onFinish = onFinish
    }

    /// One page per asset class, each listing that class's functions. The promo
    /// screen is appended after them. Icons/tints mirror the app's tabs.
    private static let pages: [OnboardingPage] = [
        OnboardingPage(
            icon: "chart.line.uptrend.xyaxis",
            tint: .blue,
            title: "onboarding_futures_title",
            subtitle: "onboarding_futures_subtitle",
            features: [
                OnboardingFeature(icon: "function",
                                  title: "onboarding_futures_calc_title",
                                  description: "onboarding_futures_calc_desc"),
                OnboardingFeature(icon: "arrow.triangle.merge",
                                  title: "onboarding_futures_avg_title",
                                  description: "onboarding_futures_avg_desc"),
                OnboardingFeature(icon: "list.bullet.clipboard",
                                  title: "onboarding_futures_journal_title",
                                  description: "onboarding_futures_journal_desc"),
            ]
        ),
        OnboardingPage(
            icon: "banknote",
            tint: .green,
            title: "onboarding_bonds_title",
            subtitle: "onboarding_bonds_subtitle",
            features: [
                OnboardingFeature(icon: "chart.pie",
                                  title: "onboarding_bonds_portfolio_title",
                                  description: "onboarding_bonds_portfolio_desc"),
                OnboardingFeature(icon: "percent",
                                  title: "onboarding_bonds_yield_title",
                                  description: "onboarding_bonds_yield_desc"),
                OnboardingFeature(icon: "calendar",
                                  title: "onboarding_bonds_calendar_title",
                                  description: "onboarding_bonds_calendar_desc"),
            ]
        ),
        OnboardingPage(
            icon: "chart.dots.scatter",
            tint: .orange,
            title: "onboarding_options_title",
            subtitle: "onboarding_options_subtitle",
            features: [
                OnboardingFeature(icon: "tablecells",
                                  title: "onboarding_options_board_title",
                                  description: "onboarding_options_board_desc"),
                OnboardingFeature(icon: "function",
                                  title: "onboarding_options_model_title",
                                  description: "onboarding_options_model_desc"),
                OnboardingFeature(icon: "square.stack.3d.up",
                                  title: "onboarding_options_strategy_title",
                                  description: "onboarding_options_strategy_desc"),
            ]
        ),
    ]

    /// The asset-class choices on the closing question page, in tab order.
    private static let instrumentChoices: [AppTab] = [.futures, .bonds, .options]

    /// Page order: intro (0) → asset pages → promo (non-subscribers only) →
    /// the instrument question (always last). Indices are derived, not
    /// stored, so a purchase mid-flow (promo disappears) keeps them valid.
    private static let introIndex = 0
    private static func assetPageIndex(_ page: Int) -> Int? {
        let index = page - 1
        return pages.indices.contains(index) ? index : nil
    }
    /// The promo screen is only part of the flow for non-subscribers — there's
    /// nothing to sell to someone who already has the subscription.
    private var showsPromo: Bool { !env.subscriptions.isSubscribed }
    private var promoIndex: Int { 1 + Self.pages.count }
    private var questionIndex: Int { promoIndex + (showsPromo ? 1 : 0) }
    private var totalPages: Int { questionIndex + 1 }
    private var isPromo: Bool { showsPromo && page == promoIndex }
    private var isQuestion: Bool { page == questionIndex }
    private var isLastPage: Bool { page == totalPages - 1 }

    public var body: some View {
        VStack(spacing: 0) {
            topBar
            content
            footer
        }
        .sheet(isPresented: $showPaywall) { SubscriptionView() }
        // A successful purchase in the paywall: dismiss the paywall and move on
        // to the closing question (the promo page itself is gone now, so the
        // question took its index). Guarding on `showPaywall` keeps a background
        // entitlement change (e.g. a restore on another device) from yanking
        // the user around mid-tutorial.
        .onChange(of: env.subscriptions.isSubscribed) { _, subscribed in
            guard subscribed, showPaywall else { return }
            showPaywall = false
            page = questionIndex
        }
        .trackScreen(.onboarding)
    }

    // MARK: - Sections

    /// "Пропустить" jumps to the closing question (the landing-tab choice
    /// is the one thing worth keeping), so the last page has no skip —
    /// the row keeps its height so the pages don't shift.
    private var topBar: some View {
        HStack {
            Spacer()
            if !isLastPage {
                Button(action: skipToQuestion) {
                    Text("onboarding_skip")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                .accessibilityIdentifier("onboarding.skip")
            }
        }
        .frame(height: 28)
        .padding(.horizontal, 20)
        .padding(.top, 12)
    }

    @ViewBuilder
    private var content: some View {
        #if os(iOS)
        // Native paged swiping. We keep our own dots in the footer, so the built-in
        // page indicator is hidden. `page` is shared with the footer button.
        TabView(selection: $page) {
            IntroPage().tag(Self.introIndex)
            ForEach(0..<Self.pages.count, id: \.self) { index in
                OnboardingPageView(page: Self.pages[index]).tag(index + 1)
            }
            if showsPromo {
                PromoPage(onContinueFree: continueFree).tag(promoIndex)
            }
            InstrumentQuestionPage(
                choices: Self.instrumentChoices,
                selection: $preferredTab
            )
            .tag(questionIndex)
        }
        .tabViewStyle(.page(indexDisplayMode: .never))
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        #else
        Group {
            if page == Self.introIndex {
                IntroPage()
            } else if isPromo {
                PromoPage(onContinueFree: continueFree)
            } else if isQuestion {
                InstrumentQuestionPage(
                    choices: Self.instrumentChoices,
                    selection: $preferredTab
                )
            } else if let index = Self.assetPageIndex(page) {
                OnboardingPageView(page: Self.pages[index])
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .transition(.opacity)
        .id(page) // re-trigger the fade on every page change
        #endif
    }

    private var footer: some View {
        VStack(spacing: 18) {
            PageDots(count: totalPages, current: page)

            Button(action: advance) {
                Text(primaryButtonTitle)
                    .font(.headline)
                    .frame(maxWidth: .infinity)
                    .frame(height: 50)
            }
            .buttonStyle(.borderedProminent)
            .buttonBorderShape(.roundedRectangle(radius: 14))
            .disabled(isQuestion && preferredTab == nil)
            .accessibilityIdentifier("onboarding.primary")
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 24)
        .padding(.top, 8)
    }

    // MARK: - Actions

    /// Promo screen → open the paywall; the closing question → apply the
    /// chosen tab and finish; otherwise advance to the next page.
    private var primaryButtonTitle: LocalizedStringKey {
        if isPromo { return "onboarding_promo_subscribe" }
        return isLastPage ? "onboarding_start" : "onboarding_next"
    }

    private func skipToQuestion() {
        withAnimation(.snappy) { page = questionIndex }
    }

    /// The promo's way forward without buying: on to the closing question.
    private func continueFree() {
        withAnimation(.snappy) { page = questionIndex }
    }

    private func advance() {
        if isPromo {
            showPaywall = true
        } else if isLastPage {
            // The answer picks the landing tab (persisted by the router, so
            // it also survives relaunches until the user switches).
            if let preferredTab {
                env.router.selectedTab = preferredTab
            }
            onFinish()
        } else {
            withAnimation(.snappy) { page += 1 }
        }
    }
}

// MARK: - Info page

/// One onboarding page for an asset class: a tinted icon, a title, a one-line
/// value subtitle, and a list of that class's functions.
struct OnboardingPage {
    let icon: String
    let tint: Color
    let title: LocalizedStringKey
    let subtitle: LocalizedStringKey
    let features: [OnboardingFeature]
}

/// One function listed on an asset-class page.
struct OnboardingFeature {
    let icon: String
    let title: LocalizedStringKey
    let description: LocalizedStringKey
}

private struct OnboardingPageView: View {
    let page: OnboardingPage

    var body: some View {
        // Scrolls only if the content is taller than the page (small devices /
        // large text); otherwise it sits static and top-weighted.
        ScrollView {
            VStack(spacing: 24) {
                Image(systemName: page.icon)
                    .font(.system(size: 44, weight: .semibold))
                    .foregroundStyle(page.tint)
                    .frame(width: 96, height: 96)
                    .background(page.tint.opacity(0.15), in: RoundedRectangle(cornerRadius: 24, style: .continuous))

                VStack(spacing: 8) {
                    Text(page.title)
                        .font(.title.weight(.bold))
                        .multilineTextAlignment(.center)
                    Text(page.subtitle)
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }

                VStack(spacing: 16) {
                    ForEach(page.features.indices, id: \.self) { index in
                        OnboardingFeatureRow(feature: page.features[index], tint: page.tint)
                    }
                }
                .padding(.top, 4)
            }
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 28)
            .padding(.vertical, 16)
        }
        .scrollBounceBehavior(.basedOnSize)
    }
}

// MARK: - Intro page

/// The opening screen: the app icon, what the app is in one line, and one
/// sentence of promise. The asset-class pages that follow do the detailing.
private struct IntroPage: View {
    var body: some View {
        ScrollView {
            VStack(spacing: 24) {
                // A downscaled copy of the app icon lives in the app's asset
                // catalog (`onboarding.appicon`) — the AppIcon set itself
                // isn't loadable by name on every platform.
                Image("onboarding.appicon", bundle: .main)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 120, height: 120)
                    .clipShape(RoundedRectangle(cornerRadius: 27, style: .continuous))
                    .shadow(color: .black.opacity(0.12), radius: 10, y: 4)
                    .accessibilityHidden(true)

                Text("onboarding_intro_title")
                    .font(.title.weight(.bold))
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)

                Text("onboarding_intro_body")
                    .font(.body)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 28)
            .padding(.vertical, 16)
        }
        .scrollBounceBehavior(.basedOnSize)
    }
}

// MARK: - Instrument question page

/// The closing question: which asset class the user trades most. One
/// selectable row per class (icon/tint mirror the tabs); the answer becomes
/// the tab the app opens on. The footer's primary button stays disabled
/// until a row is picked and there is no Skip here — an answer is required.
private struct InstrumentQuestionPage: View {
    let choices: [AppTab]
    @Binding var selection: AppTab?

    var body: some View {
        ScrollView {
            VStack(spacing: 24) {
                Text("onboarding_instrument_question")
                    .font(.title.weight(.bold))
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)

                VStack(spacing: 12) {
                    ForEach(choices, id: \.self) { tab in
                        InstrumentChoiceRow(tab: tab, isSelected: selection == tab) {
                            withAnimation(.snappy) { selection = tab }
                        }
                    }
                }
                .padding(.top, 4)
            }
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 28)
            .padding(.vertical, 16)
        }
        .scrollBounceBehavior(.basedOnSize)
    }
}

/// One answer on the question page: tinted icon chip + the tab's name, with a
/// checkmark and a tinted border while selected.
private struct InstrumentChoiceRow: View {
    let tab: AppTab
    let isSelected: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 14) {
                Image(systemName: tab.systemImage)
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(tint)
                    .frame(width: 40, height: 40)
                    .background(tint.opacity(0.15), in: RoundedRectangle(cornerRadius: 11, style: .continuous))

                Text(title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.primary)
                Spacer(minLength: 0)
                Image(systemName: isSelected ? "checkmark.circle.fill" : "circle")
                    .font(.system(size: 20))
                    .foregroundStyle(isSelected ? Color.accentColor : Color.secondary.opacity(0.4))
            }
            .padding(12)
            .background(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .fill(Color.secondary.opacity(0.08))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(isSelected ? Color.accentColor : .clear, lineWidth: 2)
            )
            .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier("onboarding.instrument.\(tab.rawValue)")
    }

    private var title: LocalizedStringKey {
        switch tab {
        case .futures:  return "tab_futures"
        case .bonds:    return "tab_bonds"
        case .options:  return "tab_options"
        case .settings: return "settings_title"
        }
    }

    /// Same tints as the asset pages above.
    private var tint: Color {
        switch tab {
        case .futures:  return .blue
        case .bonds:    return .green
        case .options:  return .orange
        case .settings: return .gray
        }
    }
}

// MARK: - Promo page

/// The subscription promo. Opens with the "experienced trader?" hook, then
/// the one-line pitch. The actual purchase happens in the native
/// `SubscriptionView` paywall, opened from the footer's primary button; the
/// "continue for free" link sits HERE, inside the page — the shared footer
/// must keep the same height on every page, or the paged TabView re-lays
/// out mid-swipe and jerks.
///
/// Same ScrollView frame as the other pages (top-weighted, bounce only when
/// taller than the page) so the swipe doesn't change containers.
private struct PromoPage: View {
    let onContinueFree: () -> Void

    var body: some View {
        ScrollView {
            VStack(spacing: 24) {
                Image(systemName: "crown.fill")
                    .font(.system(size: 44, weight: .semibold))
                    .foregroundStyle(.yellow)
                    .frame(width: 96, height: 96)
                    .background(Color.yellow.opacity(0.15), in: RoundedRectangle(cornerRadius: 24, style: .continuous))

                VStack(spacing: 8) {
                    Text("onboarding_promo_question")
                        .font(.title.weight(.bold))
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                    Text("onboarding_promo_subtitle")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }

                Button(action: onContinueFree) {
                    Text("onboarding_promo_continue")
                        .font(.subheadline.weight(.semibold))
                }
                .buttonStyle(.plain)
                .foregroundStyle(Color.accentColor)
                .padding(.top, 4)
                .accessibilityIdentifier("onboarding.continueFree")
            }
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 28)
            .padding(.vertical, 16)
        }
        .scrollBounceBehavior(.basedOnSize)
    }
}

/// One function row on an asset-class page: a tinted icon chip, a title and a
/// short one-line description.
private struct OnboardingFeatureRow: View {
    let feature: OnboardingFeature
    let tint: Color

    var body: some View {
        HStack(spacing: 14) {
            Image(systemName: feature.icon)
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(tint)
                .frame(width: 40, height: 40)
                .background(tint.opacity(0.15), in: RoundedRectangle(cornerRadius: 11, style: .continuous))

            VStack(alignment: .leading, spacing: 2) {
                Text(feature.title)
                    .font(.subheadline.weight(.semibold))
                Text(feature.description)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
    }
}

// MARK: - Page indicator

/// Row of dots marking the current page. The active dot is the accent colour.
private struct PageDots: View {
    let count: Int
    let current: Int

    var body: some View {
        HStack(spacing: 8) {
            ForEach(0..<count, id: \.self) { index in
                Circle()
                    .fill(index == current ? Color.accentColor : Color.secondary.opacity(0.3))
                    .frame(width: 8, height: 8)
            }
        }
        .animation(.snappy, value: current)
    }
}

#Preview {
    OnboardingView(onFinish: {})
        .environment(AppEnvironment.inMemory())
}
