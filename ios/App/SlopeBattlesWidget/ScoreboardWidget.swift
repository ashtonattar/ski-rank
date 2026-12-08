import WidgetKit
import SwiftUI

/// The last duel as a scoreboard (S-K-I letters, result, recent form) plus the season record.
struct ScoreboardWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "ScoreboardWidget", provider: SnapshotProvider()) { entry in
            ScoreboardView(snapshot: entry.snapshot)
                .containerBackground(Theme.bg, for: .widget)
        }
        .configurationDisplayName("Scoreboard")
        .description("Your last duel, recent form and season record.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

struct ScoreboardView: View {
    @Environment(\.widgetFamily) private var family
    let snapshot: WidgetSnapshot?

    var body: some View {
        if let s = snapshot, s.signedIn {
            if family == .systemMedium {
                HStack(spacing: 0) {
                    lastDuel(s).frame(width: 140)
                    Rectangle().fill(Color.white.opacity(0.08)).frame(width: 1).padding(.horizontal, 14)
                    season(s)
                }
            } else {
                lastDuel(s)
            }
        } else {
            SignInPrompt()
        }
    }

    private func letters(_ n: Int?) -> some View {
        HStack(spacing: 3) {
            ForEach(0..<3, id: \.self) { i in
                let on = i < (n ?? 0)
                Text(["S", "K", "I"][i]).font(.system(size: 13, weight: .black, design: .rounded))
                    .frame(width: 20, height: 22)
                    .foregroundStyle(on ? Theme.pink : Theme.muted.opacity(0.5))
                    .background(on ? Theme.pink.opacity(0.18) : Color.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 5))
            }
        }
    }

    private func row(_ who: String, _ n: Int?) -> some View {
        HStack(spacing: 6) {
            Text(who).font(.system(size: 10, weight: .bold)).foregroundStyle(Theme.muted)
                .lineLimit(1).frame(width: 30, alignment: .leading)
            letters(n)
        }
    }

    @ViewBuilder private func lastDuel(_ s: WidgetSnapshot) -> some View {
        if let d = s.last {
            VStack(alignment: .leading, spacing: 0) {
                HStack {
                    WidgetLabel("LAST DUEL")
                    Spacer()
                    Text(d.won ? "W" : "L").font(.system(size: 12, weight: .black)).foregroundStyle(.black)
                        .frame(width: 20, height: 20)
                        .background(d.won ? Theme.teal : Theme.pink, in: RoundedRectangle(cornerRadius: 5))
                }
                Spacer()
                Text("vs \(d.opp)").font(.system(size: 17, weight: .heavy)).foregroundStyle(Theme.text)
                    .lineLimit(1).minimumScaleFactor(0.7)
                if d.myLetters != nil || d.oppLetters != nil {
                    row("You", d.myLetters).padding(.top, 6)
                    row(String(d.opp.prefix(4)), d.oppLetters).padding(.top, 3)
                }
                Spacer()
                HStack {
                    form(s)
                    Spacer()
                    if let r = s.rating {
                        let up = (s.delta ?? 0) >= 0
                        Text(s.delta.map { "\(r) \(up ? "▲" : "▼")\(abs($0))" } ?? r)
                            .font(.system(size: 12, weight: .heavy, design: .rounded))
                            .foregroundStyle(up ? Theme.teal : Theme.pink)
                    }
                }
            }
        } else {
            VStack(alignment: .leading, spacing: 4) {
                WidgetLabel("LAST DUEL")
                Spacer()
                Text("No duels yet").font(.system(size: 17, weight: .heavy)).foregroundStyle(Theme.text)
                Text("Challenge a friend on the mountain").font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.muted)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func form(_ s: WidgetSnapshot) -> some View {
        HStack(spacing: 4) {
            ForEach(Array((s.form ?? []).enumerated()), id: \.offset) { _, w in
                Circle().fill(w ? Theme.teal : Theme.pink).frame(width: 7, height: 7)
            }
        }
    }

    private func season(_ s: WidgetSnapshot) -> some View {
        let w = s.wins ?? 0, l = s.losses ?? 0
        return VStack(alignment: .leading, spacing: 0) {
            HStack { WidgetLabel("SEASON"); Spacer(); TierPill(s) }
            Spacer()
            Text("\(w)–\(l)").font(.system(size: 32, weight: .heavy, design: .rounded)).foregroundStyle(Theme.text)
                .minimumScaleFactor(0.6)
            Text(w + l > 0 ? "\(Int((Double(w) / Double(w + l) * 100).rounded()))% win rate" : "Unranked")
                .font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.muted)
            Spacer()
            HStack(alignment: .firstTextBaseline) {
                if s.rank != nil { RankLine(s, size: 18) }
                Spacer()
                if let k = s.streak, k >= 2 {
                    Text("🔥 \(k)").font(.system(size: 13, weight: .heavy)).foregroundStyle(Theme.flame)
                }
            }
        }
    }
}
