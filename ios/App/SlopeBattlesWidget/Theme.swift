import SwiftUI

// Mirrors the :root tokens in index.html (redesign v2).
enum Theme {
    static let bg      = Color(hex: "#0b0d10")
    static let surface = Color(hex: "#171b20")
    static let text    = Color(hex: "#e6ebf0")
    static let muted   = Color(hex: "#e6ebf0").opacity(0.55)
    static let pink    = Color(hex: "#ff3e7f")
    static let teal    = Color(hex: "#22e0c2")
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
