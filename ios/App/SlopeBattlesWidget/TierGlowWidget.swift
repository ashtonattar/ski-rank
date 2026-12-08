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
            Circle().stroke(Color.white.opacity(0.08), lineWidth: line)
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

    private func medium(_ s: WidgetSnapshot) -> some View {
        HStack(spacing: 16) {
            TierRing(s: s, size: 116, line: 10)
            VStack(alignment: .leading, spacing: 8) {
                Text(s.name).font(.system(size: 14, weight: .heavy)).foregroundStyle(Theme.text).lineLimit(1)
                if let k = s.streak, k >= 2 {
                    Text("🔥 \(k)-duel win streak").font(.system(size: 12, weight: .bold)).foregroundStyle(Theme.flame)
                } else if let w = s.wins, let l = s.losses {
                    Text("\(w)–\(l) record").font(.system(size: 12, weight: .bold)).foregroundStyle(Theme.text)
                }
                next(s, size: 12)
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    RankLine(s, size: 20)
                    if let of = s.rankOf {
                        Text("of \(of) \(s.sport == "boarder" ? "boarders" : "skiers")")
                            .font(.system(size: 11, weight: .medium)).foregroundStyle(Theme.muted)
                    }
                }
            }
            Spacer(minLength: 0)
        }
    }
}
