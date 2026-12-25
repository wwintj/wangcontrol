import UIKit
import WebKit
import Capacitor

@objc(WangControlViewController)
class WangControlViewController: CAPBridgeViewController {

    private let darkBgColor = UIColor(red: 11.0 / 255.0, green: 17.0 / 255.0, blue: 32.0 / 255.0, alpha: 1.0)
    var activeOrientationMask: UIInterfaceOrientationMask =
        UIDevice.current.userInterfaceIdiom == .pad ? .all : .allButUpsideDown
    var isImmersiveHidden: Bool = false

    override open func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(WangControlNativePlugin())
    }

    override open func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = darkBgColor
        statusBarStyle = .lightContent
        isStatusBarVisible = true

        if let wv = webView {
            wv.isOpaque = false
            wv.backgroundColor = darkBgColor
            wv.allowsBackForwardNavigationGestures = false
            wv.scrollView.backgroundColor = darkBgColor
            wv.scrollView.bounces = false
            wv.scrollView.alwaysBounceVertical = false
            wv.scrollView.alwaysBounceHorizontal = false
            wv.scrollView.isScrollEnabled = false
            wv.scrollView.contentInsetAdjustmentBehavior = .never
        }
    }

    override open var prefersStatusBarHidden: Bool {
        return isImmersiveHidden
    }

    override open var preferredStatusBarStyle: UIStatusBarStyle {
        return .lightContent
    }

    override open var prefersHomeIndicatorAutoHidden: Bool {
        return isImmersiveHidden
    }

    override open var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        return activeOrientationMask
    }

    func applyImmersive(_ hidden: Bool) {
        isImmersiveHidden = hidden
        isStatusBarVisible = !hidden
        UIView.animate(withDuration: 0.18) {
            self.setNeedsStatusBarAppearanceUpdate()
            self.setNeedsUpdateOfHomeIndicatorAutoHidden()
        }
    }

    func applyOrientation(mode: String, immersive: Bool?) {
        let lower = mode.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        switch lower {
        case "landscape":
            activeOrientationMask = .landscape
        case "portrait":
            activeOrientationMask = .portrait
        default:
            activeOrientationMask = UIDevice.current.userInterfaceIdiom == .pad ? .all : .allButUpsideDown
        }

        if let imm = immersive {
            applyImmersive(imm)
        }

        if #available(iOS 16.0, *) {
            setNeedsUpdateOfSupportedInterfaceOrientations()
            if let windowScene = view.window?.windowScene {
                let prefs = UIWindowScene.GeometryPreferences.iOS(interfaceOrientations: activeOrientationMask)
                windowScene.requestGeometryUpdate(prefs) { _ in }
            }
        } else {
            let targetOrient: UIInterfaceOrientation
            if lower == "landscape" {
                targetOrient = .landscapeRight
            } else if lower == "portrait" {
                targetOrient = .portrait
            } else {
                targetOrient = .unknown
            }
            if targetOrient != .unknown {
                UIDevice.current.setValue(targetOrient.rawValue, forKey: "orientation")
            }
            UIViewController.attemptRotationToDeviceOrientation()
        }
    }
}
