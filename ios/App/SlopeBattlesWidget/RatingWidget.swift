import WidgetKit
import SwiftUI

/// Lock Screen rating. The home-screen versions are Tier Glow and Scoreboard.
struct RatingWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "RatingWidget", provider: SnapshotProvider()) { entry in
            RatingWidgetView(snapshot: entry.snapshot)
                .containerBackground(Theme.bg, for: .widget)
        }
        .configurationDisplayName("Rating")
        .description("Your rating, tier progress and last duel.")
        .supportedFamilies([.accessoryRectangular, .accessoryCircular])
    }
}

struct RatingWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let snapshot: WidgetSnapshot?

    var body: some View {
        if let s = snapshot, s.signedIn {
            if family == .accessoryCircular { circular(s) } else { rectangular(s) }
        } else {
            Text("Slope Battles").font(.headline)
        }
    }

    private func rectangular(_ s: WidgetSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(s.tier).font(.system(size: 12, weight: .bold)).widgetAccentable()
            Text(s.rating ?? "Unrated").font(.system(size: 22, weight: .heavy, design: .rounded))
            Text(detail(s)).font(.system(size: 12)).lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func detail(_ s: WidgetSnapshot) -> String {
        var bits: [String] = []
        if let d = s.delta { bits.append("\(deltaText(d)) last") }
        if let k = s.streak, k >= 2 { bits.append("🔥\(k)") }
        else if let w = s.wins, let l = s.losses { bits.append("\(w)–\(l)") }
        return bits.joined(separator: " · ")
    }

    /// Same idea as the Tier Glow ring: the gauge fills toward the next tier.
    private func circular(_ s: WidgetSnapshot) -> some View {
        Gauge(value: min(max(s.progress ?? 0, 0), 1)) {
            Text("")
        } currentValueLabel: {
            Text(s.rating ?? "—").font(.system(size: 15, weight: .heavy, design: .rounded)).minimumScaleFactor(0.5)
        }
        .gaugeStyle(.accessoryCircularCapacity)
        .widgetAccentable()
    }
}
