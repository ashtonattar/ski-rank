import Capacitor

/// Main.storyboard's root view controller. Exists only to register the app's
/// local Capacitor plugins, which (unlike npm plugins) aren't auto-discovered.
class SlopeBattlesBridgeViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(WidgetBridgePlugin())
    }
}
