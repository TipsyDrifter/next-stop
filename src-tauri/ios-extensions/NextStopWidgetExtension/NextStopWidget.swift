import SwiftUI
import WidgetKit

// MARK: - Shared Snapshot Models (synced by TtNoticePlugin via App Group)

private enum NextStopWidgetConfig {
  static let appGroup = "group.app.shitetsu.nextstop"
  static let widgetStateKey = "ns_widget_state"
  static let ttStateKey = "ns_tt_state"
}

private struct DayCountSlice: Decodable {
  let until: Int64
  let left: Int
}

private struct WidgetTileItem: Decodable, Identifiable {
  let categoryId: String
  let name: String
  let color: String?

  var id: String { categoryId }
}

private struct WidgetStatePayload: Decodable {
  let counts: [DayCountSlice]?
  let tiles: [WidgetTileItem]?
}

private struct RunningBlockPayload: Decodable {
  let name: String
  let startedAt: Int64
  let subText: String?
}

private struct TtStatePayload: Decodable {
  let running: RunningBlockPayload?
}

struct NextStopEntry: TimelineEntry {
  let date: Date
  let todayLeft: Int?
  let runningName: String?
  let runningSince: Date?
  let quickTiles: [QuickTile]

  struct QuickTile: Identifiable {
    let id: String
    let name: String
    let url: URL
  }
}

struct NextStopTimelineProvider: TimelineProvider {
  func placeholder(in context: Context) -> NextStopEntry {
    NextStopEntry(
      date: Date(),
      todayLeft: 4,
      runningName: "深度開發",
      runningSince: Date().addingTimeInterval(-1680),
      quickTiles: [
        .init(id: "demo-1", name: "深度開發", url: URL(string: "nextstop://open?tab=timetable")!),
        .init(id: "demo-2", name: "閱讀學習", url: URL(string: "nextstop://open?tab=timetable")!),
      ]
    )
  }

  func getSnapshot(in context: Context, completion: @escaping (NextStopEntry) -> Void) {
    completion(loadEntry(at: Date()))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<NextStopEntry>) -> Void) {
    let now = Date()
    let entry = loadEntry(at: now)
    let nextRefresh = Calendar.current.date(byAdding: .minute, value: 15, to: now) ?? now.addingTimeInterval(900)
    completion(Timeline(entries: [entry], policy: .after(nextRefresh)))
  }

  private func loadEntry(at now: Date) -> NextStopEntry {
    let suite = UserDefaults(suiteName: NextStopWidgetConfig.appGroup)
    let nowMs = Int64(now.timeIntervalSince1970 * 1000.0)

    var leftCount: Int? = nil
    var quickTiles: [NextStopEntry.QuickTile] = []

    if let raw = suite?.string(forKey: NextStopWidgetConfig.widgetStateKey),
       let data = raw.data(using: .utf8),
       let payload = try? JSONDecoder().decode(WidgetStatePayload.self, from: data) {
      if let slice = payload.counts?.first(where: { $0.until > nowMs }) {
        leftCount = slice.left
      }
      if let tiles = payload.tiles {
        quickTiles = tiles.prefix(3).compactMap { tile in
          var comps = URLComponents(string: "nextstop://depart")
          comps?.queryItems = [
            URLQueryItem(name: "category", value: tile.categoryId),
            URLQueryItem(name: "name", value: tile.name),
          ]
          guard let url = comps?.url else { return nil }
          return NextStopEntry.QuickTile(id: tile.categoryId, name: tile.name, url: url)
        }
      }
    }

    var runningName: String? = nil
    var runningSince: Date? = nil
    if let rawTt = suite?.string(forKey: NextStopWidgetConfig.ttStateKey),
       let data = rawTt.data(using: .utf8),
       let tt = try? JSONDecoder().decode(TtStatePayload.self, from: data),
       let running = tt.running {
      runningName = running.name
      runningSince = Date(timeIntervalSince1970: Double(running.startedAt) / 1000.0)
    }

    return NextStopEntry(
      date: now,
      todayLeft: leftCount,
      runningName: runningName,
      runningSince: runningSince,
      quickTiles: quickTiles
    )
  }
}

// MARK: - Widget Views (Home Screen Small / Medium + Lock Screen Accessory)

struct NextStopWidgetView: View {
  @Environment(\.widgetFamily) private var family
  let entry: NextStopEntry

  private var todayUrl: URL { URL(string: "nextstop://today")! }
  private var arriveUrl: URL { URL(string: "nextstop://arrive")! }

  var body: some View {
    if #available(iOS 16.0, *) {
      switch family {
      case .accessoryCircular:
        circularLockView
      case .accessoryRectangular:
        rectangularLockView
      case .systemMedium:
        mediumHomeView
      default:
        smallHomeView
      }
    } else {
      switch family {
      case .systemMedium:
        mediumHomeView
      default:
        smallHomeView
      }
    }
  }

  private var smallHomeView: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack {
        Text("私鐵手帳")
          .font(.caption2.weight(.semibold))
          .foregroundStyle(.secondary)
        Spacer()
        if entry.runningName != nil {
          Circle()
            .fill(Color(red: 0.78, green: 0.30, blue: 0.24))
            .frame(width: 7, height: 7)
        }
      }
      Spacer(minLength: 2)
      HStack(alignment: .firstTextBaseline, spacing: 3) {
        Text(entry.todayLeft.map(String.init) ?? "－")
          .font(.system(size: 32, weight: .bold, design: .serif))
        Text("張待辦")
          .font(.caption)
          .foregroundStyle(.secondary)
      }
      Divider()
      if let name = entry.runningName, let since = entry.runningSince {
        VStack(alignment: .leading, spacing: 1) {
          Text(name)
            .font(.caption.weight(.semibold))
            .lineLimit(1)
          Text(since, style: .timer)
            .font(.caption2.monospacedDigit())
            .foregroundStyle(Color(red: 0.78, green: 0.30, blue: 0.24))
        }
      } else {
        Text("目前停車待命")
          .font(.caption)
          .foregroundStyle(.secondary)
      }
    }
    .padding(12)
    .widgetURL(todayUrl)
  }

  private var mediumHomeView: some View {
    HStack(spacing: 12) {
      smallHomeView
        .frame(maxWidth: .infinity, alignment: .leading)
      VStack(alignment: .leading, spacing: 6) {
        Text(entry.runningName != nil ? "快速換車 / 到着" : "快速発車")
          .font(.caption2.weight(.semibold))
          .foregroundStyle(.secondary)
        if entry.runningName != nil {
          Link(destination: arriveUrl) {
            Text("到着停車")
              .font(.caption.weight(.semibold))
              .frame(maxWidth: .infinity)
              .padding(.vertical, 5)
              .background(Color(red: 0.78, green: 0.30, blue: 0.24).opacity(0.14))
              .foregroundStyle(Color(red: 0.78, green: 0.30, blue: 0.24))
              .clipShape(RoundedRectangle(cornerRadius: 8))
          }
        }
        ForEach(entry.quickTiles.prefix(entry.runningName != nil ? 2 : 3)) { tile in
          Link(destination: tile.url) {
            Text(tile.name)
              .font(.caption)
              .lineLimit(1)
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(.horizontal, 8)
              .padding(.vertical, 5)
              .background(Color.primary.opacity(0.06))
              .clipShape(RoundedRectangle(cornerRadius: 8))
          }
        }
        Spacer(minLength: 0)
      }
      .padding(.vertical, 12)
      .padding(.trailing, 12)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
  }

  private var circularLockView: some View {
    VStack(spacing: 1) {
      Text(entry.todayLeft.map(String.init) ?? "－")
        .font(.system(size: 20, weight: .bold, design: .serif))
      Text("車票")
        .font(.system(size: 9))
    }
    .widgetURL(todayUrl)
  }

  private var rectangularLockView: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text("私鐵手帳・今日 \(entry.todayLeft.map(String.init) ?? "－") 張")
        .font(.caption.weight(.semibold))
        .lineLimit(1)
      if let name = entry.runningName, let since = entry.runningSince {
        HStack(spacing: 4) {
          Text(name).lineLimit(1)
          Text(since, style: .timer).monospacedDigit()
        }
        .font(.caption2)
      } else {
        Text("目前停車待命")
          .font(.caption2)
          .foregroundStyle(.secondary)
      }
    }
    .widgetURL(todayUrl)
  }
}

@main
struct NextStopWidget: Widget {
  let kind = "NextStopWidget"

  private var families: [WidgetFamily] {
    if #available(iOS 16.0, *) {
      return [.systemSmall, .systemMedium, .accessoryCircular, .accessoryRectangular]
    }
    return [.systemSmall, .systemMedium]
  }

  var body: some WidgetConfiguration {
    StaticConfiguration(kind: kind, provider: NextStopTimelineProvider()) { entry in
      if #available(iOS 17.0, *) {
        NextStopWidgetView(entry: entry)
          .containerBackground(.fill.tertiary, for: .widget)
      } else {
        NextStopWidgetView(entry: entry)
      }
    }
    .configurationDisplayName("私鐵手帳")
    .description("一眼查看今日待辦車票數與運行中班次，點一下直跳到着或換車。")
    .supportedFamilies(families)
  }
}
