import ActivityKit
import WidgetKit
import SwiftUI

/// Lock Screen + Dynamic Island for a live S-K-I duel. Updated by the app
/// (WidgetBridge.syncDuel) while it's awake, and by APNs pushes from the
/// pushLiveActivity Cloud Function while the phone is locked.
struct DuelLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: DuelActivityAttributes.self) { context in
            DuelLockScreenView(attrs: context.attributes, state: context.state)
                .padding(16)
                .activityBackgroundTint(Theme.bg)
                .activitySystemActionForegroundColor(Theme.text)
        } dynamicIsland: { context in
            let a = context.attributes, s = context.state
            return DynamicIsland {
                // Layout A, "Letter Race": both riders' S-K-I tiles head to head.
                DynamicIslandExpandedRegion(.leading) {
                    PlayerColumn(name: a.p1Name, letters: s.p1Letters, setting: s.setterIsP1 && !s.over)
                        .padding(.leading, 4)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    PlayerColumn(name: a.p2Name, letters: s.p2Letters, setting: !s.setterIsP1 && !s.over)
                        .padding(.trailing, 4)
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(s.over ? "FINAL" : "VS")
                        .font(.system(size: 12, weight: .heavy)).tracking(1)
                        .foregroundStyle(s.over ? Theme.pink : Theme.muted)
                        .padding(.top, 14)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(spacing: 6) {
                        Rectangle().fill(Theme.muted.opacity(0.3)).frame(height: 1)
                        Text(s.status)
                            .font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.text)
                            .lineLimit(1).minimumScaleFactor(0.8)
                    }
                    .padding(.horizontal, 4)
                }
            } compactLeading: {
                SKIRow(letters: s.p1Letters, size: 10)
            } compactTrailing: {
                SKIRow(letters: s.p2Letters, size: 10)
            } minimal: {
                Text("SKI").font(.system(size: 10, weight: .heavy)).foregroundStyle(Theme.pink)
            }
        }
    }
}

/// S·K·I tiles; the first `letters` are lit (pink), like the in-app scoreboard.
struct SKIRow: View {
    let letters: Int
    var size: CGFloat = 14
    var body: some View {
        HStack(spacing: size * 0.25) {
            ForEach(Array("SKI".enumerated()), id: \.offset) { i, ch in
                Text(String(ch))
                    .font(.system(size: size, weight: .heavy))
                    .foregroundStyle(i < letters ? Color.white : Theme.muted)
                    .frame(width: size * 1.5, height: size * 1.5)
                    .background(i < letters ? Theme.pink : Theme.surface,
                                in: RoundedRectangle(cornerRadius: size * 0.3))
            }
        }
    }
}

struct PlayerColumn: View {
    let name: String
    let letters: Int
    let setting: Bool
    var body: some View {
        VStack(spacing: 4) {
            Text(name).font(.system(size: 13, weight: .bold)).foregroundStyle(Theme.text).lineLimit(1)
            SKIRow(letters: letters, size: 12)
            Text(setting ? "SETTER" : " ").font(.system(size: 9, weight: .heavy)).foregroundStyle(Theme.teal)
        }
    }
}

struct DuelLockScreenView: View {
    let attrs: DuelActivityAttributes
    let state: DuelActivityAttributes.ContentState
    var body: some View {
        VStack(spacing: 10) {
            HStack {
                Text(state.over ? "DUEL OVER" : "LIVE DUEL")
                    .font(.system(size: 11, weight: .heavy)).tracking(0.8)
                    .foregroundStyle(state.over ? Theme.muted : Theme.pink)
                Spacer()
                Text("SLOPE BATTLES").font(.system(size: 10, weight: .heavy)).foregroundStyle(Theme.muted)
            }
            HStack {
                PlayerColumn(name: attrs.p1Name, letters: state.p1Letters, setting: state.setterIsP1 && !state.over)
                Spacer()
                Text("VS").font(.system(size: 14, weight: .heavy)).foregroundStyle(Theme.muted)
                Spacer()
                PlayerColumn(name: attrs.p2Name, letters: state.p2Letters, setting: !state.setterIsP1 && !state.over)
            }
            Text(state.status)
                .font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.text).lineLimit(1)
        }
    }
}
