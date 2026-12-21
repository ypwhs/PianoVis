import Foundation
import SceneKit
import SwiftUI
import UIKit
import os
import simd

/// 60/120fps native SceneKit + Metal 3D grand piano stage hosting the 88-key grand piano,
/// chamfered glass waterfall cascade, 25-bone crystal translucent hands, concert lighting,
/// exact 38° vFov camera + portrait closed-form Z shift, dark/light theme sync, and
/// multi-touch key free play / glissando + 360° orbit + 2-finger pan/pinch + double-tap reset.
struct PianoStage3DView: UIViewRepresentable {
    let song: SongDefinition
    @ObservedObject var engine: PlaybackEngine
    let settings: VisualizerSettings
    let manualActiveNotes: Set<Int>
    let manualPedal: Bool
    let onManualNoteOn: (Int, Double) -> Void
    let onManualNoteOff: (Int) -> Void
    var onFpsUpdate: ((Int) -> Void)? = nil
    var isDarkTheme: Bool = true
    var cameraResetNonce: Int = 0
    var onCameraAdjusted: ((Bool) -> Void)? = nil

    func makeCoordinator() -> StageCoordinator {
        StageCoordinator(
            song: song,
            engine: engine,
            settings: settings,
            manualActiveNotes: manualActiveNotes,
            manualPedal: manualPedal,
            onManualNoteOn: onManualNoteOn,
            onManualNoteOff: onManualNoteOff,
            onFpsUpdate: onFpsUpdate,
            isDarkTheme: isDarkTheme,
            cameraResetNonce: cameraResetNonce,
            onCameraAdjusted: onCameraAdjusted
        )
    }

    func makeUIView(context: Context) -> InteractivePianoSCNView {
        let options: [String: Any] = [
            SCNView.Option.preferredRenderingAPI.rawValue: SCNRenderingAPI.metal.rawValue,
        ]
        let view = InteractivePianoSCNView(frame: .zero, options: options)
        view.backgroundColor = isDarkTheme
            ? UIColor(red: 9.0 / 255.0, green: 12.0 / 255.0, blue: 20.0 / 255.0, alpha: 1.0)
            : UIColor(red: 230.0 / 255.0, green: 234.0 / 255.0, blue: 242.0 / 255.0, alpha: 1.0)
        view.antialiasingMode = .multisampling2X
        view.isMultipleTouchEnabled = true
        view.autoenablesDefaultLighting = false
        view.allowsCameraControl = false
        view.rendersContinuously = true
        view.isPlaying = true
        view.preferredFramesPerSecond = 120
        view.scene = context.coordinator.scene
        view.pointOfView = context.coordinator.cameraNode
        view.delegate = context.coordinator

        view.onKeyTouchDown = { midi, velocity in
            context.coordinator.handleKeyTouchDown(midi: midi, velocity: velocity)
        }
        view.onKeyTouchUp = { midi in
            context.coordinator.handleKeyTouchUp(midi: midi)
        }
        view.onCameraOrbitDrag = { dx, dy in
            context.coordinator.applyUserOrbitDelta(dx: dx, dy: dy)
        }
        view.onCameraTwoFingerGesture = { scaleDelta, panDx, panDy in
            context.coordinator.applyUserTwoFingerDelta(scale: scaleDelta, panDx: panDx, panDy: panDy)
        }
        view.onCameraGestureActiveChanged = { active in
            context.coordinator.setUserCameraGestureActive(active)
        }
        view.onCameraReset = {
            context.coordinator.resetUserCamera()
        }
        view.onViewportSizeChanged = { size in
            context.coordinator.updateViewportSize(size)
        }

        context.coordinator.attachView(view)
        return view
    }

    func updateUIView(_ uiView: InteractivePianoSCNView, context: Context) {
        context.coordinator.updateFromSwiftUI(
            song: song,
            engine: engine,
            settings: settings,
            manualActiveNotes: manualActiveNotes,
            manualPedal: manualPedal,
            onManualNoteOn: onManualNoteOn,
            onManualNoteOff: onManualNoteOff,
            onFpsUpdate: onFpsUpdate,
            isDarkTheme: isDarkTheme,
            cameraResetNonce: cameraResetNonce,
            onCameraAdjusted: onCameraAdjusted
        )
    }

    static func dismantleUIView(_ uiView: InteractivePianoSCNView, coordinator: StageCoordinator) {
        uiView.delegate = nil
        uiView.isPlaying = false
        uiView.rendersContinuously = false
        coordinator.detachView()
    }
}

// MARK: - Multi-Touch Interactive Metal SCNView

final class InteractivePianoSCNView: SCNView {
    var onKeyTouchDown: ((Int, Double) -> Void)?
    var onKeyTouchUp: ((Int) -> Void)?
    var onCameraOrbitDrag: ((CGFloat, CGFloat) -> Void)?
    var onCameraTwoFingerGesture: ((CGFloat, CGFloat, CGFloat) -> Void)?
    var onCameraGestureActiveChanged: ((Bool) -> Void)?
    var onCameraReset: (() -> Void)?
    var onViewportSizeChanged: ((CGSize) -> Void)?

    private var lastReportedBoundsSize: CGSize = .zero
    private var activeKeyTouches: [ObjectIdentifier: Int] = [:]
    private var cameraTouches: [ObjectIdentifier: CGPoint] = [:]
    private var orbitTouchId: ObjectIdentifier?
    private var lastOrbitPoint: CGPoint = .zero
    private var twoFingerGestureActive: Bool = false
    private var lastPinchDistance: CGFloat = 0
    private var lastPinchMidpoint: CGPoint = .zero
    private var lastEmptyTapTime: TimeInterval = 0
    private var lastEmptyTapPoint: CGPoint = .zero

    override func layoutSubviews() {
        super.layoutSubviews()
        let size = bounds.size
        if size.width > 10 && size.height > 10 && size != lastReportedBoundsSize {
            lastReportedBoundsSize = size
            onViewportSizeChanged?(size)
        }
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        for touch in touches {
            let tid = ObjectIdentifier(touch)
            let point = touch.location(in: self)

            // If already in a 2-finger camera gesture, absorb extra touches into camera gesture
            if twoFingerGestureActive {
                cameraTouches[tid] = point
                if cameraTouches.count == 2 {
                    initPinchState()
                }
                continue
            }

            // If 1 camera touch is already active and a 2nd finger lands anywhere, promote to 2-finger pan + pinch
            if !cameraTouches.isEmpty {
                cameraTouches[tid] = point
                cancelActiveKeyTouches()
                orbitTouchId = nil
                twoFingerGestureActive = true
                onCameraGestureActiveChanged?(true)
                if cameraTouches.count == 2 {
                    initPinchState()
                }
                continue
            }

            // Single or multi-finger touch on piano keys plays notes & glissando normally
            if let hit = hitTestKey(at: point) {
                activeKeyTouches[tid] = hit.midi
                onKeyTouchDown?(hit.midi, hit.velocity)
                continue
            }

            // Touch on empty stage space starts 1-finger 360° orbit (or double-tap reset)
            if activeKeyTouches.isEmpty {
                cameraTouches[tid] = point
                let now = CACurrentMediaTime()
                let distFromLastTap = hypot(point.x - lastEmptyTapPoint.x, point.y - lastEmptyTapPoint.y)
                if now - lastEmptyTapTime < 0.32 && distFromLastTap < 44.0 {
                    onCameraReset?()
                    lastEmptyTapTime = 0
                } else {
                    lastEmptyTapTime = now
                    lastEmptyTapPoint = point
                }
                orbitTouchId = tid
                lastOrbitPoint = point
                onCameraGestureActiveChanged?(true)
            }
        }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        var twoFingerMoved = false
        for touch in touches {
            let tid = ObjectIdentifier(touch)
            let point = touch.location(in: self)

            if let prevMidi = activeKeyTouches[tid] {
                if let hit = hitTestKey(at: point) {
                    if hit.midi != prevMidi {
                        onKeyTouchUp?(prevMidi)
                        activeKeyTouches[tid] = hit.midi
                        onKeyTouchDown?(hit.midi, hit.velocity)
                    }
                } else {
                    activeKeyTouches.removeValue(forKey: tid)
                    onKeyTouchUp?(prevMidi)
                }
            } else if cameraTouches[tid] != nil {
                cameraTouches[tid] = point
                if cameraTouches.count >= 2 {
                    twoFingerMoved = true
                } else if !twoFingerGestureActive && orbitTouchId == tid {
                    let dx = point.x - lastOrbitPoint.x
                    let dy = point.y - lastOrbitPoint.y
                    lastOrbitPoint = point
                    if abs(dx) > 0.15 || abs(dy) > 0.15 {
                        onCameraOrbitDrag?(dx, dy)
                    }
                }
            }
        }

        if twoFingerMoved && cameraTouches.count >= 2 {
            let pts = Array(cameraTouches.values)
            let a = pts[0]
            let b = pts[1]
            let dist = max(1.0, hypot(b.x - a.x, b.y - a.y))
            let mid = CGPoint(x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5)
            if lastPinchDistance > 4.0 {
                let ratio = lastPinchDistance / dist
                let panDx = mid.x - lastPinchMidpoint.x
                let panDy = mid.y - lastPinchMidpoint.y
                onCameraTwoFingerGesture?(ratio, panDx, panDy)
            }
            lastPinchDistance = dist
            lastPinchMidpoint = mid
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        releaseTouches(touches)
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        releaseTouches(touches)
    }

    private func cancelActiveKeyTouches() {
        for midi in activeKeyTouches.values {
            onKeyTouchUp?(midi)
        }
        activeKeyTouches.removeAll(keepingCapacity: true)
    }

    private func releaseTouches(_ touches: Set<UITouch>) {
        for touch in touches {
            let tid = ObjectIdentifier(touch)
            if let midi = activeKeyTouches.removeValue(forKey: tid) {
                onKeyTouchUp?(midi)
            }
            if orbitTouchId == tid {
                orbitTouchId = nil
            }
            cameraTouches.removeValue(forKey: tid)
        }
        if cameraTouches.count < 2 {
            lastPinchDistance = 0
        } else if cameraTouches.count == 2 {
            initPinchState()
        }
        if cameraTouches.isEmpty {
            twoFingerGestureActive = false
            onCameraGestureActiveChanged?(false)
        }
    }

    private func initPinchState() {
        let pts = Array(cameraTouches.values)
        guard pts.count >= 2 else { return }
        lastPinchDistance = max(1.0, hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y))
        lastPinchMidpoint = CGPoint(x: (pts[0].x + pts[1].x) * 0.5, y: (pts[0].y + pts[1].y) * 0.5)
    }

    private func hitTestKey(at point: CGPoint) -> (midi: Int, velocity: Double)? {
        let options: [SCNHitTestOption: Any] = [
            .searchMode: SCNHitTestSearchMode.closest.rawValue,
            .categoryBitMask: PianoStageMetrics.keyHitCategoryBitMask,
            .ignoreHiddenNodes: true,
        ]
        var results = hitTest(point, options: options)

        if results.isEmpty {
            let leftResults = hitTest(CGPoint(x: point.x - 4, y: point.y), options: options)
            if !leftResults.isEmpty {
                let rightResults = hitTest(CGPoint(x: point.x + 4, y: point.y), options: options)
                if !rightResults.isEmpty {
                    results = leftResults
                }
            }
        }

        guard let hit = results.first, let midi = PianoKeyboard3DNode.midiPitch(from: hit) else {
            return nil
        }

        let zNorm = Double(max(
            0,
            min(1, (hit.worldCoordinates.z - PianoStageMetrics.keyBackZ) / (PianoStageMetrics.keyFrontZ - PianoStageMetrics.keyBackZ))
        ))
        let velocity = 0.48 + zNorm * 0.44
        return (midi, velocity)
    }
}

// MARK: - SceneKit Coordinator & 60/120fps Render Loop

final class StageCoordinator: NSObject, SCNSceneRendererDelegate {
    private static let userZoomMin: Float = 0.52
    private static let userZoomMax: Float = 1.65
    private static let userPanXLimit: Float = PianoStageMetrics.keyboardTotalWidth * 0.45
    private static let userPanZLimit: Float = 6.0
    private static let cameraPitchMin: Float = 0.06
    private static let cameraPitchMax: Float = 1.54
    private static let cameraDistMin: Float = 2.6
    private static let cameraDistMax: Float = 26.0
    private static let unifiedVerticalFovDeg: Float = 38.0

    let scene = SCNScene()
    let cameraNode = SCNNode()

    private let keyboardNode = PianoKeyboard3DNode()
    private let waterfallNode = WaterfallNotes3DNode()
    private let handsNode = TranslucentHands3DNode()
    private let ambientLightNode = SCNNode()
    private let keyLightNode = SCNNode()
    private let rimLightNode = SCNNode()

    private weak var scnView: InteractivePianoSCNView?
    private weak var engine: PlaybackEngine?
    private var syncDisplayLink: CADisplayLink?

    private let stateLock = OSAllocatedUnfairLock(initialState: StageSyncState())

    private struct StageSyncState {
        var song: SongDefinition?
        var settings: VisualizerSettings?
        var manualActiveNotes: Set<Int> = []
        var manualPedal: Bool = false
        var isDarkTheme: Bool = true
        var viewportSize: CGSize = CGSize(width: 390, height: 844)
        var viewportChangedCount: Int = 0
        var targetUserZoom: Float = 1.0
        var targetUserPanX: Float = 0.0
        var targetUserPanZ: Float = 0.0
        var targetUserYawDelta: Float = 0.0
        var targetUserPitchDelta: Float = 0.0
        var userGestureActive: Bool = false
        var baseYawHint: Float = 0.0
        var basePitchHint: Float = 0.85
        var resetRequested: Bool = false
        // Live playback snapshot mirrored from engine.liveState on main thread
        var currentBeat: Double = 0
        var isPlaying: Bool = false
        var activeNotes: [NoteEvent] = []
        var allNotes: [NoteEvent] = []
        var pedalActive: Bool = false
    }

    private var onManualNoteOn: (Int, Double) -> Void
    private var onManualNoteOff: (Int) -> Void
    private var onFpsUpdate: ((Int) -> Void)?
    private var onCameraAdjusted: ((Bool) -> Void)?
    private var lastCameraResetNonce: Int
    private var lastReportedAdjusted: Bool = false

    // Render-thread state
    private var lastRenderTime: TimeInterval = 0
    private var elapsedPlayTime: Float = 0
    private var lastSongId: String = ""
    private var lastMode: VisualMode?
    private var lastCameraPreset: CameraPreset?
    private var lastAppliedThemeDark: Bool?
    private var lastAppliedViewportCount: Int = -1
    private var songCenterX: Float = -0.3
    private var songSpanWidth: Float = 7.2
    private var keyLightBaseIntensity: CGFloat = 820.0

    private var currentUserZoom: Float = 1.0
    private var currentUserPanX: Float = 0.0
    private var currentUserPanZ: Float = 0.0
    private var currentUserYawDelta: Float = 0.0
    private var currentUserPitchDelta: Float = 0.0

    private var currentCamPos = SIMD3<Float>(-0.3, 10.1, 4.1)
    private var currentLookAt = SIMD3<Float>(-0.3, 0.3, -1.75)
    private var cameraInitialized: Bool = false

    // Throttled FPS tracker
    private var fpsWindowStart: TimeInterval = 0
    private var fpsFrameCount: Int = 0
    private var lastReportedFps: Int = -1

    init(
        song: SongDefinition,
        engine: PlaybackEngine,
        settings: VisualizerSettings,
        manualActiveNotes: Set<Int>,
        manualPedal: Bool,
        onManualNoteOn: @escaping (Int, Double) -> Void,
        onManualNoteOff: @escaping (Int) -> Void,
        onFpsUpdate: ((Int) -> Void)?,
        isDarkTheme: Bool,
        cameraResetNonce: Int,
        onCameraAdjusted: ((Bool) -> Void)?
    ) {
        self.engine = engine
        self.onManualNoteOn = onManualNoteOn
        self.onManualNoteOff = onManualNoteOff
        self.onFpsUpdate = onFpsUpdate
        self.onCameraAdjusted = onCameraAdjusted
        self.lastCameraResetNonce = cameraResetNonce
        super.init()

        stateLock.withLock { box in
            box.song = song
            box.settings = settings
            box.manualActiveNotes = manualActiveNotes
            box.manualPedal = manualPedal
            box.isDarkTheme = isDarkTheme
            box.currentBeat = engine.liveState.currentBeat
            box.isPlaying = engine.liveState.isPlaying
            box.activeNotes = engine.liveState.activeNotes
            box.allNotes = engine.liveState.notes.isEmpty ? song.score.notes : engine.liveState.notes
            box.pedalActive = engine.liveState.pedalActive
        }

        setupSceneAndLighting(isDark: isDarkTheme)
        applySongBounds(song: song, settings: settings, snapCamera: true)
    }

    func attachView(_ view: InteractivePianoSCNView) {
        scnView = view
        let size = view.bounds.size
        if size.width > 10 && size.height > 10 {
            stateLock.withLock { box in
                box.viewportSize = size
                box.viewportChangedCount += 1
            }
        }
        startLiveStateSyncLink()
    }

    func detachView() {
        syncDisplayLink?.invalidate()
        syncDisplayLink = nil
        scnView = nil
    }

    func updateViewportSize(_ size: CGSize) {
        stateLock.withLock { box in
            if box.viewportSize != size {
                box.viewportSize = size
                box.viewportChangedCount += 1
            }
        }
    }

    private func startLiveStateSyncLink() {
        syncDisplayLink?.invalidate()
        let link = CADisplayLink(target: self, selector: #selector(handleLiveStateSyncTick))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        link.add(to: .main, forMode: .common)
        syncDisplayLink = link
    }

    @objc private func handleLiveStateSyncTick() {
        guard let live = engine?.liveState else { return }
        stateLock.withLock { box in
            box.currentBeat = live.currentBeat
            box.isPlaying = live.isPlaying
            box.activeNotes = live.activeNotes
            if !live.notes.isEmpty {
                box.allNotes = live.notes
            }
            box.pedalActive = live.pedalActive
        }
    }

    func updateFromSwiftUI(
        song: SongDefinition,
        engine: PlaybackEngine,
        settings: VisualizerSettings,
        manualActiveNotes: Set<Int>,
        manualPedal: Bool,
        onManualNoteOn: @escaping (Int, Double) -> Void,
        onManualNoteOff: @escaping (Int) -> Void,
        onFpsUpdate: ((Int) -> Void)?,
        isDarkTheme: Bool,
        cameraResetNonce: Int,
        onCameraAdjusted: ((Bool) -> Void)?
    ) {
        self.engine = engine
        self.onManualNoteOn = onManualNoteOn
        self.onManualNoteOff = onManualNoteOff
        self.onFpsUpdate = onFpsUpdate
        self.onCameraAdjusted = onCameraAdjusted

        if let view = scnView {
            let bg = isDarkTheme
                ? UIColor(red: 9.0 / 255.0, green: 12.0 / 255.0, blue: 20.0 / 255.0, alpha: 1.0)
                : UIColor(red: 230.0 / 255.0, green: 234.0 / 255.0, blue: 242.0 / 255.0, alpha: 1.0)
            if view.backgroundColor != bg {
                view.backgroundColor = bg
            }
        }

        let triggerReset = cameraResetNonce != lastCameraResetNonce
        lastCameraResetNonce = cameraResetNonce

        let live = engine.liveState
        let currentSize = scnView?.bounds.size ?? .zero
        let presetChanged: Bool = stateLock.withLock { box in
            let didChangePreset = box.settings != nil && box.settings?.cameraPreset != settings.cameraPreset
            box.song = song
            box.settings = settings
            box.manualActiveNotes = manualActiveNotes
            box.manualPedal = manualPedal
            box.isDarkTheme = isDarkTheme
            box.currentBeat = live.currentBeat
            box.isPlaying = live.isPlaying
            box.activeNotes = live.activeNotes
            box.allNotes = live.notes.isEmpty ? song.score.notes : live.notes
            box.pedalActive = live.pedalActive
            if currentSize.width > 10 && currentSize.height > 10 && box.viewportSize != currentSize {
                box.viewportSize = currentSize
                box.viewportChangedCount += 1
            }
            return didChangePreset
        }

        if triggerReset || presetChanged {
            resetUserCamera()
        }
    }

    func handleKeyTouchDown(midi: Int, velocity: Double) {
        onManualNoteOn(midi, velocity)
    }

    func handleKeyTouchUp(midi: Int) {
        onManualNoteOff(midi)
    }

    func setUserCameraGestureActive(_ active: Bool) {
        stateLock.withLock { $0.userGestureActive = active }
    }

    func applyUserOrbitDelta(dx: CGFloat, dy: CGFloat) {
        let adjusted: Bool = stateLock.withLock { box in
            // Unbounded 360-degree horizontal orbit + clamped vertical pitch (matches PianoSceneManager.ts L857-861)
            box.targetUserYawDelta -= Float(dx) * 0.0045
            let minDelta = Self.cameraPitchMin - box.basePitchHint
            let maxDelta = Self.cameraPitchMax - box.basePitchHint
            box.targetUserPitchDelta = max(minDelta, min(maxDelta, box.targetUserPitchDelta + Float(dy) * 0.0034))
            return Self.isCameraAdjusted(box)
        }
        notifyCameraAdjustedIfNeeded(adjusted)
    }

    func applyUserTwoFingerDelta(scale: CGFloat, panDx: CGFloat, panDy: CGFloat) {
        let adjusted: Bool = stateLock.withLock { box in
            box.targetUserZoom = max(Self.userZoomMin, min(Self.userZoomMax, box.targetUserZoom * Float(scale)))
            let panScale: Float = 0.009 * box.targetUserZoom
            let yaw = box.baseYawHint + box.targetUserYawDelta
            let cosY = cos(yaw)
            let sinY = sin(yaw)
            let dx = Float(panDx)
            let dy = Float(panDy)
            let deltaX = (-dx * cosY - dy * sinY) * panScale
            let deltaZ = (dx * sinY - dy * cosY) * panScale
            box.targetUserPanX = max(-Self.userPanXLimit, min(Self.userPanXLimit, box.targetUserPanX + deltaX))
            box.targetUserPanZ = max(-Self.userPanZLimit, min(Self.userPanZLimit, box.targetUserPanZ + deltaZ))
            return Self.isCameraAdjusted(box)
        }
        notifyCameraAdjustedIfNeeded(adjusted)
    }

    func resetUserCamera() {
        let adjusted: Bool = stateLock.withLock { box in
            box.targetUserZoom = 1.0
            box.targetUserPanX = 0.0
            box.targetUserPanZ = 0.0
            box.targetUserYawDelta = 0.0
            box.targetUserPitchDelta = 0.0
            box.resetRequested = true
            return Self.isCameraAdjusted(box)
        }
        notifyCameraAdjustedIfNeeded(adjusted)
    }

    private static func isCameraAdjusted(_ box: StageSyncState) -> Bool {
        abs(box.targetUserZoom - 1.0) > 0.008
            || abs(box.targetUserPanX) > 0.02
            || abs(box.targetUserPanZ) > 0.02
            || abs(box.targetUserPitchDelta) > 0.006
            || abs(box.targetUserYawDelta) > 0.006
    }

    private func notifyCameraAdjustedIfNeeded(_ adjusted: Bool) {
        guard adjusted != lastReportedAdjusted else { return }
        lastReportedAdjusted = adjusted
        let callback = onCameraAdjusted
        if Thread.isMainThread {
            callback?(adjusted)
        } else {
            DispatchQueue.main.async {
                callback?(adjusted)
            }
        }
    }

    // MARK: - Scene & Studio Lighting Rig

    private func setupSceneAndLighting(isDark: Bool) {
        let camera = SCNCamera()
        camera.projectionDirection = .vertical
        camera.fieldOfView = CGFloat(Self.unifiedVerticalFovDeg)
        camera.zNear = 0.1
        camera.zFar = 80.0
        camera.wantsHDR = true
        cameraNode.name = "StageCamera"
        cameraNode.camera = camera
        scene.rootNode.addChildNode(cameraNode)

        // 1. Concert-hall ambient / hemisphere fill
        let ambientLight = SCNLight()
        ambientLight.type = .ambient
        ambientLightNode.name = "ConcertAmbientLight"
        ambientLightNode.light = ambientLight
        scene.rootNode.addChildNode(ambientLightNode)

        // 2. Warm overhead/front concert key light
        let keyLight = SCNLight()
        keyLight.type = .directional
        keyLight.castsShadow = false
        keyLightNode.name = "ConcertKeyLight"
        keyLightNode.light = keyLight
        keyLightNode.simdPosition = SIMD3<Float>(1.8, 9.2, 6.8)
        keyLightNode.look(at: SCNVector3(0, 0.22, 0))
        scene.rootNode.addChildNode(keyLightNode)

        // 3. Crisp silver-sapphire back-left rim light carving cheeks & crystal hands
        let rimLight = SCNLight()
        rimLight.type = .directional
        rimLight.castsShadow = false
        rimLightNode.name = "ConcertRimLight"
        rimLightNode.light = rimLight
        rimLightNode.simdPosition = SIMD3<Float>(-5.0, 5.6, -7.0)
        rimLightNode.look(at: SCNVector3(0, 0.22, 0))
        scene.rootNode.addChildNode(rimLightNode)

        // Stage subtrees
        scene.rootNode.addChildNode(keyboardNode)
        scene.rootNode.addChildNode(waterfallNode)
        scene.rootNode.addChildNode(handsNode)

        applyTheme(isDark: isDark)
    }

    private func applyTheme(isDark: Bool) {
        lastAppliedThemeDark = isDark

        if isDark {
            let darkBg = UIColor(red: 9.0 / 255.0, green: 12.0 / 255.0, blue: 20.0 / 255.0, alpha: 1.0) // #090c14
            scene.background.contents = darkBg
            scene.fogColor = darkBg
            scene.fogStartDistance = 14.0
            scene.fogEndDistance = 44.0
            scene.fogDensityExponent = 1.6

            ambientLightNode.light?.color = UIColor(red: 0.831, green: 0.890, blue: 0.973, alpha: 1.0) // #d4e3f8
            ambientLightNode.light?.intensity = 420.0

            keyLightBaseIntensity = 820.0
            keyLightNode.light?.color = UIColor(red: 1.0, green: 0.953, blue: 0.863, alpha: 1.0) // #fff3dc
            keyLightNode.light?.intensity = keyLightBaseIntensity

            rimLightNode.light?.color = UIColor(red: 0.576, green: 0.773, blue: 0.992, alpha: 1.0) // #93c5fd
            rimLightNode.light?.intensity = 620.0

            cameraNode.camera?.exposureOffset = -0.08
            cameraNode.camera?.bloomIntensity = 0.16
            cameraNode.camera?.bloomThreshold = 1.15
            cameraNode.camera?.bloomBlurRadius = 4.5
        } else {
            let lightBg = UIColor(red: 230.0 / 255.0, green: 234.0 / 255.0, blue: 242.0 / 255.0, alpha: 1.0) // #e6eaf2
            scene.background.contents = lightBg
            scene.fogColor = lightBg
            scene.fogStartDistance = 18.0
            scene.fogEndDistance = 54.0
            scene.fogDensityExponent = 1.35

            ambientLightNode.light?.color = UIColor.white
            ambientLightNode.light?.intensity = 540.0

            keyLightBaseIntensity = 760.0
            keyLightNode.light?.color = UIColor(red: 1.0, green: 0.973, blue: 0.922, alpha: 1.0) // #fff8eb
            keyLightNode.light?.intensity = keyLightBaseIntensity

            rimLightNode.light?.color = UIColor(red: 0.859, green: 0.918, blue: 0.996, alpha: 1.0) // #dbeafe
            rimLightNode.light?.intensity = 500.0

            cameraNode.camera?.exposureOffset = -0.14
            cameraNode.camera?.bloomIntensity = 0.06
            cameraNode.camera?.bloomThreshold = 1.25
            cameraNode.camera?.bloomBlurRadius = 3.5
        }

        keyboardNode.setTheme(isDark: isDark)
        waterfallNode.setTheme(isDark: isDark)
        handsNode.setTheme(isDark: isDark)
    }

    private func applySongBounds(song: SongDefinition, settings: VisualizerSettings, snapCamera: Bool) {
        let bounds = PianoStageMetrics.songPitchBounds(notes: song.score.notes)
        songCenterX = bounds.centerX
        songSpanWidth = bounds.width
        lastSongId = song.id
        keyLightNode.simdPosition = SIMD3<Float>(songCenterX + 1.8, 9.2, 6.8)
        keyLightNode.look(at: SCNVector3(songCenterX, 0.22, 0))
        handsNode.alignToSong(song)

        if snapCamera {
            let sync = stateLock.withLock { $0 }
            let target = computeCameraTarget(settings: settings, sync: sync)
            currentCamPos = target.pos
            currentLookAt = target.lookAt
            cameraNode.camera?.fieldOfView = CGFloat(Self.unifiedVerticalFovDeg)
            cameraNode.simdPosition = currentCamPos
            cameraNode.look(at: SCNVector3(currentLookAt.x, currentLookAt.y, currentLookAt.z))
            cameraInitialized = true
        }
    }

    // MARK: - SCNSceneRendererDelegate (Silky 60/120fps Loop, Zero SwiftUI Churn)

    func renderer(_ renderer: SCNSceneRenderer, updateAtTime time: TimeInterval) {
        let rawDt: Double
        if lastRenderTime == 0 {
            rawDt = 1.0 / 60.0
        } else {
            rawDt = time - lastRenderTime
        }
        lastRenderTime = time
        let dt = Float(max(0.001, min(0.05, rawDt)))

        let sync: StageSyncState = stateLock.withLock { box in
            let copy = box
            if box.resetRequested {
                box.resetRequested = false
            }
            return copy
        }

        guard let song = sync.song, let settings = sync.settings else { return }

        if lastAppliedThemeDark != sync.isDarkTheme {
            applyTheme(isDark: sync.isDarkTheme)
        }

        if song.id != lastSongId {
            applySongBounds(song: song, settings: settings, snapCamera: !cameraInitialized)
        }

        let currentBeat = sync.currentBeat
        let isPlaying = sync.isPlaying
        let activeNotes = sync.activeNotes
        let allNotes = sync.allNotes.isEmpty ? song.score.notes : sync.allNotes
        let pedalActive = sync.pedalActive || sync.manualPedal

        if isPlaying {
            elapsedPlayTime += dt
        }

        // 1. Update 88-key grand piano, LED lip strips, strike ripples & brass damper rail
        keyboardNode.update(
            dt: dt,
            activeNotes: activeNotes,
            manualActiveNotes: sync.manualActiveNotes,
            pedalActive: pedalActive,
            settings: settings
        )

        // 2. Update chamfered glass waterfall notes, leading tips, grid lines, chord/note badges & sparks
        waterfallNode.update(
            dt: dt,
            currentBeat: currentBeat,
            isPlaying: isPlaying,
            song: song,
            notes: allNotes,
            activeNotes: activeNotes,
            settings: settings
        )

        // 3. Update articulated 25-bone crystal translucent hands
        handsNode.update(
            dt: dt,
            currentBeat: currentBeat,
            allNotes: allNotes,
            activeNotes: activeNotes,
            keyboard: keyboardNode,
            settings: settings
        )

        // 4. Damped user camera offsets + exact 38° vFov camera framing
        if sync.resetRequested {
            // Normalize yaw to shortest arc so double-tap / button reset never unwinds multiple turns
            currentUserYawDelta = atan2(sin(currentUserYawDelta), cos(currentUserYawDelta))
        }

        let userRate = 1.0 - exp(-dt / 0.09)
        var userMoving = false
        if abs(sync.targetUserZoom - currentUserZoom) > 1e-4 {
            currentUserZoom += (sync.targetUserZoom - currentUserZoom) * userRate
            userMoving = true
        } else {
            currentUserZoom = sync.targetUserZoom
        }
        if abs(sync.targetUserPanX - currentUserPanX) > 1e-4 {
            currentUserPanX += (sync.targetUserPanX - currentUserPanX) * userRate
            userMoving = true
        } else {
            currentUserPanX = sync.targetUserPanX
        }
        if abs(sync.targetUserPanZ - currentUserPanZ) > 1e-4 {
            currentUserPanZ += (sync.targetUserPanZ - currentUserPanZ) * userRate
            userMoving = true
        } else {
            currentUserPanZ = sync.targetUserPanZ
        }
        if abs(sync.targetUserYawDelta - currentUserYawDelta) > 1e-4 {
            currentUserYawDelta += (sync.targetUserYawDelta - currentUserYawDelta) * userRate
            userMoving = true
        } else {
            currentUserYawDelta = sync.targetUserYawDelta
        }
        if abs(sync.targetUserPitchDelta - currentUserPitchDelta) > 1e-4 {
            currentUserPitchDelta += (sync.targetUserPitchDelta - currentUserPitchDelta) * userRate
            userMoving = true
        } else {
            currentUserPitchDelta = sync.targetUserPitchDelta
        }

        let target = computeCameraTarget(settings: settings, sync: sync)
        stateLock.withLock { box in
            box.baseYawHint = target.baseYaw
            box.basePitchHint = target.basePitch
        }

        let viewportChanged = lastAppliedViewportCount != sync.viewportChangedCount
        let modeChanged = lastMode != nil && lastMode != settings.mode
        lastAppliedViewportCount = sync.viewportChangedCount
        lastMode = settings.mode
        lastCameraPreset = settings.cameraPreset

        if !cameraInitialized || (viewportChanged && !modeChanged) {
            // Snap cleanly on initial load or fold/unfold/rotation so there is zero pop or black border
            currentCamPos = target.pos
            currentLookAt = target.lookAt
            cameraInitialized = true
        } else {
            let tau: Float = (userMoving || sync.userGestureActive) ? 0.08 : 0.28
            let rate = 1.0 - exp(-dt / tau)
            currentCamPos += (target.pos - currentCamPos) * rate
            currentLookAt += (target.lookAt - currentLookAt) * rate
        }

        cameraNode.camera?.fieldOfView = CGFloat(Self.unifiedVerticalFovDeg)
        cameraNode.simdPosition = currentCamPos
        cameraNode.look(at: SCNVector3(currentLookAt.x, currentLookAt.y, currentLookAt.z))

        // Subtle dynamic key-light warmth pulse with active note density
        if let light = keyLightNode.light {
            let targetIntensity = keyLightBaseIntensity - 55.0 + min(160.0, CGFloat(activeNotes.count) * 28.0)
            light.intensity += (targetIntensity - light.intensity) * CGFloat(1.0 - exp(-dt / 0.14))
        }

        // 5. Throttled FPS callback (~2Hz)
        updateFpsCounter(now: time)
    }

    // MARK: - Exact 38° vFov Camera + Portrait Closed-Form Z Shift (PianoSceneManager.ts L961–1059)

    private func computeCameraTarget(
        settings: VisualizerSettings,
        sync: StageSyncState
    ) -> (pos: SIMD3<Float>, lookAt: SIMD3<Float>, baseYaw: Float, basePitch: Float) {
        let w = max(1.0, Float(sync.viewportSize.width))
        let h = max(1.0, Float(sync.viewportSize.height))
        let aspect = max(0.5, w / h)

        let vFovRad = Self.unifiedVerticalFovDeg * .pi / 180.0
        let hFovRad = 2.0 * atan(tan(vFovRad * 0.5) * aspect)

        // Tighter full-width framing: A0/C8 sit cleanly near viewport edges with minimal margins
        let paddedSpan = min(
            PianoStageMetrics.keyboardTotalWidth + 0.22,
            max(4.6, songSpanWidth + 1.4)
        )
        let halfSpan = paddedSpan * 0.5
        let fillRatio: Float = settings.mode == .sheet ? 0.94 : 0.96
        let baseDist = max(
            4.4,
            min(18.5, halfSpan / max(0.28, tan(hFovRad * 0.5) * fillRatio))
        )

        let cx = songCenterX
        let keyFrontZ = PianoStageMetrics.keyFrontZ
        let keyTopY = PianoStageMetrics.whiteKeyTopY
        let wideFactor = max(0.0, min(1.0, (aspect - 1.35) / 0.45))

        var basePos: SIMD3<Float>
        var baseLook: SIMD3<Float>

        if settings.mode == .sheet {
            // Compact, crisp full-width overhead framing centered on keyboard + translucent hands.
            // Keep widescreen (aspect >= 1.65) identical to Web; on narrow/portrait lower split panes,
            // bring the piano closer and align its fallboard crest cleanly beneath the sheet divider
            // so there is no dead void above the keyboard.
            let narrowSheetFactor = max(0.0, min(1.0, (1.65 - aspect) / 0.80))
            let d = baseDist * (0.92 - narrowSheetFactor * 0.16)
            basePos = SIMD3<Float>(
                cx,
                1.25 + d * (0.78 - narrowSheetFactor * 0.12),
                keyFrontZ + 0.32 + d * (0.44 + narrowSheetFactor * 0.10)
            )
            baseLook = SIMD3<Float>(cx, keyTopY + 0.06, -0.06 + narrowSheetFactor * 0.45)

            if narrowSheetFactor > 0.01 {
                let fVec = baseLook - basePos
                let fLen = max(1e-6, simd_length(fVec))
                let fx = fVec.x / fLen
                let fy = fVec.y / fLen
                let fz = fVec.z / fLen

                let rLen = max(1e-6, hypot(fz, fx))
                let rx = -fz / rLen
                let rz = fx / rLen

                let ux = -rz * fy
                let uy = rz * fx - rx * fz
                let uz = rx * fy

                let vx = cx - basePos.x
                let vy = Float(0.44) - basePos.y
                let vz = (PianoStageMetrics.keyBackZ - 0.18) - basePos.z
                let depth = vx * fx + vy * fy + vz * fz
                if depth > 1e-3 {
                    let upProj = vx * ux + vy * uy + vz * uz
                    let tanHalfV = tan(vFovRad * 0.5)
                    let currentTopNdcY = upProj / (depth * tanHalfV)
                    let targetTopNdcY: Float = 0.58 * narrowSheetFactor + currentTopNdcY * (1.0 - narrowSheetFactor)
                    if currentTopNdcY < targetTopNdcY {
                        let denom = targetTopNdcY * tanHalfV * fz - uz
                        if abs(denom) > 1e-4 {
                            let shiftZ = max(0.0, min(4.5, (targetTopNdcY * tanHalfV * depth - upProj) / denom))
                            basePos.z += shiftZ
                            baseLook.z += shiftZ
                        }
                    }
                }
            }
        } else {
            switch settings.cameraPreset {
            case .performer:
                // Authentic seated-pianist perspective (~46–50°), full edge-to-edge width + taller waterfall
                let d = baseDist * 1.01
                let shiftZ = 0.088 * wideFactor * baseDist
                basePos = SIMD3<Float>(cx, 1.45 + d * 0.72, keyFrontZ + 0.5 + d * 0.5)
                baseLook = SIMD3<Float>(cx, keyTopY + 0.06, -0.95 - shiftZ)
            case .cinematic:
                // Concert-hall elevated side angle with gentle living drift (~36–40°) + taller waterfall
                let driftX = sin(elapsedPlayTime * 0.18) * 1.15
                let driftY = cos(elapsedPlayTime * 0.14) * 0.16
                let d = baseDist * 1.02
                let shiftZ = 0.115 * wideFactor * baseDist
                basePos = SIMD3<Float>(
                    cx - 2.1 + driftX,
                    1.35 + d * 0.58 + driftY,
                    keyFrontZ + 0.6 + d * 0.64
                )
                baseLook = SIMD3<Float>(cx + 0.1, keyTopY + 0.16, -1.25 - shiftZ)
            case .classic:
                // Ergonomic high-overhead standard teaching angle (~58°), A0–C8 edge-to-edge
                let d = baseDist * 0.875
                basePos = SIMD3<Float>(cx, 1.55 + d * 0.92, keyFrontZ + 0.25 + d * 0.42)
                baseLook = SIMD3<Float>(cx, keyTopY + 0.08, -1.55)
            }
        }

        // Closed-form pure-Z shift on portrait/narrow viewports (targetNdcY = -0.84):
        // eliminates excessive empty margin below the hand cuffs while keeping exact 38° stereo perspective.
        if settings.mode != .sheet {
            let fVec = baseLook - basePos
            let fLen = max(1e-6, simd_length(fVec))
            let fx = fVec.x / fLen
            let fy = fVec.y / fLen
            let fz = fVec.z / fLen

            // R = normalize(F x (0, 1, 0)) = normalize((-Fz, 0, Fx))
            let rLen = max(1e-6, hypot(fz, fx))
            let rx = -fz / rLen
            let rz = fx / rLen

            // U = R x F (with Ry = 0)
            let ux = -rz * fy
            let uy = rz * fx - rx * fz
            let uz = rx * fy

            let vx = cx - basePos.x
            let vy = keyTopY + 0.32 - basePos.y
            let vz = keyFrontZ + 1.55 - basePos.z
            let depth = vx * fx + vy * fy + vz * fz
            if depth > 1e-3 {
                let upProj = vx * ux + vy * uy + vz * uz
                let tanHalfV = tan(vFovRad * 0.5)
                let currentNdcY = upProj / (depth * tanHalfV)
                let targetNdcY: Float = -0.84
                if currentNdcY > targetNdcY {
                    let denom = uz - targetNdcY * tanHalfV * fz
                    if abs(denom) > 1e-4 {
                        let shiftZ = max(0.0, min(6.5, (targetNdcY * tanHalfV * depth - upProj) / denom))
                        basePos.z -= shiftZ
                        baseLook.z -= shiftZ
                    }
                }
            }
        }

        // Apply user spherical orbit, pan & zoom offsets cleanly around baseLook (PianoSceneManager.ts L932–959)
        let offset = basePos - baseLook
        let baseR = max(0.001, simd_length(offset))
        let baseYaw = atan2(offset.x, offset.z)
        let basePitch = asin(max(-0.999, min(0.999, offset.y / baseR)))

        let newR = max(Self.cameraDistMin, min(Self.cameraDistMax, baseR * currentUserZoom))
        let newPitch = max(Self.cameraPitchMin, min(Self.cameraPitchMax, basePitch + currentUserPitchDelta))
        let newYaw = baseYaw + currentUserYawDelta

        let lx = baseLook.x + currentUserPanX
        let ly = baseLook.y
        let lz = baseLook.z + currentUserPanZ
        let cosP = cos(newPitch)

        let finalLook = SIMD3<Float>(lx, ly, lz)
        let finalPos = SIMD3<Float>(
            lx + sin(newYaw) * cosP * newR,
            ly + sin(newPitch) * newR,
            lz + cos(newYaw) * cosP * newR
        )
        return (finalPos, finalLook, baseYaw, basePitch)
    }

    private func updateFpsCounter(now: TimeInterval) {
        guard onFpsUpdate != nil else { return }
        if fpsWindowStart == 0 {
            fpsWindowStart = now
            fpsFrameCount = 0
            return
        }
        fpsFrameCount += 1
        let elapsed = now - fpsWindowStart
        if elapsed >= 0.50 {
            let fps = Int(round(Double(fpsFrameCount) / elapsed))
            fpsWindowStart = now
            fpsFrameCount = 0
            if fps != lastReportedFps {
                lastReportedFps = fps
                let callback = onFpsUpdate
                DispatchQueue.main.async {
                    callback?(fps)
                }
            }
        }
    }
}
