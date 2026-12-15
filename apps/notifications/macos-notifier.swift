import AppKit
import Foundation
import UserNotifications

// --- Alert identifier validation and bundle-owned application state ---
private let alertPattern = try! NSRegularExpression(
    pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$"
)

private func validUUID(_ value: String) -> Bool {
    let range = NSRange(value.startIndex..<value.endIndex, in: value)
    return alertPattern.firstMatch(in: value, range: range) != nil
}

/// Owns one short-lived notification send or the click callback for its bundle.
/// macOS remains the authority for notification permission and presentation.
@MainActor
private final class NotifierApp: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    private let center = UNUserNotificationCenter.current()
    private var sendFinished = false
    private var diagnostic: [String: String] = [:]

    func applicationWillFinishLaunching(_ notification: Notification) {
        center.delegate = self
        let action = UNNotificationAction(
            identifier: "AGENZER_OPEN_DETAILS",
            title: "詳細を確認",
            options: [.foreground]
        )
        let category = UNNotificationCategory(
            identifier: "AGENZER_ALERT",
            actions: [action],
            intentIdentifiers: [],
            options: []
        )
        center.setNotificationCategories([category])
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .list])
    }

    // --- Bounded send request lifecycle and OS authorization ---
    func applicationDidFinishLaunching(_ notification: Notification) {
        let arguments = CommandLine.arguments
        guard arguments.count == 5, arguments[1] == "send",
              validUUID(arguments[2]), validUUID(arguments[3]), ["mock", "scopeoracle", "alert", "interruption", "test"].contains(arguments[4]) else {
            // UserNotifications relaunches this short-lived app after an action.
            // Exit after a bounded idle period if the launch had no actionable payload.
            DispatchQueue.main.asyncAfter(deadline: .now() + 30) { NSApp.terminate(nil) }
            return
        }
        let requestID = arguments[3]
        DispatchQueue.main.asyncAfter(deadline: .now() + 11) { [weak self] in
            self?.finishSend(requestID: requestID, status: "UNCONFIRMED", reason: "authorization_or_submission_timeout")
        }
        submit(alertID: arguments[2], requestID: arguments[3], kind: arguments[4])
    }

    private func submit(alertID: String, requestID: String, kind: String) {
        Task { @MainActor in
            var stage = "authorization"
            do {
                diagnostic = bundleDiagnostic()
                recordSettings(await center.notificationSettings(), prefix: "before")
                let granted = try await center.requestAuthorization(options: [.alert])
                diagnostic["request_authorization_granted"] = String(granted)
                let afterAuthorization = await center.notificationSettings()
                recordSettings(afterAuthorization, prefix: "after")
                guard granted else {
                    let reason = afterAuthorization.authorizationStatus == .notDetermined ? "authorization_not_determined" : "authorization_denied"
                    finishSend(requestID: requestID, status: "UNAVAILABLE", reason: reason)
                    return
                }
                let content = UNMutableNotificationContent()
                content.title = kind == "test" ? "AgenZer — Test Notification" : kind == "interruption" ? "AgenZer — Agent Interrupted" : kind == "mock" ? "AgenZer — 模擬予測アラート" : kind == "scopeoracle" ? "AgenZer — 実験的予測警告" : "AgenZer — 予測通知"
                content.body = kind == "test" ? "macOS notification delivery test." : kind == "interruption" ? "ScopeOracleの実験的な予測に基づいて、Codexの実行中のTurnを中断しました。" : kind == "mock" ? "模擬予測が通知条件に一致しました。詳細を確認してください。" : kind == "scopeoracle" ? "実験的な予測が検証閾値に一致しました。詳細を確認してください。" : "予測通知の詳細を確認してください。"
                content.categoryIdentifier = "AGENZER_ALERT"
                // Store only the validated target ID and fixed notification kind; never event text or auth tokens.
                content.userInfo = ["alert_id": alertID, "notification_kind": kind]
                let request = UNNotificationRequest(identifier: requestID, content: content, trigger: nil)
                stage = "submission"
                try await center.add(request)
                recordSettings(await center.notificationSettings(), prefix: "submitted")
                finishSend(requestID: requestID, status: "SUBMITTED", reason: nil)
            } catch {
                let value = error as NSError
                diagnostic["error_domain"] = value.domain
                diagnostic["error_code"] = String(value.code)
                recordSettings(await center.notificationSettings(), prefix: "error")
                finishSend(requestID: requestID, status: "FAILED", reason: "user_notification_\(stage)_\(value.domain)_\(value.code)")
            }
        }
    }

    // --- Identity and authorization diagnostics ---
    private func bundleDiagnostic() -> [String: String] {
        let info = Bundle.main.infoDictionary ?? [:]
        let identifier = Bundle.main.bundleIdentifier ?? ""
        let registered = !identifier.isEmpty && NSWorkspace.shared.urlForApplication(withBundleIdentifier: identifier) != nil
        return [
            "bundle_identifier": identifier,
            "bundle_executable": info["CFBundleExecutable"] as? String ?? "",
            "bundle_path": Bundle.main.bundleURL.path,
            "process_executable": CommandLine.arguments.first ?? "",
            "process_bundle_identifier": Bundle(for: NotifierApp.self).bundleIdentifier ?? "",
            "launch_services_registered": String(registered)
        ]
    }

    private func authorizationLabel(_ status: UNAuthorizationStatus) -> String {
        switch status {
        case .notDetermined: return "not_determined"
        case .denied: return "denied"
        case .authorized: return "authorized"
        case .provisional: return "provisional"
        case .ephemeral: return "ephemeral"
        @unknown default: return "unknown"
        }
    }

    private func settingLabel(_ setting: UNNotificationSetting) -> String {
        switch setting {
        case .notSupported: return "not_supported"
        case .disabled: return "disabled"
        case .enabled: return "enabled"
        @unknown default: return "unknown"
        }
    }

    private func recordSettings(_ settings: UNNotificationSettings, prefix: String) {
        diagnostic["\(prefix)_authorization_status"] = authorizationLabel(settings.authorizationStatus)
        diagnostic["\(prefix)_alert_setting"] = settingLabel(settings.alertSetting)
        diagnostic["\(prefix)_sound_setting"] = settingLabel(settings.soundSetting)
        diagnostic["\(prefix)_badge_setting"] = settingLabel(settings.badgeSetting)
    }

    private func finishSend(requestID: String, status: String, reason: String?) {
        guard !sendFinished else { return }
        sendFinished = true
        writeResult(requestID: requestID, status: status, reason: reason)
        NSApp.terminate(nil)
    }

    // --- Click payload validation and existing CLI deep-link handoff ---
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let shouldOpen = response.actionIdentifier == UNNotificationDefaultActionIdentifier || response.actionIdentifier == "AGENZER_OPEN_DETAILS"
        let alertID = response.notification.request.content.userInfo["alert_id"] as? String
        let kind = response.notification.request.content.userInfo["notification_kind"] as? String
        completionHandler()
        guard shouldOpen, let alertID, validUUID(alertID) else { return }
        Task { @MainActor [weak self] in
            guard let self else { return }
            self.launchCLI(alertID: alertID, openDebuggerRoot: kind == "test")
            NSApp.terminate(nil)
        }
    }

    private func launchCLI(alertID: String, openDebuggerRoot: Bool = false) {
        guard let info = Bundle.main.infoDictionary,
              let configuredStore = info["AgenZerStoreDirectory"] as? String,
              let nodePath = info["AgenZerNodeExecutable"] as? String,
              let cliPath = info["AgenZerCliScript"] as? String else { return }

        let bundleURL = Bundle.main.bundleURL.standardizedFileURL
        let expectedStore = bundleURL.deletingLastPathComponent().deletingLastPathComponent().path
        guard URL(fileURLWithPath: configuredStore).standardizedFileURL.path == expectedStore,
              URL(fileURLWithPath: cliPath).lastPathComponent == "agenzer.js",
              FileManager.default.isExecutableFile(atPath: nodePath),
              FileManager.default.fileExists(atPath: cliPath) else { return }

        let process = Process()
        process.executableURL = URL(fileURLWithPath: nodePath)
        process.arguments = openDebuggerRoot ? [cliPath] : [cliPath, "alert", "open", alertID]
        var environment = ["PATH": "/usr/bin:/bin", "HOME": NSHomeDirectory(), "AGENZER_DATA_DIR": expectedStore]
        if let config = info["AgenZerConfigFile"] as? String, !config.isEmpty {
            environment["AGENZER_CONFIG"] = config
        }
        process.environment = environment
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try? process.run()
    }

    // --- Private result record and standalone app entrypoint ---
    private func writeResult(requestID: String, status: String, reason: String?) {
        guard let info = Bundle.main.infoDictionary,
              let configuredStore = info["AgenZerStoreDirectory"] as? String else { return }
        let resultDirectory = URL(fileURLWithPath: configuredStore)
            .appendingPathComponent("notifications", isDirectory: true)
            .appendingPathComponent("requests", isDirectory: true)
        let resultURL = resultDirectory.appendingPathComponent(requestID + ".json")
        var result: [String: String] = ["status": status]
        if let reason { result["reason"] = reason }
        for (key, value) in diagnostic { result[key] = value }
        guard let data = try? JSONSerialization.data(withJSONObject: result) else { return }
        try? data.write(to: resultURL, options: .atomic)
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: resultURL.path)
    }
}

/// Entry point for the ad-hoc signed, short-lived UserNotifications bundle.
@main
private struct AgenZerNotificationMain {
    @MainActor
    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let delegate = NotifierApp()
        app.delegate = delegate
        app.run()
    }
}
