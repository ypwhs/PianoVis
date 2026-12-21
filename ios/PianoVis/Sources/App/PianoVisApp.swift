import SwiftUI
import UIKit

final class AppDelegate: NSObject, UIApplicationDelegate {
    static var orientationLock: UIInterfaceOrientationMask = UIDevice.current.userInterfaceIdiom == .pad ? .all : .allButUpsideDown

    func application(
        _ application: UIApplication,
        supportedInterfaceOrientationsFor window: UIWindow?
    ) -> UIInterfaceOrientationMask {
        AppDelegate.orientationLock
    }
}

@main
struct PianoVisApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @StateObject private var appVM = AppViewModel()

    var body: some Scene {
        WindowGroup {
            Group {
                if let song = appVM.selectedSong {
                    VisualizerView(
                        song: song,
                        appVM: appVM,
                        initialSeekBeat: appVM.pendingSeekBeat
                    ) {
                        appVM.closeVisualizer()
                    }
                    .transition(.opacity.combined(with: .scale(scale: 0.99)))
                } else {
                    HomeView(appVM: appVM)
                        .transition(.opacity)
                }
            }
            .environment(\.pianoTheme, appVM.theme)
            .preferredColorScheme(appVM.theme.colorScheme)
            .animation(.easeInOut(duration: 0.24), value: appVM.selectedSong?.id)
            .onAppear {
                appVM.handleLaunchArguments()
            }
        }
    }
}
