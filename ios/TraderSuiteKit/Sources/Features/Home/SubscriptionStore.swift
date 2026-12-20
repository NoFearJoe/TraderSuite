import Foundation
import Observation
import StoreKit

/// Tracks the user's real subscription entitlement via StoreKit 2. Reads the
/// current entitlements on start and listens to `Transaction.updates` so the
/// status reflects purchases, renewals, expirations and revocations live.
@MainActor
@Observable
public final class SubscriptionStore {
    /// The Premium auto-renewable subscription product.
    public static let premiumProductID = "com.mesterra.tradersuite.pro"

    /// Whether the user currently has an active Premium entitlement.
    public private(set) var isSubscribed = false

    #if DEBUG
    /// DEBUG BUILDS ONLY (compiled out of Release, so never in TestFlight or the App Store): unlocks
    /// every paid feature on a developer's device, toggled in Settings. Persisted across launches.
    public static let debugUnlockKey = "debug.proUnlocked"
    public var debugUnlocked = UserDefaults.standard.bool(forKey: SubscriptionStore.debugUnlockKey) {
        didSet {
            UserDefaults.standard.set(debugUnlocked, forKey: Self.debugUnlockKey)
            Task { await refresh() }
        }
    }
    #endif

    @ObservationIgnored private nonisolated(unsafe) var updatesTask: Task<Void, Never>?

    public init() {}

    /// Refresh from current entitlements and start listening for changes (idempotent).
    public func start() async {
        // Screenshot capture forces PRO on so the paywall and free-tier caps stay
        // out of the App Store shots. Never reached in a normal launch.
        if UITestMode.proUnlocked { isSubscribed = true; return }
        await refresh()
        guard updatesTask == nil else { return }
        updatesTask = Task { [weak self] in
            for await _ in Transaction.updates {
                await self?.refresh()
            }
        }
    }

    /// Recompute `isSubscribed` from the current StoreKit entitlements.
    public func refresh() async {
        var active = false
        for await result in Transaction.currentEntitlements {
            guard case .verified(let transaction) = result else { continue }
            if transaction.productID == Self.premiumProductID, transaction.revocationDate == nil {
                active = true
            }
        }
        #if DEBUG
        if debugUnlocked { active = true }
        #endif
        isSubscribed = active
    }

    deinit { updatesTask?.cancel() }
}
