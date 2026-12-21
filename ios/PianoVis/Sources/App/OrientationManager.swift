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
    private var requestedLaunchMode: OrientationMode?

    private init() {
        if let launchMode = Self.parseLaunchOrientationMode() {
            self.mode = launchMode
            self.requestedLaunchMode = launchMode
            AppDelegate.orientationLock = Self.mask(for: launchMode)
        }
    }

    nonisolated static func parseLaunchOrientationMode() -> OrientationMode? {
        let args = ProcessInfo.processInfo.arguments
        var idx = 0
        while idx < args.count {
            if args[idx] == "-demoOrientation", idx + 1 < args.count {
                let raw = args[idx + 1].trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                if raw == "landscape" { return .landscape }
                if raw == "portrait" { return .portrait }
                if raw == "auto" { return .auto }
                idx += 2
                continue
            }
            idx += 1
        }
        return nil
    }

    nonisolated static func mask(for targetMode: OrientationMode, isPad: Bool = false) -> UIInterfaceOrientationMask {
        switch targetMode {
        case .auto:
            return isPad ? .all : .allButUpsideDown
        case .landscape:
            return .landscape
        case .portrait:
            return isPad ? [.portrait, .portraitUpsideDown] : .portrait
        }
    }

    var supportedMask: UIInterfaceOrientationMask {
        let isPad = UIDevice.current.userInterfaceIdiom == .pad
        return Self.mask(for: mode, isPad: isPad)
    }

    func setMode(_ newMode: OrientationMode) {
        mode = newMode
        let targetMask = supportedMask
        AppDelegate.orientationLock = targetMask
        applyGeometryUpdate(targetMode: newMode, supportedMask: targetMask)
    }

    func applyDemoOrientation(_ demoMode: OrientationMode) {
        requestedLaunchMode = demoMode
        setMode(demoMode)
        Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 200_000_000)
            self?.reapplyGeometryIfNeeded()
            try? await Task.sleep(nanoseconds: 550_000_000)
            self?.reapplyGeometryIfNeeded()
        }
    }

    func reapplyGeometryIfNeeded() {
        guard let targetMode = requestedLaunchMode else { return }
        if mode != targetMode {
            mode = targetMode
        }
        let targetMask = supportedMask
        AppDelegate.orientationLock = targetMask
        applyGeometryUpdate(targetMode: targetMode, supportedMask: targetMask)
    }

    private func applyGeometryUpdate(
        targetMode: OrientationMode,
        supportedMask: UIInterfaceOrientationMask
    ) {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        for scene in scenes {
            for window in scene.windows {
                window.rootViewController?.setNeedsUpdateOfSupportedInterfaceOrientations()
            }
            if #available(iOS 16.0, *) {
                let requestMask: UIInterfaceOrientationMask
                switch targetMode {
                case .landscape:
                    let current = scene.interfaceOrientation
                    if current == .landscapeLeft || current == .landscapeRight {
                        requestMask = .landscape
                    } else {
                        requestMask = .landscapeRight
                    }
                case .portrait:
                    requestMask = .portrait
                case .auto:
                    requestMask = supportedMask
                }
                let preferences = UIWindowScene.GeometryPreferences.iOS(interfaceOrientations: requestMask)
                scene.requestGeometryUpdate(preferences) { _ in }
            }
        }
    }

    func cycleMode() {
        requestedLaunchMode = nil
        setMode(mode.next)
    }

    func toggleLandscapeLock() {
        requestedLaunchMode = nil
        if mode == .landscape {
            setMode(.auto)
        } else {
            setMode(.landscape)
        }
    }
}
