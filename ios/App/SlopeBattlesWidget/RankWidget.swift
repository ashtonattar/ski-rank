import WidgetKit
import SwiftUI

struct RankWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "RankWidget", provider: SnapshotProvider()) { entry in
            RankWidgetView(snapshot: entry.snapshot)
                .containerBackground(Theme.bg, for: .widget)
        }
        .configurationDisplayName("Leaderboard Rank")
        .description("Where you stand among riders in your sport.")
        .supportedFamilies([.accessoryInline, .accessoryRectangular])
    }
}

struct RankWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let snapshot: WidgetSnapshot?

    private func sportLabel(_ s: WidgetSnapshot) -> String { s.sport == "boarder" ? "boarders" : "skiers" }

    var body: some View {
        if let s = snapshot, s.signedIn {
            switch family {
            case .accessoryInline:
                Text(s.rank.map { "#\($0) · \(s.rating ?? "")" } ?? "Unranked · play a duel")
            default:
                VStack(alignment: .leading, spacing: 1) {
                    Text("Leaderboard").font(.system(size: 12, weight: .bold)).widgetAccentable()
                    HStack(alignment: .firstTextBaseline, spacing: 4) {
                        Text(s.rank.map { "#\($0)" } ?? "Unranked").font(.system(size: 22, weight: .heavy, design: .rounded))
                        if let m = s.rankMove, m != 0 { Text(m > 0 ? "▲\(m)" : "▼\(-m)").font(.system(size: 12, weight: .heavy)) }
                    }
                    if let of = s.rankOf { Text("of \(of) \(sportLabel(s))").font(.system(size: 12)) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        } else if family == .accessoryInline {
            Text("Slope Battles")
        } else {
            SignInPrompt()
        }
    }
}
