import Foundation
import Capacitor
import WidgetKit
#if canImport(ActivityKit)
import ActivityKit
#endif

/// JS: Capacitor.Plugins.WidgetBridge.setSnapshot({ json }) / .syncDuel({ json })
/// Emits "liveActivityToken" { gameId, token } when a duel's Live Activity gets
/// an APNs push token, so the server can keep it updated while the phone is locked.
/// Payloads arrive as JSON strings so the Swift side decodes them with the
/// same Codable types the widget extension reads.
@objc(WidgetBridgePlugin)
public class WidgetBridgePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "WidgetBridgePlugin"
    public let jsName = "WidgetBridge"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setSnapshot", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "syncDuel", returnType: CAPPluginReturnPromise)
    ]

    @objc func setSnapshot(_ call: CAPPluginCall) {
        guard let data = call.getString("json")?.data(using: .utf8) else {
            call.reject("missing json")
            return
        }
        WidgetStore.saveRaw(data)
        WidgetCenter.shared.reloadAllTimelines()
        call.resolve()
    }

    /// json is the live duel, or absent/empty to end any running Live Activity.
    @objc func syncDuel(_ call: CAPPluginCall) {
        #if canImport(ActivityKit)
        if #available(iOS 16.2, *) {
            let json = call.getString("json")
            Task {
                await DuelActivityController.sync(json) { [weak self] gameId, token in
                    self?.notifyListeners("liveActivityToken", data: ["gameId": gameId, "token": token])
                }
                call.resolve()
            }
            return
        }
        #endif
        call.resolve()
    }
}

#if canImport(ActivityKit)
@available(iOS 16.2, *)
enum DuelActivityController {
    static func sync(_ json: String?, onToken: @escaping (String, String) -> Void) async {
        let payload = json
            .flatMap { $0.data(using: .utf8) }
            .flatMap { try? JSONDecoder().decode(DuelPayload.self, from: $0) }
        let running = Activity<DuelActivityAttributes>.activities

        guard let p = payload else {
            for a in running { await a.end(nil, dismissalPolicy: .immediate) }
            return
        }
        for a in running where a.attributes.gameId != p.gameId {
            await a.end(nil, dismissalPolicy: .immediate)
        }
        let content = ActivityContent(state: p.state, staleDate: nil)
        if let a = running.first(where: { $0.attributes.gameId == p.gameId }) {
            if p.state.over {
                await a.end(content, dismissalPolicy: .after(.now + 15 * 60))
            } else {
                await a.update(content)
            }
        } else if !p.state.over, ActivityAuthorizationInfo().areActivitiesEnabled {
            let attrs = DuelActivityAttributes(gameId: p.gameId, p1Name: p.p1Name, p2Name: p.p2Name)
            if let activity = try? Activity.request(attributes: attrs, content: content, pushType: .token) {
                Task {
                    for await data in activity.pushTokenUpdates {
                        onToken(p.gameId, data.map { String(format: "%02x", $0) }.joined())
                    }
                }
            } else {
                // No push token available (APNs not set up / entitlement missing):
                // still show the activity; it just updates only while the app runs.
                _ = try? Activity.request(attributes: attrs, content: content, pushType: nil)
            }
        }
    }
}
#endif
