import WidgetKit
import SwiftUI

/// Rating inside a ring that fills toward the next tier, on a pink/teal glow.
struct TierGlowWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "TierGlowWidget", provider: SnapshotProvider()) { entry in
            TierGlowView(snapshot: entry.snapshot)
                .containerBackground(for: .widget) { TierGlowBackground() }
        }
        .configurationDisplayName("Tier Glow")
        .description("Your rating and how close you are to the next tier.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

struct TierGlowBackground: View {
    var body: some View {
        ZStack {
            Theme.bg
            RadialGradient(colors: [Theme.pink.opacity(0.38), .clear], center: .topLeading, startRadius: 0, endRadius: 200)
            RadialGradient(colors: [Theme.teal.opacity(0.18), .clear], center: .bottomTrailing, startRadius: 0, endRadius: 180)
        }
    }
}

/// Brand pink arc (--ice-dark → --ice) with a teal knob where it ends. One hue
/// along the arc, so it never passes through the muddy pink/teal midpoint.
struct TierRing: View {
    let s: WidgetSnapshot
    let size: CGFloat, line: CGFloat

    var body: some View {
        let p = min(max(s.progress ?? 0, 0), 1)
        ZStack {
            Circle().stroke(Theme.pink.opacity(0.16), lineWidth: line)
            Circle().trim(from: 0, to: p)
                .stroke(AngularGradient(colors: [Theme.pinkDark, Theme.pink], center: .center,
                                        startAngle: .degrees(0), endAngle: .degrees(360 * p)),
                        style: StrokeStyle(lineWidth: line, lineCap: .round))
                .rotationEffect(.degrees(-90))
                .shadow(color: Theme.pink.opacity(0.6), radius: 6)
            if p > 0 {
                Circle().fill(Theme.teal).frame(width: line * 0.55, height: line * 0.55)
                    .shadow(color: Theme.teal.opacity(0.8), radius: 4)
                    .offset(y: -size / 2)
                    .rotationEffect(.degrees(360 * p))
            }
            VStack(spacing: 0) {
                Text(s.rating ?? "—").font(.system(size: size * 0.24, weight: .heavy, design: .rounded))
                    .foregroundStyle(Theme.text).minimumScaleFactor(0.6).contentTransition(.numericText())
                Text(s.tier.uppercased()).font(.system(size: size * 0.085, weight: .heavy)).tracking(0.6)
                    .foregroundStyle(Theme.teal).lineLimit(1).minimumScaleFactor(0.7)
            }
            .padding(.horizontal, line + 4)
        }
        .frame(width: size, height: size)
    }
}

struct TierGlowView: View {
    @Environment(\.widgetFamily) private var family
    let snapshot: WidgetSnapshot?

    var body: some View {
        if let s = snapshot, s.signedIn {
            if family == .systemMedium { medium(s) } else { small(s) }
        } else {
            SignInPrompt()
        }
    }

    private func next(_ s: WidgetSnapshot, size: CGFloat) -> Text {
        guard let tier = s.nextTier else {
            return Text(s.nextText ?? "").font(.system(size: size, weight: .bold)).foregroundStyle(Theme.teal)
        }
        return Text("\(s.nextText ?? "") ").font(.system(size: size, weight: .semibold)).foregroundStyle(Theme.muted)
            + Text(tier).font(.system(size: size, weight: .heavy)).foregroundStyle(Theme.teal)
    }

    private func small(_ s: WidgetSnapshot) -> some View {
        VStack(spacing: 6) {
            TierRing(s: s, size: 98, line: 9)
            next(s, size: 11).lineLimit(1).minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func stat(_ value: String, _ label: String, _ color: Color = Theme.text) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(value).font(.system(size: 15, weight: .heavy, design: .rounded)).foregroundStyle(color)
                .lineLimit(1).minimumScaleFactor(0.7)
            WidgetLabel(label)
        }
    }

    /// Record, streak and peak beside the ring, then rank, last-5 form and the next tier.
    private func medium(_ s: WidgetSnapshot) -> some View {
        let streak = s.streak ?? 0
        return HStack(spacing: 14) {
            TierRing(s: s, size: 116, line: 10)
            VStack(alignment: .leading, spacing: 0) {
                Text(s.name).font(.system(size: 14, weight: .heavy)).foregroundStyle(Theme.text).lineLimit(1)
                Spacer(minLength: 6)
                HStack(alignment: .top, spacing: 12) {
                    stat("\(s.wins ?? 0)–\(s.losses ?? 0)", "RECORD")
                    stat(streak >= 2 ? "🔥\(streak)" : "\(streak)", "STREAK", streak >= 2 ? Theme.flame : Theme.text)
                    stat(s.peak ?? "—", "PEAK")
                }
                Spacer(minLength: 6)
                if s.rank != nil {
                    HStack(alignment: .firstTextBaseline, spacing: 4) {
                        RankLine(s, size: 18)
                        if let of = s.rankOf {
                            Text("of \(of)").font(.system(size: 10, weight: .medium)).foregroundStyle(Theme.muted)
                        }
                    }
                } else {
                    Text("Unranked").font(.system(size: 15, weight: .heavy, design: .rounded)).foregroundStyle(Theme.muted)
                }
                Spacer(minLength: 4)
                HStack(spacing: 6) {
                    HStack(spacing: 4) {
                        ForEach(Array((s.form ?? []).enumerated()), id: \.offset) { _, w in
                            Circle().fill(w ? Theme.teal : Theme.pink).frame(width: 7, height: 7)
                        }
                    }
                    Spacer(minLength: 0)
                    next(s, size: 10).lineLimit(1).minimumScaleFactor(0.8)
                }
            }
        }
    }
}
