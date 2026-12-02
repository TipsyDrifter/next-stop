import Foundation
import UIKit
import UniformTypeIdentifiers

/// 私鐵手帳 iOS Share Extension（專卷 α 第三梯）
///
/// 在 Safari、備忘錄或其他 App 點選「分享 → 私鐵手帳」時，抽取純文字或網址，
/// 寫入 App Group 共享佇列（`group.app.shitetsu.nextstop` / `ns_share_queue`），
/// 並顯示柔和的手帳票根確認條後自動收合；下次打開或切回私鐵手帳時由 `useShareIntake` 寫入收件匣。
final class ShareViewController: UIViewController {
  private static let appGroup = "group.app.shitetsu.nextstop"
  private static let shareQueueKey = "ns_share_queue"

  private struct SharedItem: Codable {
    let id: String
    let text: String
    let subject: String?
    let at: Int64
  }

  private let cardView = UIView()
  private let titleLabel = UILabel()
  private let statusLabel = UILabel()

  override func viewDidLoad() {
    super.viewDidLoad()
    setupTicketToastUI()
    extractAndStore()
  }

  private func setupTicketToastUI() {
    view.backgroundColor = UIColor.black.withAlphaComponent(0.28)

    cardView.translatesAutoresizingMaskIntoConstraints = false
    cardView.backgroundColor = UIColor { trait in
      trait.userInterfaceStyle == .dark
        ? UIColor(red: 0.08, green: 0.11, blue: 0.18, alpha: 0.96)
        : UIColor(red: 0.98, green: 0.97, blue: 0.95, alpha: 0.98)
    }
    cardView.layer.cornerRadius = 16
    cardView.layer.borderWidth = 1
    cardView.layer.borderColor = UIColor(red: 0.80, green: 0.67, blue: 0.43, alpha: 0.45).cgColor
    cardView.layer.shadowColor = UIColor.black.cgColor
    cardView.layer.shadowOpacity = 0.22
    cardView.layer.shadowRadius = 18
    cardView.layer.shadowOffset = CGSize(width: 0, height: 8)
    view.addSubview(cardView)

    titleLabel.translatesAutoresizingMaskIntoConstraints = false
    titleLabel.text = "私鐵手帳・收件匣"
    titleLabel.font = UIFont.systemFont(ofSize: 15, weight: .semibold)
    titleLabel.textColor = UIColor { trait in
      trait.userInterfaceStyle == .dark
        ? UIColor(red: 0.93, green: 0.92, blue: 0.90, alpha: 1)
        : UIColor(red: 0.14, green: 0.16, blue: 0.22, alpha: 1)
    }

    statusLabel.translatesAutoresizingMaskIntoConstraints = false
    statusLabel.text = "正在收入旅途便簽…"
    statusLabel.font = UIFont.systemFont(ofSize: 13, weight: .regular)
    statusLabel.textColor = UIColor.secondaryLabel
    statusLabel.numberOfLines = 2

    cardView.addSubview(titleLabel)
    cardView.addSubview(statusLabel)

    NSLayoutConstraint.activate([
      cardView.centerXAnchor.constraint(equalTo: view.centerXAnchor),
      cardView.centerYAnchor.constraint(equalTo: view.centerYAnchor),
      cardView.widthAnchor.constraint(lessThanOrEqualTo: view.widthAnchor, multiplier: 0.84),
      cardView.widthAnchor.constraint(greaterThanOrEqualToConstant: 240),

      titleLabel.topAnchor.constraint(equalTo: cardView.topAnchor, constant: 18),
      titleLabel.leadingAnchor.constraint(equalTo: cardView.leadingAnchor, constant: 20),
      titleLabel.trailingAnchor.constraint(equalTo: cardView.trailingAnchor, constant: -20),

      statusLabel.topAnchor.constraint(equalTo: titleLabel.bottomAnchor, constant: 6),
      statusLabel.leadingAnchor.constraint(equalTo: cardView.leadingAnchor, constant: 20),
      statusLabel.trailingAnchor.constraint(equalTo: cardView.trailingAnchor, constant: -20),
      statusLabel.bottomAnchor.constraint(equalTo: cardView.bottomAnchor, constant: -18),
    ])
  }

  private func extractAndStore() {
    guard let items = extensionContext?.inputItems as? [NSExtensionItem] else {
      finish(message: "沒有可收入的文字或連結")
      return
    }

    let group = DispatchGroup()
    var collectedParts: [String] = []
    var subjectText: String? = nil
    let partLock = NSLock()

    for item in items {
      if let title = item.attributedTitle?.string, !title.isEmpty, subjectText == nil {
        subjectText = title
      }
      guard let attachments = item.attachments else { continue }
      for provider in attachments {
        if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
          group.enter()
          provider.loadItem(forTypeIdentifier: UTType.url.identifier, options: nil) { data, _ in
            defer { group.leave() }
            if let url = data as? URL {
              partLock.lock()
              collectedParts.append(url.absoluteString)
              partLock.unlock()
            }
          }
        } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
          group.enter()
          provider.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) { data, _ in
            defer { group.leave() }
            if let str = data as? String {
              partLock.lock()
              collectedParts.append(str)
              partLock.unlock()
            }
          }
        }
      }
    }

    group.notify(queue: .main) { [weak self] in
      guard let self = self else { return }
      let merged = collectedParts
        .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        .filter { !$0.isEmpty }
        .joined(separator: "\n")

      guard !merged.isEmpty else {
        self.finish(message: "沒有可收入的文字或連結")
        return
      }

      self.enqueueShared(text: merged, subject: subjectText)
      self.finish(message: "已放進私鐵手帳收件匣")
    }
  }

  private func enqueueShared(text: String, subject: String?) {
    guard let suite = UserDefaults(suiteName: Self.appGroup) else { return }
    var queue: [SharedItem] = []
    if let raw = suite.string(forKey: Self.shareQueueKey),
       let data = raw.data(using: .utf8),
       let decoded = try? JSONDecoder().decode([SharedItem].self, from: data) {
      queue = decoded
    }
    let item = SharedItem(
      id: UUID().uuidString,
      text: text,
      subject: (subject?.isEmpty == false) ? subject : nil,
      at: Int64(Date().timeIntervalSince1970 * 1000.0)
    )
    queue.append(item)
    if let encoded = try? JSONEncoder().encode(queue),
       let raw = String(data: encoded, encoding: .utf8) {
      suite.set(raw, forKey: Self.shareQueueKey)
      suite.synchronize()
    }
  }

  private func finish(message: String) {
    statusLabel.text = message
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.65) { [weak self] in
      self?.extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
    }
  }
}
