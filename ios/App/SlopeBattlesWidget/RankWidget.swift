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
        .supportedFamilies([.systemSmall, .accessoryInline, .accessoryRectangular])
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
            case .accessoryRectangular:
                VStack(alignment: .leading, spacing: 1) {
                    Text("Leaderboard").font(.system(size: 12, weight: .bold)).widgetAccentable()
                    Text(s.rank.map { "#\($0)" } ?? "Unranked").font(.system(size: 22, weight: .heavy, design: .rounded))
                    if let of = s.rankOf { Text("of \(of) \(sportLabel(s))").font(.system(size: 12)) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            default:
                VStack(alignment: .leading, spacing: 0) {
                    Text("LEADERBOARD").font(.system(size: 10, weight: .heavy)).foregroundStyle(Theme.muted)
                    Spacer()
                    Text(s.rank.map { "#\($0)" } ?? "—")
                        .font(.system(size: 44, weight: .heavy, design: .rounded))
                        .foregroundStyle(Theme.pink)
                        .minimumScaleFactor(0.5)
                    Text(s.rank == nil ? "Play a rated duel" : "of \(s.rankOf ?? 0) \(sportLabel(s))")
                        .font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.muted)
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
