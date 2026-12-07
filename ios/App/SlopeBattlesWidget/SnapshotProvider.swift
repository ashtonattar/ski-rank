import WidgetKit
import SwiftUI

struct SnapshotEntry: TimelineEntry {
    let date: Date
    let snapshot: WidgetSnapshot?
}

/// The app pushes a new snapshot and reloads timelines whenever the rider's
/// numbers change, so the timeline itself never needs to refresh on its own.
struct SnapshotProvider: TimelineProvider {
    static let sample = WidgetSnapshot(signedIn: true, name: "Ari L.", rating: "7.42", tier: "Shredder",
                                       tierColor: "#34d399", delta: 18, rank: 12, rankOf: 240,
                                       sport: "skier", updatedAt: 0)

    func placeholder(in context: Context) -> SnapshotEntry {
        SnapshotEntry(date: .now, snapshot: Self.sample)
    }
    func getSnapshot(in context: Context, completion: @escaping (SnapshotEntry) -> Void) {
        completion(SnapshotEntry(date: .now, snapshot: context.isPreview ? Self.sample : WidgetStore.load()))
    }
    func getTimeline(in context: Context, completion: @escaping (Timeline<SnapshotEntry>) -> Void) {
        completion(Timeline(entries: [SnapshotEntry(date: .now, snapshot: WidgetStore.load())], policy: .never))
    }
}

/// Shown when the app hasn't written a snapshot yet or the rider is signed out.
struct SignInPrompt: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("SLOPE BATTLES").font(.system(size: 11, weight: .heavy)).foregroundStyle(Theme.pink)
            Spacer()
            Text("Open the app to sign in").font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.text)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}
