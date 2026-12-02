// Registers SYNC LIFE's local Capacitor plugins (Capacitor 8 local-plugin pattern).
// In Xcode: add this file and VisionTextRecognitionPlugin.swift to the App target,
// then set Main.storyboard's Bridge View Controller class to SyncLifeBridgeViewController
// (module: App). UNVERIFIED: written without Xcode.
import Capacitor
import UIKit

class SyncLifeBridgeViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(VisionTextRecognitionPlugin())
    }
}
