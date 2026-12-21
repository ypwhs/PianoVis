import SwiftUI

enum ViewportLayoutClass: String, Equatable, Sendable {
    case compactPortrait
    case compactLandscape
    case duoUnfolded
    case regularWide
}

struct AdaptiveLayoutMetrics: Equatable {
    let size: CGSize
    let horizontalSizeClass: UserInterfaceSizeClass?
    let verticalSizeClass: UserInterfaceSizeClass?
    let layoutClass: ViewportLayoutClass

    init(
        size: CGSize,
        horizontalSizeClass: UserInterfaceSizeClass? = nil,
        verticalSizeClass: UserInterfaceSizeClass? = nil
    ) {
        self.size = size
        self.horizontalSizeClass = horizontalSizeClass
        self.verticalSizeClass = verticalSizeClass
        self.layoutClass = Self.classify(size: size)
    }

    static func classify(size: CGSize) -> ViewportLayoutClass {
        let width = max(1, size.width)
        let height = max(1, size.height)
        let shortSide = min(width, height)
        let longSide = max(width, height)

        if longSide >= 1150 && shortSide >= 650 {
            return .regularWide
        }
        if shortSide >= 560 && longSide < 1150 {
            return .duoUnfolded
        }
        if height < 520 && width > height {
            return .compactLandscape
        }
        if width < 560 && height >= width {
            return .compactPortrait
        }
        if width > height {
            return shortSide >= 520 ? .duoUnfolded : .compactLandscape
        }
        return .compactPortrait
    }

    var isCompactHeight: Bool {
        layoutClass == .compactLandscape || size.height < 520
    }

    var isCompactWidth: Bool {
        layoutClass == .compactPortrait || size.width < 560
    }

    var isWide: Bool {
        layoutClass == .regularWide
    }

    var isDuoUnfolded: Bool {
        layoutClass == .duoUnfolded
    }

    // MARK: - Split-Screen Sheet Pane Metrics

    var sheetPaneFraction: CGFloat {
        switch layoutClass {
        case .compactPortrait:
            return 0.43
        case .compactLandscape:
            return 0.44
        case .duoUnfolded:
            return 0.45
        case .regularWide:
            return 0.46
        }
    }

    var sheetPaneMinHeight: CGFloat {
        switch layoutClass {
        case .compactPortrait:
            return 210
        case .compactLandscape:
            return 150
        case .duoUnfolded:
            return 220
        case .regularWide:
            return 250
        }
    }

    var sheetPaneMaxHeight: CGFloat {
        switch layoutClass {
        case .compactPortrait:
            return 350
        case .compactLandscape:
            return 220
        case .duoUnfolded:
            return 370
        case .regularWide:
            return 396
        }
    }

    func sheetPaneHeight(forStageHeight stageHeight: CGFloat) -> CGFloat {
        let safeStage = max(120, stageHeight)
        let preferred = safeStage * sheetPaneFraction
        let dynamicMax = min(sheetPaneMaxHeight, safeStage * 0.50)
        let dynamicMin = min(sheetPaneMinHeight, dynamicMax)
        return min(max(preferred, dynamicMin), dynamicMax)
    }

    // MARK: - Home Catalog Grid Metrics

    var homeColumnCount: Int {
        switch layoutClass {
        case .compactPortrait:
            return 1
        case .compactLandscape:
            return 2
        case .duoUnfolded:
            return 2
        case .regularWide:
            return size.width >= 1020 ? 3 : 2
        }
    }

    var homeHorizontalPadding: CGFloat {
        switch layoutClass {
        case .compactPortrait:
            return 16
        case .compactLandscape:
            return 20
        case .duoUnfolded:
            return 22
        case .regularWide:
            return 28
        }
    }

    var homeGridSpacing: CGFloat {
        switch layoutClass {
        case .compactPortrait:
            return 14
        case .compactLandscape:
            return 14
        case .duoUnfolded:
            return 16
        case .regularWide:
            return 18
        }
    }

    var homeCoverHeight: CGFloat {
        switch layoutClass {
        case .compactPortrait:
            return 112
        case .compactLandscape:
            return 104
        case .duoUnfolded:
            return 114
        case .regularWide:
            return 120
        }
    }

    var homeMaxContentWidth: CGFloat? {
        layoutClass == .regularWide ? 1320 : nil
    }

    // MARK: - Concert HUD & ControlBar Metrics

    var isHudSingleRow: Bool {
        switch layoutClass {
        case .compactPortrait:
            return false
        case .compactLandscape:
            return size.width >= 680
        case .duoUnfolded:
            return size.width >= 680
        case .regularWide:
            return true
        }
    }

    var showBackButtonLabel: Bool {
        layoutClass == .regularWide && size.width >= 1150
    }

    var showInfoButtonLabel: Bool {
        layoutClass == .regularWide && size.width >= 1220
    }

    var hudHorizontalPadding: CGFloat {
        switch layoutClass {
        case .compactPortrait:
            return 10
        case .compactLandscape:
            return 12
        case .duoUnfolded:
            return 14
        case .regularWide:
            return 18
        }
    }

    var hudVerticalPadding: CGFloat {
        switch layoutClass {
        case .compactPortrait:
            return 6
        case .compactLandscape:
            return 5
        case .duoUnfolded:
            return 8
        case .regularWide:
            return 10
        }
    }

    var showDockPedalInline: Bool {
        switch layoutClass {
        case .duoUnfolded, .regularWide:
            return true
        case .compactPortrait, .compactLandscape:
            return false
        }
    }

    var controlBarHorizontalPadding: CGFloat {
        switch layoutClass {
        case .compactPortrait:
            return 10
        case .compactLandscape:
            return 12
        case .duoUnfolded:
            return 14
        case .regularWide:
            return 18
        }
    }

    var controlBarVerticalPadding: CGFloat {
        switch layoutClass {
        case .compactPortrait:
            return 8
        case .compactLandscape:
            return 6
        case .duoUnfolded:
            return 9
        case .regularWide:
            return 10
        }
    }

    var waveformHeight: CGFloat {
        switch layoutClass {
        case .compactLandscape:
            return 26
        case .compactPortrait:
            return 30
        case .duoUnfolded, .regularWide:
            return 32
        }
    }

    var stageOverlayUsesSeparateRows: Bool {
        size.width < 680
    }
}
