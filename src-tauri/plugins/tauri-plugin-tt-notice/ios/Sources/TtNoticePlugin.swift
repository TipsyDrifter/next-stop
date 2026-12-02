import Foundation
import SwiftRs
import Tauri
import UIKit
import UserNotifications
import WebKit

#if canImport(WidgetKit)
import WidgetKit
#endif

// MARK: - Shared Storage Keys (aligned with Share Extension & WidgetKit Extension)

private enum NsStoreKeys {
  static let appGroup = "group.app.shitetsu.nextstop"
  static let shareQueue = "ns_share_queue"
  static let externalQueue = "ns_external_queue"
  static let widgetState = "ns_widget_state"
  static let ttState = "ns_tt_state"
  static let ttReminder = "ns_tt_reminder"
  static let ttLaunchAsk = "ns_tt_launch_ask"
  static let remItems = "ns_rem_items"
  static let remFiredMembers = "ns_rem_fired_members"
  static let remFiredInbox = "ns_rem_fired_inbox"
  static let remLaunchTarget = "ns_rem_launch_target"
  static let remPrefix = "ns-rem-"
  static let longRunId = "ns-tt-longrun"
  static let maxExternalQueue = 64
  static let maxScheduledReminders = 60
  static let maxUrlLength = 2048
}

// MARK: - Invoke Argument & Response Models

private struct PostArgs: Decodable {
  let state: String
}

private struct AckArgs: Decodable {
  let ids: [String]
}

private struct ReminderArgs: Decodable {
  let blockId: String
  let fireAt: Int64
  let title: String
  let body: String
}

private struct RemSyncArgs: Decodable {
  let items: String?
}

private struct UrlsArgs: Decodable {
  let urls: [String]
}

private struct SharedItem: Codable {
  let id: String
  let text: String
  let subject: String?
  let at: Int64
}

private struct ExternalItem: Codable {
  let id: String
  let url: String
  let at: Int64
}

private struct StoredReminderItem: Codable {
  let key: String
  let kind: String
  let memberKeys: [String]?
  let fireAt: Int64
  let expireAt: Int64
  let title: String
  let body: String
  let target: String
}

private struct FiredReminderRecord: Codable {
  let key: String
  let kind: String
  let memberKeys: [String]
  let at: Int64
  let title: String
  let body: String
  let target: String
}

private struct LongRunRecord: Codable {
  let blockId: String
  let fireAt: Int64
  let title: String
  let body: String
  var fired: Bool
}

private struct SharedQueueResponse: Encodable {
  let items: [SharedItem]
}

private struct ExternalQueueResponse: Encodable {
  let items: [ExternalItem]
}

private struct RemSyncResponse: Encodable {
  let fired: [FiredReminderRecord]
  let exactAlarm: Bool
}

private struct RemLaunchResponse: Encodable {
  let target: String?
}

private struct TakePendingLaunch: Encodable {
  let ask: String?
  let open: Bool
}

private struct TakePendingResponse: Encodable {
  let actions: [String]
  let launch: TakePendingLaunch?
}

private struct WidgetStatusResponse: Encodable {
  let supported: Bool
  let installed: Int
}

private struct WidgetPinResponse: Encodable {
  let requested: Bool
}

private struct NfcStatusResponse: Encodable {
  let hardware: Bool
  let enabled: Bool
}

private struct StatusResponse: Encodable {
  let exactAlarm: Bool
  let notificationsEnabled: Bool
  let pendingCount: Int
  let reminderFireAt: Int64?
  let lastRender: String
}

private struct CountEvent: Encodable {
  let count: Int
}

private struct TargetEvent: Encodable {
  let target: String
}

// MARK: - Safe UNUserNotificationCenterDelegate Proxy

private final class NsNotificationDelegateProxy: NSObject, UNUserNotificationCenterDelegate {
  weak var plugin: TtNoticePlugin?
  weak var fallback: UNUserNotificationCenterDelegate?

  private var foregroundPresentationOptions: UNNotificationPresentationOptions {
    if #available(iOS 14.0, *) {
      return [.banner, .sound, .list]
    }
    return [.alert, .sound]
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    let id = notification.request.identifier
    if id.hasPrefix(NsStoreKeys.remPrefix) || id == NsStoreKeys.longRunId {
      plugin?.markDelivered(request: notification.request)
      completionHandler(foregroundPresentationOptions)
      return
    }
    if let fb = fallback, fb.responds(to: #selector(UNUserNotificationCenterDelegate.userNotificationCenter(_:willPresent:withCompletionHandler:))) {
      fb.userNotificationCenter?(center, willPresent: notification, withCompletionHandler: completionHandler)
      return
    }
    completionHandler(foregroundPresentationOptions)
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    let req = response.notification.request
    let id = req.identifier
    if id.hasPrefix(NsStoreKeys.remPrefix) {
      plugin?.markDelivered(request: req)
      if let target = req.content.userInfo["target"] as? String, !target.isEmpty {
        plugin?.recordReminderLaunch(target: target)
      }
      completionHandler()
      return
    }
    if id == NsStoreKeys.longRunId {
      if let blockId = req.content.userInfo["blockId"] as? String, !blockId.isEmpty {
        plugin?.recordLongRunLaunch(blockId: blockId)
      }
      completionHandler()
      return
    }
    if let fb = fallback, fb.responds(to: #selector(UNUserNotificationCenterDelegate.userNotificationCenter(_:didReceive:withCompletionHandler:))) {
      fb.userNotificationCenter?(center, didReceive: response, withCompletionHandler: completionHandler)
      return
    }
    completionHandler()
  }
}

// MARK: - TtNoticePlugin (iOS Native Implementation)

@objc public class TtNoticePlugin: Plugin {
  private let lock = NSLock()
  private let delegateProxy = NsNotificationDelegateProxy()
  private var foregroundObserver: NSObjectProtocol?
  private var lastRenderTag = "ios:ready"

  private var defaults: UserDefaults {
    UserDefaults(suiteName: NsStoreKeys.appGroup) ?? UserDefaults.standard
  }

  override public func load(webview: WKWebView) {
    super.load(webview: webview)
    delegateProxy.plugin = self

    DispatchQueue.main.async { [weak self] in
      guard let self = self else { return }
      let center = UNUserNotificationCenter.current()
      if center.delegate !== self.delegateProxy {
        self.delegateProxy.fallback = center.delegate
        center.delegate = self.delegateProxy
      }
    }

    foregroundObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.willEnterForegroundNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      self?.notifyPendingQueuesOnForeground()
    }
  }

  deinit {
    if let obs = foregroundObserver {
      NotificationCenter.default.removeObserver(obs)
    }
  }

  private func nowMs() -> Int64 {
    Int64(Date().timeIntervalSince1970 * 1000.0)
  }

  private func reloadWidgets() {
    #if canImport(WidgetKit)
    if #available(iOS 14.0, *) {
      WidgetCenter.shared.reloadAllTimelines()
    }
    #endif
  }

  private func notifyPendingQueuesOnForeground() {
    let sharedCount = readSharedItems().count
    if sharedCount > 0 {
      try? trigger("shared", data: CountEvent(count: sharedCount))
    }
    let extCount = readExternalItems().count
    if extCount > 0 {
      try? trigger("external-open", data: CountEvent(count: extCount))
    }
  }

  // MARK: - Share Intake Queue (Share Extension -> App Group -> JS)

  private func readSharedItems() -> [SharedItem] {
    lock.lock()
    defer { lock.unlock() }
    guard let raw = defaults.string(forKey: NsStoreKeys.shareQueue),
          let data = raw.data(using: .utf8),
          let items = try? JSONDecoder().decode([SharedItem].self, from: data) else {
      return []
    }
    return items
  }

  private func writeSharedItems(_ items: [SharedItem]) {
    lock.lock()
    defer { lock.unlock() }
    if items.isEmpty {
      defaults.removeObject(forKey: NsStoreKeys.shareQueue)
    } else if let data = try? JSONEncoder().encode(items),
              let raw = String(data: data, encoding: .utf8) {
      defaults.set(raw, forKey: NsStoreKeys.shareQueue)
    }
    defaults.synchronize()
  }

  private func appendShared(text: String, subject: String?) -> Int {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return readSharedItems().count }
    var items = readSharedItems()
    items.append(SharedItem(
      id: UUID().uuidString,
      text: trimmed,
      subject: (subject?.isEmpty == false) ? subject : nil,
      at: nowMs()
    ))
    writeSharedItems(items)
    return items.count
  }

  @objc public func takeShared(_ invoke: Invoke) {
    invoke.resolve(SharedQueueResponse(items: readSharedItems()))
  }

  @objc public func ackShared(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(AckArgs.self)
    if !args.ids.isEmpty {
      let drop = Set(args.ids)
      let remaining = readSharedItems().filter { !drop.contains($0.id) }
      writeSharedItems(remaining)
    }
    invoke.resolve()
  }

  // MARK: - External Deep Link Queue (nextstop://)

  private func isAcceptableUrl(_ url: String) -> Bool {
    guard url.count <= NsStoreKeys.maxUrlLength,
          let sep = url.range(of: "://") else {
      return false
    }
    let scheme = String(url[..<sep.lowerBound]).lowercased()
    return scheme == "nextstop" || scheme.hasPrefix("nextstop-")
  }

  private func readExternalItems() -> [ExternalItem] {
    lock.lock()
    defer { lock.unlock() }
    guard let raw = defaults.string(forKey: NsStoreKeys.externalQueue),
          let data = raw.data(using: .utf8),
          let items = try? JSONDecoder().decode([ExternalItem].self, from: data) else {
      return []
    }
    return items
  }

  private func writeExternalItems(_ items: [ExternalItem]) {
    lock.lock()
    defer { lock.unlock() }
    if items.isEmpty {
      defaults.removeObject(forKey: NsStoreKeys.externalQueue)
    } else if let data = try? JSONEncoder().encode(items),
              let raw = String(data: data, encoding: .utf8) {
      defaults.set(raw, forKey: NsStoreKeys.externalQueue)
    }
    defaults.synchronize()
  }

  @objc public func extEnqueue(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(UrlsArgs.self)
    var extAdded = 0
    var shareAdded = 0
    var extItems = readExternalItems()

    for rawUrl in args.urls {
      guard isAcceptableUrl(rawUrl) else { continue }
      // 支援 nextstop://share?text=...&subject=... 直接收進收件匣
      if let comps = URLComponents(string: rawUrl), comps.host?.lowercased() == "share" {
        let text = comps.queryItems?.first(where: { $0.name == "text" })?.value ?? ""
        let subject = comps.queryItems?.first(where: { $0.name == "subject" })?.value
        if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
          _ = appendShared(text: text, subject: subject)
          shareAdded += 1
          continue
        }
      }
      while extItems.count >= NsStoreKeys.maxExternalQueue {
        extItems.removeFirst()
      }
      extItems.append(ExternalItem(id: UUID().uuidString, url: rawUrl, at: nowMs()))
      extAdded += 1
    }

    if extAdded > 0 {
      writeExternalItems(extItems)
      try? trigger("external-open", data: CountEvent(count: extItems.count))
    }
    if shareAdded > 0 {
      try? trigger("shared", data: CountEvent(count: readSharedItems().count))
    }
    invoke.resolve()
  }

  @objc public func extTake(_ invoke: Invoke) {
    invoke.resolve(ExternalQueueResponse(items: readExternalItems()))
  }

  @objc public func extAck(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(AckArgs.self)
    if !args.ids.isEmpty {
      let drop = Set(args.ids)
      let remaining = readExternalItems().filter { !drop.contains($0.id) }
      writeExternalItems(remaining)
    }
    invoke.resolve()
  }

  // MARK: - Local Scheduled Reminders (UNUserNotificationCenter)

  private func membersOf(_ item: StoredReminderItem) -> [String] {
    let filtered = (item.memberKeys ?? []).filter { !$0.isEmpty }
    return filtered.isEmpty ? [item.key] : filtered
  }

  private func readFiredMembers() -> [String: Int64] {
    lock.lock()
    defer { lock.unlock() }
    guard let raw = defaults.string(forKey: NsStoreKeys.remFiredMembers),
          let data = raw.data(using: .utf8),
          let dict = try? JSONDecoder().decode([String: Int64].self, from: data) else {
      return [:]
    }
    return dict
  }

  private func writeFiredMembers(_ members: [String: Int64]) {
    lock.lock()
    defer { lock.unlock() }
    if let data = try? JSONEncoder().encode(members),
       let raw = String(data: data, encoding: .utf8) {
      defaults.set(raw, forKey: NsStoreKeys.remFiredMembers)
    }
  }

  private func readFiredInbox() -> [FiredReminderRecord] {
    lock.lock()
    defer { lock.unlock() }
    guard let raw = defaults.string(forKey: NsStoreKeys.remFiredInbox),
          let data = raw.data(using: .utf8),
          let arr = try? JSONDecoder().decode([FiredReminderRecord].self, from: data) else {
      return []
    }
    return arr
  }

  private func writeFiredInbox(_ inbox: [FiredReminderRecord]) {
    lock.lock()
    defer { lock.unlock() }
    if inbox.isEmpty {
      defaults.removeObject(forKey: NsStoreKeys.remFiredInbox)
    } else if let data = try? JSONEncoder().encode(inbox),
              let raw = String(data: data, encoding: .utf8) {
      defaults.set(raw, forKey: NsStoreKeys.remFiredInbox)
    }
  }

  private func readStoredReminders() -> [StoredReminderItem] {
    lock.lock()
    defer { lock.unlock() }
    guard let raw = defaults.string(forKey: NsStoreKeys.remItems),
          let data = raw.data(using: .utf8),
          let arr = try? JSONDecoder().decode([StoredReminderItem].self, from: data) else {
      return []
    }
    return arr
  }

  private func writeStoredReminders(_ items: [StoredReminderItem]) {
    lock.lock()
    defer { lock.unlock() }
    if let data = try? JSONEncoder().encode(items),
       let raw = String(data: data, encoding: .utf8) {
      defaults.set(raw, forKey: NsStoreKeys.remItems)
    }
  }

  internal func markDelivered(request: UNNotificationRequest) {
    let info = request.content.userInfo
    guard let key = info["key"] as? String,
          let kind = info["kind"] as? String,
          let target = info["target"] as? String else {
      return
    }
    let members = (info["memberKeys"] as? [String])?.filter { !$0.isEmpty } ?? [key]
    var map = readFiredMembers()
    let allSeen = members.allSatisfy { map[$0] != nil }
    if allSeen { return }
    let at = nowMs()
    for m in members {
      map[m] = at
    }
    writeFiredMembers(map)
    var inbox = readFiredInbox()
    inbox.append(FiredReminderRecord(
      key: key,
      kind: kind,
      memberKeys: members,
      at: at,
      title: request.content.title,
      body: request.content.body,
      target: target
    ))
    writeFiredInbox(inbox)
  }

  internal func recordReminderLaunch(target: String) {
    lock.lock()
    defaults.set(target, forKey: NsStoreKeys.remLaunchTarget)
    lock.unlock()
    try? trigger("reminder-open", data: TargetEvent(target: target))
  }

  internal func recordLongRunLaunch(blockId: String) {
    lock.lock()
    defaults.set(blockId, forKey: NsStoreKeys.ttLaunchAsk)
    lock.unlock()
    try? trigger("pending", data: CountEvent(count: 1))
  }

  private func scheduleIosReminders(_ items: [StoredReminderItem], members: inout [String: Int64], inbox: inout [FiredReminderRecord]) {
    let center = UNUserNotificationCenter.current()
    let now = nowMs()

    // 1. 先移除舊排程（只動我們自己的 ns-rem-* 前綴）
    center.getPendingNotificationRequests { requests in
      let oldIds = requests.map(\.identifier).filter { $0.hasPrefix(NsStoreKeys.remPrefix) }
      if !oldIds.isEmpty {
        center.removePendingNotificationRequests(withIdentifiers: oldIds)
      }
    }

    // 2. 掃描到期項目並排定未來項目（保留 iOS 64 則上限內的 60 個名額）
    let sorted = items.sorted { $0.fireAt < $1.fireAt }
    var scheduledCount = 0

    for item in sorted {
      let itemMembers = membersOf(item)
      let already = itemMembers.allSatisfy { members[$0] != nil }
      if already || now >= item.expireAt { continue }

      let content = UNMutableNotificationContent()
      content.title = item.title
      content.body = item.body
      content.sound = .default
      content.userInfo = [
        "key": item.key,
        "kind": item.kind,
        "memberKeys": itemMembers,
        "target": item.target,
      ]

      let id = "\(NsStoreKeys.remPrefix)\(item.key)"
      if item.fireAt <= now {
        // 已到期：立刻貼出並記入 fired inbox，供本趟 remSync 回傳記帳
        for m in itemMembers {
          members[m] = now
        }
        inbox.append(FiredReminderRecord(
          key: item.key,
          kind: item.kind,
          memberKeys: itemMembers,
          at: now,
          title: item.title,
          body: item.body,
          target: item.target
        ))
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: 1, repeats: false)
        center.add(UNNotificationRequest(identifier: id, content: content, trigger: trigger), withCompletionHandler: nil)
      } else if scheduledCount < NsStoreKeys.maxScheduledReminders {
        let delaySec = max(1.0, Double(item.fireAt - now) / 1000.0)
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: delaySec, repeats: false)
        center.add(UNNotificationRequest(identifier: id, content: content, trigger: trigger), withCompletionHandler: nil)
        scheduledCount += 1
      }
    }
  }

  @objc public func remSync(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(RemSyncArgs.self)
    var members = readFiredMembers()
    var inbox = readFiredInbox()

    // 若這段期間有排程在背景靜默觸發（尚未經 delegate），透過已到期檢查補收進 inbox
    let now = nowMs()
    if args.items == nil {
      let prevItems = readStoredReminders()
      for item in prevItems {
        let itemMembers = membersOf(item)
        if item.fireAt <= now && now < item.expireAt && !itemMembers.allSatisfy({ members[$0] != nil }) {
          for m in itemMembers { members[m] = item.fireAt }
          inbox.append(FiredReminderRecord(
            key: item.key,
            kind: item.kind,
            memberKeys: itemMembers,
            at: item.fireAt,
            title: item.title,
            body: item.body,
            target: item.target
          ))
        }
      }
      writeFiredMembers(members)
    } else if let raw = args.items {
      guard let data = raw.data(using: .utf8),
            let items = try? JSONDecoder().decode([StoredReminderItem].self, from: data) else {
        invoke.reject("tt-notice rem_sync：items 不是 JSON 陣列")
        return
      }
      writeStoredReminders(items)
      // 只保留還在新清單裡的成員防重響（同 Android NsReminders.kt）
      var kept: [String: Int64] = [:]
      for item in items {
        for m in membersOf(item) {
          if let ts = members[m] { kept[m] = ts }
        }
      }
      members = kept
      scheduleIosReminders(items, members: &members, inbox: &inbox)
      writeFiredMembers(members)
    }

    writeFiredInbox([])
    invoke.resolve(RemSyncResponse(fired: inbox, exactAlarm: true))
  }

  @objc public func remTakeLaunch(_ invoke: Invoke) {
    lock.lock()
    let target = defaults.string(forKey: NsStoreKeys.remLaunchTarget)
    defaults.removeObject(forKey: NsStoreKeys.remLaunchTarget)
    lock.unlock()
    invoke.resolve(RemLaunchResponse(target: target))
  }

  // MARK: - Timetable Long-Run Reminder & Shared State (for WidgetKit)

  @objc public func post(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(PostArgs.self)
    lock.lock()
    defaults.set(args.state, forKey: NsStoreKeys.ttState)
    defaults.synchronize()
    lock.unlock()
    lastRenderTag = "ios:widget-sync"
    reloadWidgets()
    invoke.resolve()
  }

  @objc public func remove(_ invoke: Invoke) {
    lock.lock()
    defaults.removeObject(forKey: NsStoreKeys.ttState)
    defaults.synchronize()
    lock.unlock()
    lastRenderTag = "ios:off"
    reloadWidgets()
    invoke.resolve()
  }

  @objc public func takePending(_ invoke: Invoke) {
    lock.lock()
    let ask = defaults.string(forKey: NsStoreKeys.ttLaunchAsk)
    defaults.removeObject(forKey: NsStoreKeys.ttLaunchAsk)
    lock.unlock()
    let launch = ask != nil ? TakePendingLaunch(ask: ask, open: true) : nil
    invoke.resolve(TakePendingResponse(actions: [], launch: launch))
  }

  @objc public func ackPending(_ invoke: Invoke) throws {
    _ = try invoke.parseArgs(AckArgs.self)
    invoke.resolve()
  }

  @objc public func scheduleReminder(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(ReminderArgs.self)
    let rec = LongRunRecord(blockId: args.blockId, fireAt: args.fireAt, title: args.title, body: args.body, fired: false)
    lock.lock()
    if let data = try? JSONEncoder().encode(rec),
       let raw = String(data: data, encoding: .utf8) {
      defaults.set(raw, forKey: NsStoreKeys.ttReminder)
    }
    lock.unlock()

    let center = UNUserNotificationCenter.current()
    center.removePendingNotificationRequests(withIdentifiers: [NsStoreKeys.longRunId])

    let delaySec = max(1.0, Double(args.fireAt - nowMs()) / 1000.0)
    let content = UNMutableNotificationContent()
    content.title = args.title
    content.body = args.body
    content.sound = .default
    content.userInfo = ["blockId": args.blockId]
    let trigger = UNTimeIntervalNotificationTrigger(timeInterval: delaySec, repeats: false)
    center.add(UNNotificationRequest(identifier: NsStoreKeys.longRunId, content: content, trigger: trigger), withCompletionHandler: nil)
    invoke.resolve()
  }

  @objc public func cancelReminder(_ invoke: Invoke) {
    lock.lock()
    defaults.removeObject(forKey: NsStoreKeys.ttReminder)
    lock.unlock()
    let center = UNUserNotificationCenter.current()
    center.removePendingNotificationRequests(withIdentifiers: [NsStoreKeys.longRunId])
    center.removeDeliveredNotifications(withIdentifiers: [NsStoreKeys.longRunId])
    invoke.resolve()
  }

  // MARK: - WidgetKit Sync

  @objc public func widgetSync(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(PostArgs.self)
    guard let data = args.state.data(using: .utf8),
          (try? JSONSerialization.jsonObject(with: data)) is [String: Any] else {
      invoke.reject("tt-notice widget_sync：state 不是 JSON 物件")
      return
    }
    lock.lock()
    defaults.set(args.state, forKey: NsStoreKeys.widgetState)
    defaults.synchronize()
    lock.unlock()
    reloadWidgets()
    invoke.resolve()
  }

  @objc public func widgetStatus(_ invoke: Invoke) {
    #if canImport(WidgetKit)
    if #available(iOS 14.0, *) {
      WidgetCenter.shared.getCurrentConfigurations { result in
        let count: Int
        switch result {
        case .success(let infos):
          count = infos.count
        case .failure:
          count = 0
        }
        // iOS 不支援程式彈出「釘選小工具」視窗，由使用者長按主畫面／鎖屏加入
        invoke.resolve(WidgetStatusResponse(supported: false, installed: count))
      }
      return
    }
    #endif
    invoke.resolve(WidgetStatusResponse(supported: false, installed: 0))
  }

  @objc public func widgetPin(_ invoke: Invoke) {
    invoke.resolve(WidgetPinResponse(requested: false))
  }

  // MARK: - Status & NFC (iOS NFC writing is guided via Apple Shortcuts Automation)

  @objc public func status(_ invoke: Invoke) {
    UNUserNotificationCenter.current().getNotificationSettings { [weak self] settings in
      guard let self = self else { return }
      let enabled: Bool
      switch settings.authorizationStatus {
      case .authorized, .provisional, .ephemeral:
        enabled = true
      default:
        enabled = false
      }
      var fireAt: Int64? = nil
      self.lock.lock()
      if let raw = self.defaults.string(forKey: NsStoreKeys.ttReminder),
         let data = raw.data(using: .utf8),
         let rec = try? JSONDecoder().decode(LongRunRecord.self, from: data),
         !rec.fired {
        fireAt = rec.fireAt
      }
      self.lock.unlock()
      invoke.resolve(StatusResponse(
        exactAlarm: true,
        notificationsEnabled: enabled,
        pendingCount: 0,
        reminderFireAt: fireAt,
        lastRender: self.lastRenderTag
      ))
    }
  }

  @objc public func nfcStatus(_ invoke: Invoke) {
    invoke.resolve(NfcStatusResponse(hardware: false, enabled: false))
  }

  @objc public func nfcWrite(_ invoke: Invoke) {
    invoke.reject("no_nfc")
  }

  @objc public func nfcCancel(_ invoke: Invoke) {
    invoke.resolve()
  }

  @objc public func nfcOpenSettings(_ invoke: Invoke) {
    invoke.resolve()
  }
}

@_cdecl("init_plugin_tt_notice")
func initPlugin() -> Plugin {
  return TtNoticePlugin()
}
