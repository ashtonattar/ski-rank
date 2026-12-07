import WidgetKit
import SwiftUI

@main
struct SlopeBattlesWidgetBundle: WidgetBundle {
    var body: some Widget {
        RatingWidget()
        RankWidget()
        DuelLiveActivity()
    }
}
