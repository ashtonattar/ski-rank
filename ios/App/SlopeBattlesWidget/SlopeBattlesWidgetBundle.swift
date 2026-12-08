import WidgetKit
import SwiftUI

@main
struct SlopeBattlesWidgetBundle: WidgetBundle {
    var body: some Widget {
        TierGlowWidget()
        ScoreboardWidget()
        RatingWidget()
        RankWidget()
        DuelLiveActivity()
    }
}
