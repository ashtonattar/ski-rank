import SwiftUI

// Mirrors the :root tokens in index.html (redesign v2).
enum Theme {
    static let bg      = Color(hex: "#0b0d10")
    static let surface = Color(hex: "#171b20")
    static let text    = Color(hex: "#e6ebf0")
    static let muted   = Color(hex: "#e6ebf0").opacity(0.55)
    static let pink    = Color(hex: "#ff3e7f")
    static let pinkDark = Color(hex: "#cc2f63")
    static let teal    = Color(hex: "#22e0c2")
    static let flame   = Color(hex: "#f97316")
}

/// Small caps section label, e.g. "LAST DUEL".
func WidgetLabel(_ t: String) -> some View {
    Text(t).font(.system(size: 10, weight: .heavy)).tracking(0.8).foregroundStyle(Theme.muted)
}

/// The rider's tier in its own color, as in the app's tier badge.
func TierPill(_ s: WidgetSnapshot) -> some View {
    let c = Color(hex: s.tierColor)
    return Text(s.tier.uppercased()).font(.system(size: 10, weight: .heavy)).tracking(0.6)
        .lineLimit(1).fixedSize()
        .foregroundStyle(c).padding(.horizontal, 7).padding(.vertical, 3)
        .background(c.opacity(0.16), in: Capsule())
}

/// "#12 ▲3": rank plus places moved since the last duel.
func RankLine(_ s: WidgetSnapshot, size: CGFloat) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 4) {
        Text(s.rank.map { "#\($0)" } ?? "—").font(.system(size: size, weight: .heavy, design: .rounded)).foregroundStyle(Theme.pink)
        if let m = s.rankMove, m != 0 {
            Text(m > 0 ? "▲\(m)" : "▼\(-m)").font(.system(size: 11, weight: .heavy)).foregroundStyle(m > 0 ? Theme.teal : Theme.pink)
        }
    }
}

extension Color {
    init(hex: String) {
        let s = hex.trimmingCharacters(in: CharacterSet(charactersIn: "#"))
        var v: UInt64 = 0
        Scanner(string: s).scanHexInt64(&v)
        self.init(red: Double((v >> 16) & 0xff) / 255,
                  green: Double((v >> 8) & 0xff) / 255,
                  blue: Double(v & 0xff) / 255)
    }
}

/// Same sign convention as the share card: deltas are whole rating points.
func deltaText(_ d: Int) -> String { d > 0 ? "+\(d)" : "\(d)" }
