import ExpoModulesCore
import Foundation
import UIKit
import UserNotifications

final class T3ApplePushTokenBox: @unchecked Sendable {
  private let lock = NSLock()
  private var tokenHex: String?

  func get() -> String? {
    lock.lock()
    defer { lock.unlock() }
    return tokenHex
  }

  func set(_ value: String?) {
    lock.lock()
    tokenHex = value
    lock.unlock()
  }
}

enum T3ApplePushShared {
  private static let tokenBox = T3ApplePushTokenBox()

  static var lastDeviceTokenHex: String? {
    get { tokenBox.get() }
    set { tokenBox.set(newValue) }
  }

  /// Reads the embedded provisioning profile's `aps-environment` entitlement so JS never guesses
  /// sandbox vs production when a Release build is signed with a Development profile.
  static func embeddedApsEnvironment() -> String? {
    guard
      let profileUrl = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
      let data = try? Data(contentsOf: profileUrl),
      let ascii = String(data: data, encoding: .isoLatin1)
    else {
      return nil
    }
    let pattern = #"<key>aps-environment</key>\s*<string>(development|production)</string>"#
    guard
      let regex = try? NSRegularExpression(pattern: pattern),
      let match = regex.firstMatch(in: ascii, range: NSRange(ascii.startIndex..., in: ascii)),
      let valueRange = Range(match.range(at: 1), in: ascii)
    else {
      return nil
    }
    let raw = String(ascii[valueRange])
    return raw == "development" ? "sandbox" : "production"
  }

  static func clearDeliveredThreadNotifications(
    environmentId: String,
    threadId: String,
    collapseId: String?,
    badge: Int?,
    completion: @escaping (Int) -> Void
  ) {
    let center = UNUserNotificationCenter.current()
    let expectedThreadIdentifier = "\(environmentId)/\(threadId)"
    center.getDeliveredNotifications { delivered in
      var matchingIdentifiers: [String] = []
      for item in delivered {
        let request = item.request
        let content = request.content
        let userInfo = content.userInfo
        let body = userInfo["body"] as? [AnyHashable: Any]

        let matchesThreadIdentifier = content.threadIdentifier == expectedThreadIdentifier
        let bodyEnvId = (body?["environmentId"] as? String) ?? (userInfo["environmentId"] as? String)
        let bodyThreadId = (body?["threadId"] as? String) ?? (userInfo["threadId"] as? String)
        let matchesBodyThread = bodyEnvId == environmentId && bodyThreadId == threadId
        let bodyCollapseId = (body?["collapseId"] as? String) ?? (userInfo["collapseId"] as? String)
        let matchesCollapseId =
          collapseId != nil && (request.identifier == collapseId || bodyCollapseId == collapseId)

        if matchesThreadIdentifier || matchesBodyThread || matchesCollapseId {
          matchingIdentifiers.append(request.identifier)
        }
      }
      if !matchingIdentifiers.isEmpty {
        center.removeDeliveredNotifications(withIdentifiers: matchingIdentifiers)
      }
      if let badge {
        syncBadgeCount(badge) {
          completion(matchingIdentifiers.count)
        }
      } else {
        completion(matchingIdentifiers.count)
      }
    }
  }

  static func syncBadgeCount(_ count: Int, completion: @escaping () -> Void) {
    let clamped = max(0, count)
    if #available(iOS 16.0, *) {
      UNUserNotificationCenter.current().setBadgeCount(clamped) { _ in
        completion()
      }
    } else {
      DispatchQueue.main.async {
        UIApplication.shared.applicationIconBadgeNumber = clamped
        completion()
      }
    }
  }
}

public final class T3ApplePushSubscriber: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
  ) {
    let hex = deviceToken.map { String(format: "%02x", $0) }.joined()
    if !hex.isEmpty {
      T3ApplePushShared.lastDeviceTokenHex = hex
    }
  }

  public func application(
    _ application: UIApplication,
    didReceiveRemoteNotification userInfo: [AnyHashable: Any],
    fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void
  ) {
    let body = userInfo["body"] as? [AnyHashable: Any]
    let action = (userInfo["t3Action"] as? String) ?? (body?["kind"] as? String)
    guard action == "clear_thread_notifications" else {
      completionHandler(.noData)
      return
    }

    let environmentId =
      (userInfo["environmentId"] as? String) ?? (body?["environmentId"] as? String) ?? ""
    let threadId = (userInfo["threadId"] as? String) ?? (body?["threadId"] as? String) ?? ""
    let collapseId = (userInfo["collapseId"] as? String) ?? (body?["collapseId"] as? String)
    let aps = userInfo["aps"] as? [AnyHashable: Any]
    let badge = aps?["badge"] as? Int

    if environmentId.isEmpty || threadId.isEmpty {
      if let badge {
        T3ApplePushShared.syncBadgeCount(badge) {
          completionHandler(.newData)
        }
      } else {
        completionHandler(.noData)
      }
      return
    }

    T3ApplePushShared.clearDeliveredThreadNotifications(
      environmentId: environmentId,
      threadId: threadId,
      collapseId: collapseId,
      badge: badge
    ) { _ in
      completionHandler(.newData)
    }
  }
}

public final class T3ApplePushModule: Module {
  public func definition() -> ModuleDefinition {
    Name("T3ApplePush")

    Function("getApsEnvironment") { () -> String? in
      T3ApplePushShared.embeddedApsEnvironment()
    }

    Function("getCachedDeviceToken") { () -> String? in
      T3ApplePushShared.lastDeviceTokenHex
    }

    AsyncFunction("clearThreadNotifications") {
      (environmentId: String, threadId: String, collapseId: String?, promise: Promise) in
      T3ApplePushShared.clearDeliveredThreadNotifications(
        environmentId: environmentId,
        threadId: threadId,
        collapseId: collapseId,
        badge: nil
      ) { removedCount in
        promise.resolve(removedCount)
      }
    }

    AsyncFunction("syncBadgeCount") { (count: Int, promise: Promise) in
      T3ApplePushShared.syncBadgeCount(count) {
        promise.resolve(nil)
      }
    }
  }
}
