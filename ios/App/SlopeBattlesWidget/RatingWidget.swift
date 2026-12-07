import WidgetKit
import SwiftUI

struct RatingWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "RatingWidget", provider: SnapshotProvider()) { entry in
            RatingWidgetView(snapshot: entry.snapshot)
                .containerBackground(Theme.bg, for: .widget)
        }
        .configurationDisplayName("Rating")
        .description("Your rating, tier and last duel.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryCircular])
    }
}

struct RatingWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let snapshot: WidgetSnapshot?

    var body: some View {
        if let s = snapshot, s.signedIn {
            switch family {
            case .accessoryCircular:    circular(s)
            case .accessoryRectangular: rectangular(s)
            case .systemMedium:         medium(s)
            default:                    small(s)
            }
        } else if family == .accessoryCircular || family == .accessoryRectangular {
            Text("Slope Battles").font(.headline)
        } else {
            SignInPrompt()
        }
    }

    private func tierPill(_ s: WidgetSnapshot) -> some View {
        Text(s.tier.uppercased())
            .font(.system(size: 10, weight: .heavy))
            .tracking(0.6)
            .lineLimit(1)
            .fixedSize()
            .foregroundStyle(Color(hex: s.tierColor))
            .padding(.horizontal, 7).padding(.vertical, 3)
            .background(Color(hex: s.tierColor).opacity(0.15), in: Capsule())
    }

    private func ratingBlock(_ s: WidgetSnapshot, size: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(s.rating ?? "—")
                .font(.system(size: size, weight: .heavy, design: .rounded))
                .foregroundStyle(Theme.text)
                .minimumScaleFactor(0.6)
                .contentTransition(.numericText())
            if let d = s.delta {
                Text("\(deltaText(d)) last duel")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(d >= 0 ? Theme.teal : Theme.pink)
            }
        }
    }

    private func small(_ s: WidgetSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("RATING").font(.system(size: 10, weight: .heavy)).foregroundStyle(Theme.muted)
                Spacer()
                tierPill(s)
            }
            Spacer()
            ratingBlock(s, size: 40)
        }
    }

    private func medium(_ s: WidgetSnapshot) -> some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 0) {
                Text(s.name).font(.system(size: 13, weight: .bold)).foregroundStyle(Theme.text).lineLimit(1)
                tierPill(s).padding(.top, 6)
                Spacer()
                ratingBlock(s, size: 40)
            }
            Spacer()
            VStack(alignment: .trailing, spacing: 2) {
                Text("RANK").font(.system(size: 10, weight: .heavy)).foregroundStyle(Theme.muted)
                Text(s.rank.map { "#\($0)" } ?? "—")
                    .font(.system(size: 30, weight: .heavy, design: .rounded)).foregroundStyle(Theme.pink)
                if let of = s.rankOf {
                    Text("of \(of) \(s.sport == "boarder" ? "boarders" : "skiers")")
                        .font(.system(size: 11, weight: .medium)).foregroundStyle(Theme.muted)
                }
            }
        }
    }

    private func rectangular(_ s: WidgetSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(s.tier).font(.system(size: 12, weight: .bold)).widgetAccentable()
            Text(s.rating ?? "Unrated").font(.system(size: 22, weight: .heavy, design: .rounded))
            if let d = s.delta { Text("\(deltaText(d)) last duel").font(.system(size: 12)) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func circular(_ s: WidgetSnapshot) -> some View {
        ZStack {
            AccessoryWidgetBackground()
            Text(s.rating ?? "—").font(.system(size: 15, weight: .heavy, design: .rounded)).minimumScaleFactor(0.5)
        }
    }
}
