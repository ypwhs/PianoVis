import SwiftUI
import UIKit

enum OrientationMode: String, CaseIterable {
    case auto
    case landscape
    case portrait

    var next: OrientationMode {
        switch self {
        case .auto: return .landscape
        case .landscape: return .portrait
        case .portrait: return .auto
        }
    }

    var systemImage: String {
        switch self {
        case .auto: return "rectangle.landscape.rotate"
        case .landscape: return "lock.rotation"
        case .portrait: return "iphone"
        }
    }

    func label(isEnglish: Bool) -> String {
        switch self {
        case .auto: return isEnglish ? "Auto" : "自动"
        case .landscape: return isEnglish ? "Landscape" : "横屏"
        case .portrait: return isEnglish ? "Portrait" : "竖屏"
        }
    }
}

@MainActor
final class OrientationManager: ObservableObject {
    static let shared = OrientationManager()

    @Published private(set) var mode: OrientationMode = .auto

    private init() {}

    var supportedMask: UIInterfaceOrientationMask {
        let isPad = UIDevice.current.userInterfaceIdiom == .pad
        switch mode {
        case .auto:
            return isPad ? .all : .allButUpsideDown
        case .landscape:
            return .landscape
        case .portrait:
            return isPad ? [.portrait, .portraitUpsideDown] : .portrait
        }
    }

    func setMode(_ newMode: OrientationMode) {
        mode = newMode
        let targetMask = supportedMask

        AppDelegate.orientationLock = targetMask

        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        for scene in scenes {
            for window in scene.windows {
                window.rootViewController?.setNeedsUpdateOfSupportedInterfaceOrientations()
            }
            if #available(iOS 16.0, *) {
                let preferences = UIWindowScene.GeometryPreferences.iOS(interfaceOrientations: targetMask)
                scene.requestGeometryUpdate(preferences) { _ in }
            }
        }
    }

    func cycleMode() {
        setMode(mode.next)
    }

    func toggleLandscapeLock() {
        if mode == .landscape {
            setMode(.auto)
        } else {
            setMode(.landscape)
        }
    }
}
