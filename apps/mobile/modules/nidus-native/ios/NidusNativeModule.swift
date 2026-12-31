import ExpoModulesCore
import Foundation
import os
import Security
import StoreKit
import UIKit

struct NativeError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

@MainActor
private final class StoreKitState {
    var updateTask: Task<Void, Never>?
    var pendingTransactions: [String: StoreKit.Transaction] = [:]

    func store(_ tx: StoreKit.Transaction) -> String {
        let id = String(tx.id)
        pendingTransactions[id] = tx
        return id
    }

    func finish(_ id: String) async {
        if let tx = pendingTransactions.removeValue(forKey: id) {
            await tx.finish()
        }
    }

    /// The window scene the user is looking at. StoreKit sheets attach to it.
    func activeScene() -> UIWindowScene? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        return scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
    }

    func manageSubscriptions() async throws {
        guard let scene = activeScene() else {
            throw NativeError(message: "Could not open Apple subscription settings.")
        }
        try await AppStore.showManageSubscriptions(in: scene)
    }

    /// React Native is a UIKit app, so the payment sheet needs a scene (`purchase(confirmIn:)`).
    func purchase(_ product: Product, accountToken: UUID) async throws -> Product.PurchaseResult {
        guard let scene = activeScene() else {
            throw NativeError(message: "Could not show the App Store payment sheet. Try again.")
        }
        return try await product.purchase(confirmIn: scene, options: [.appAccountToken(accountToken)])
    }

    /// What JavaScript gets for a verified transaction. `environment` is Production, Sandbox or Xcode.
    func row(_ transaction: StoreKit.Transaction, jws: String) -> [String: String] {
        [
            "transactionId": store(transaction),
            "productId": transaction.productID,
            "jws": jws,
            "environment": transaction.environment.rawValue,
        ]
    }
}

/// Watches the window scene's horizontal size class, which decides tabs (compact) or the
/// sidebar layout (regular), like the Swift app's `horizontalSizeClass` switch. The iPhone Duo
/// unfolded is regular at 466 pt wide, so a width rule can't tell.
@MainActor
private final class SizeClassWatcher {
    private var registration: (any UITraitChangeRegistration)?
    private weak var scene: UIWindowScene?

    func watch(_ state: StoreKitState, onChange: @escaping @MainActor (String) -> Void, attempt: Int = 0) {
        guard let scene = state.activeScene() else {
            // The scene may not be connected yet when the module is created.
            if attempt < 50 {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
                    self?.watch(state, onChange: onChange, attempt: attempt + 1)
                }
            }
            return
        }
        if self.scene === scene, registration != nil { return }
        self.scene = scene
        onChange(Self.name(scene.traitCollection.horizontalSizeClass))
        registration = scene.registerForTraitChanges([UITraitHorizontalSizeClass.self]) { (scene: UIWindowScene, _: UITraitCollection) in
            onChange(Self.name(scene.traitCollection.horizontalSizeClass))
        }
    }

    nonisolated static func name(_ sizeClass: UIUserInterfaceSizeClass) -> String {
        switch sizeClass {
        case .regular: "regular"
        case .compact: "compact"
        default: "unknown"
        }
    }
}

// MARK: - Hardware keyboard shortcuts

/// ⌘1–⌘5 for the main sections, ⌘F for Search and ⇧⌘S for Scan, like the Swift app's
/// `KeyboardShortcuts` (iPad with a keyboard). Registered on the window's root view controller;
/// a press goes to JavaScript as `onKeyCommand`.
@MainActor
enum KeyCommands {
    static var handler: ((String) -> Void)?

    static let commands: [(input: String, modifiers: UIKeyModifierFlags, id: String, title: String)] = [
        ("1", .command, "home", "Home"),
        ("2", .command, "assets", "Assets"),
        ("3", .command, "inventory", "Inventory"),
        ("4", .command, "people", "People"),
        ("5", .command, "inbox", "Inbox"),
        ("f", .command, "search", "Search"),
        ("s", [.command, .shift], "scan", "Scan"),
    ]

    static func install() {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        for window in scenes.flatMap(\.windows) {
            guard let root = window.rootViewController else { continue }
            let action = #selector(UIViewController.nidusKeyCommand(_:))
            if root.keyCommands?.contains(where: { $0.action == action }) == true { continue }
            for command in commands {
                let key = UIKeyCommand(title: command.title, action: action, input: command.input, modifierFlags: command.modifiers, propertyList: command.id)
                key.wantsPriorityOverSystemBehavior = true
                root.addKeyCommand(key)
            }
        }
    }
}

extension UIViewController {
    @objc func nidusKeyCommand(_ sender: UIKeyCommand) {
        guard let id = sender.propertyList as? String else { return }
        MainActor.assumeIsolated { KeyCommands.handler?(id) }
    }
}

/// iOS native helpers for Nidus:
/// 1. Migrating the Better Auth session token from the Swift app's Keychain item (`SessionKeychain.swift`).
/// 2. Reading APNs gateway (`aps-environment`) from `embedded.mobileprovision`.
/// 3. StoreKit 2 in-app purchases (`AppStorePurchases.swift`) with `appAccountToken` and `Transaction.updates`.
public final class NidusNativeModule: Module, @unchecked Sendable {
    private static let legacyService = "sh.nidus.app.session"
    private let state = StoreKitState()
    private let sizeClass = OSAllocatedUnfairLock(initialState: "unknown")
    @MainActor private var sceneObserver: (any NSObjectProtocol)?
    @MainActor private lazy var sizeClassWatcher = SizeClassWatcher()

    @MainActor private func startWatchingSizeClass() {
        sizeClassWatcher.watch(state) { [weak self] value in
            guard let self else { return }
            let changed = self.sizeClass.withLock { current -> Bool in
                defer { current = value }
                return current != value
            }
            if changed { self.sendEvent("onSizeClassChange", ["horizontal": value]) }
        }
    }

    public func definition() -> ModuleDefinition {
        Name("NidusNative")
        Events("onTransaction", "onSizeClassChange", "onKeyCommand")

        OnCreate {
            DispatchQueue.main.async {
                self.startWatchingSizeClass()
                KeyCommands.handler = { [weak self] id in self?.sendEvent("onKeyCommand", ["id": id]) }
                KeyCommands.install()
                // The root view controller may not exist yet, and a fold or new window brings a new one.
                if let observer = self.sceneObserver {
                    NotificationCenter.default.removeObserver(observer)
                }
                self.sceneObserver = NotificationCenter.default.addObserver(forName: UIScene.didActivateNotification, object: nil, queue: .main) { _ in
                    MainActor.assumeIsolated { KeyCommands.install() }
                }
            }
        }

        OnDestroy {
            let state = self.state
            DispatchQueue.main.async {
                if let observer = self.sceneObserver {
                    NotificationCenter.default.removeObserver(observer)
                    self.sceneObserver = nil
                }
                KeyCommands.handler = nil
                state.updateTask?.cancel()
                state.updateTask = nil
            }
        }

        // MARK: - Layout

        /// The window's horizontal size class: "regular", "compact", or "unknown" before the scene connects.
        Function("horizontalSizeClass") { () -> String in
            self.sizeClass.withLock { $0 }
        }

        /// Re-reads the size class from the scene now on screen. A fold can move the app to a new
        /// scene, so this also re-attaches the watcher. Called whenever the window size changes.
        AsyncFunction("refreshSizeClass") { () async -> String in
            await MainActor.run {
                self.startWatchingSizeClass()
                guard let scene = self.state.activeScene() else { return self.sizeClass.withLock { $0 } }
                let value = SizeClassWatcher.name(scene.traitCollection.horizontalSizeClass)
                self.sizeClass.withLock { $0 = value }
                return value
            }
        }

        // MARK: - Swift Keychain session migration

        /// Reads the session token saved by the retired SwiftUI app for `backendId` ("production" | "development").
        Function("readLegacySession") { (backendId: String) -> String? in
            let query: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: Self.legacyService,
                kSecAttrAccount as String: backendId,
                kSecUseDataProtectionKeychain as String: true,
                kSecReturnData as String: true,
                kSecMatchLimit as String: kSecMatchLimitOne,
            ]
            var result: CFTypeRef?
            guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
                  let data = result as? Data
            else { return nil }
            return String(data: data, encoding: .utf8)
        }

        /// Deletes the legacy Swift Keychain item after it has been copied into Expo SecureStore.
        Function("clearLegacySession") { (backendId: String) -> Void in
            let query: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: Self.legacyService,
                kSecAttrAccount as String: backendId,
                kSecUseDataProtectionKeychain as String: true,
            ]
            SecItemDelete(query as CFDictionary)
        }

        // MARK: - APNs gateway from provisioning profile (never DEBUG)

        /// Reads `aps-environment` from `embedded.mobileprovision`: "sandbox" or "production".
        Function("apnsEnvironment") { () -> String in
            #if targetEnvironment(simulator)
            return "sandbox"
            #else
            if let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
               let data = try? Data(contentsOf: url),
               let text = String(data: data, encoding: .isoLatin1),
               let start = text.range(of: "<?xml"),
               let end = text.range(of: "</plist>", range: start.upperBound ..< text.endIndex),
               let plist = try? PropertyListSerialization.propertyList(from: Data(text[start.lowerBound ..< end.upperBound].utf8), format: nil) as? [String: Any],
               let entitlements = plist["Entitlements"] as? [String: Any],
               let value = (entitlements["aps-environment"] ?? entitlements["com.apple.developer.aps-environment"]) as? String
            {
                return value == "development" ? "sandbox" : "production"
            }
            return "production"
            #endif
        }

        // MARK: - StoreKit 2

        /// True on the US storefront, where Apple allows an external web payment link (guideline 3.1.1(a)).
        AsyncFunction("allowsWebPaymentLink") { () async -> Bool in
            await Storefront.current?.countryCode == "USA"
        }

        /// Loads StoreKit 2 products matching `ids` in the requested order.
        AsyncFunction("loadProducts") { (ids: [String]) async throws -> [[String: String]] in
            let loaded = try await Product.products(for: ids)
            let sorted = loaded.sorted { (ids.firstIndex(of: $0.id) ?? 0) < (ids.firstIndex(of: $1.id) ?? 0) }
            return sorted.map { product in
                [
                    "id": product.id,
                    "displayName": product.displayName,
                    "displayPrice": product.displayPrice,
                ]
            }
        }

        /// Starts listening to `Transaction.updates` for renewals, Ask to Buy, or cross-device purchases.
        Function("startTransactionListener") { () -> Void in
            let state = self.state
            Task { @MainActor [weak self] in
                guard state.updateTask == nil else { return }
                state.updateTask = Task { @MainActor [weak self] in
                    for await result in StoreKit.Transaction.updates {
                        guard let self else { break }
                        if case let .verified(transaction) = result {
                            self.sendEvent("onTransaction", state.row(transaction, jws: result.jwsRepresentation))
                        }
                    }
                }
            }
        }

        /// Returns any unfinished verified transactions so the app can claim and finish them on launch.
        AsyncFunction("unfinishedTransactions") { () async -> [[String: String]] in
            let state = self.state
            var rows: [[String: String]] = []
            for await result in StoreKit.Transaction.unfinished {
                if case let .verified(transaction) = result {
                    rows.append(await state.row(transaction, jws: result.jwsRepresentation))
                }
            }
            return rows
        }

        /// Purchases a StoreKit 2 subscription with the company's `appAccountToken`.
        AsyncFunction("purchase") { (productId: String, accountToken: String) async throws -> [String: String] in
            guard let uuid = UUID(uuidString: accountToken) else {
                throw NativeError(message: "Invalid company purchase token.")
            }
            let products = try await Product.products(for: [productId])
            guard let product = products.first else {
                throw NativeError(message: "That plan is not available in the App Store right now.")
            }
            let result = try await self.state.purchase(product, accountToken: uuid)
            switch result {
            case let .success(verification):
                guard case let .verified(transaction) = verification else {
                    throw NativeError(message: "The App Store could not verify that purchase. Nothing was changed.")
                }
                var row = await self.state.row(transaction, jws: verification.jwsRepresentation)
                row["status"] = "verified"
                return row
            case .pending:
                return ["status": "pending"]
            case .userCancelled:
                return ["status": "cancelled"]
            @unknown default:
                return ["status": "cancelled"]
            }
        }

        /// Syncs with the App Store and returns every active entitlement's JWS for Convex to claim.
        AsyncFunction("restore") { () async throws -> [[String: String]] in
            try await AppStore.sync()
            let state = self.state
            var rows: [[String: String]] = []
            for await result in StoreKit.Transaction.currentEntitlements {
                if case let .verified(transaction) = result {
                    rows.append(await state.row(transaction, jws: result.jwsRepresentation))
                }
            }
            return rows
        }

        /// Finishes a StoreKit transaction once Convex has processed it.
        AsyncFunction("finishTransaction") { (transactionId: String) async -> Void in
            await self.state.finish(transactionId)
        }

        /// Opens Apple's native Manage Subscriptions sheet.
        AsyncFunction("manageSubscriptions") { () async throws -> Void in
            try await self.state.manageSubscriptions()
        }
    }
}
