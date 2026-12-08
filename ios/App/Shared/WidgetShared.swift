// Compiled into both the App and SlopeBattlesWidget targets. The app writes,
// the widget reads, through the shared App Group container.
import Foundation
#if canImport(ActivityKit)
import ActivityKit
#endif

enum WidgetStore {
    static let appGroup = "group.com.slopebattles.app"
    static let snapshotKey = "widgetSnapshot"

    static func saveRaw(_ data: Data) {
        UserDefaults(suiteName: appGroup)?.set(data, forKey: snapshotKey)
    }

    static func load() -> WidgetSnapshot? {
        guard let data = UserDefaults(suiteName: appGroup)?.data(forKey: snapshotKey) else { return nil }
        return try? JSONDecoder().decode(WidgetSnapshot.self, from: data)
    }
}

/// What index.html's _widgetSnapshot() sends. A nil rating means unrated;
/// signedIn false means the widget shows its sign-in prompt.
struct WidgetSnapshot: Codable {
    var signedIn: Bool
    var name: String
    var rating: String?        // display form, e.g. "7.42"
    var tier: String           // Rookie / Park Rat / Shredder / Sender / Legend / Provisional / Unrated
    var tierColor: String      // hex from tier() in index.html
    var delta: Int?            // last duel's rating change, raw points (as on the share card)
    var rank: Int?
    var rankOf: Int?
    var sport: String          // "skier" | "boarder"
    var updatedAt: Double      // ms since epoch
    // Added for Tier Glow / Scoreboard. Optional so an older app build's payload still decodes.
    var wins: Int?
    var losses: Int?
    var streak: Int?           // current win streak
    var form: [Bool]?          // last 5 results, oldest first, true = win
    var peak: String?
    var rankMove: Int?         // leaderboard places gained since the last duel
    var progress: Double?      // 0...1 toward nextTier
    var nextTier: String?      // nil at the top tier
    var nextText: String?      // "114 pts to" / "3 duels to" / "Top tier"
    var last: LastDuel?
}

struct LastDuel: Codable {
    var opp: String
    var won: Bool
    var myLetters: Int?        // nil when the duel was logged without a score
    var oppLetters: Int?
}

#if canImport(ActivityKit)
@available(iOS 16.1, *)
struct DuelActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var p1Letters: Int
        var p2Letters: Int
        var setterIsP1: Bool
        var trick: String?
        var status: String     // one short line, e.g. "Ari is setting"
        var over: Bool
        var winnerIsP1: Bool?
    }
    var gameId: String
    var p1Name: String
    var p2Name: String
}

/// index.html's _widgetDuel() payload: the attributes plus the current state.
@available(iOS 16.1, *)
struct DuelPayload: Codable {
    var gameId: String
    var p1Name: String
    var p2Name: String
    var state: DuelActivityAttributes.ContentState
}
#endif
