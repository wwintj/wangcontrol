import UIKit
import WebKit
import Capacitor

@objc(WangControlViewController)
class WangControlViewController: CAPBridgeViewController {

    private let darkBgColor = UIColor(red: 11.0 / 255.0, green: 17.0 / 255.0, blue: 32.0 / 255.0, alpha: 1.0)
    var activeOrientationMask: UIInterfaceOrientationMask =
        UIDevice.current.userInterfaceIdiom == .pad ? .all : .allButUpsideDown
    var isImmersiveHidden: Bool = false
    private var isKeyboardVisible: Bool = false

    override open func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(WangControlNativePlugin())
    }

    override open func viewDidLoad() {
        super.viewDidLoad()
        edgesForExtendedLayout = .all
        extendedLayoutIncludesOpaqueBars = true
        view.backgroundColor = darkBgColor
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        statusBarStyle = .lightContent
        isStatusBarVisible = true

        configureLockedWebView()

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleKeyboardWillShow),
            name: UIResponder.keyboardWillShowNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleKeyboardDidHide),
            name: UIResponder.keyboardDidHideNotification,
            object: nil
        )
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    private func configureLockedWebView() {
        guard let wv = webView else { return }
        wv.isOpaque = false
        wv.backgroundColor = darkBgColor
        wv.allowsBackForwardNavigationGestures = false
        let sv = wv.scrollView
        sv.backgroundColor = darkBgColor
        sv.bounces = false
        sv.alwaysBounceVertical = false
        sv.alwaysBounceHorizontal = false
        sv.isScrollEnabled = false
        sv.showsVerticalScrollIndicator = false
        sv.showsHorizontalScrollIndicator = false
        sv.contentInsetAdjustmentBehavior = .never
        sv.contentInset = .zero
        sv.scrollIndicatorInsets = .zero
        sv.minimumZoomScale = 1.0
        sv.maximumZoomScale = 1.0
        sv.zoomScale = 1.0
        sv.pinchGestureRecognizer?.isEnabled = false
    }

    private func resetWebViewScrollOffset() {
        guard let sv = webView?.scrollView else { return }
        sv.contentInset = .zero
        sv.scrollIndicatorInsets = .zero
        if sv.contentOffset != .zero {
            sv.setContentOffset(.zero, animated: false)
        }
    }

    override open func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        if !isKeyboardVisible {
            resetWebViewScrollOffset()
        }
    }

    @objc private func handleKeyboardWillShow() {
        isKeyboardVisible = true
    }

    @objc private func handleKeyboardDidHide() {
        isKeyboardVisible = false
        DispatchQueue.main.async { [weak self] in
            self?.resetWebViewScrollOffset()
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
