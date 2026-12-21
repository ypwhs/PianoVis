import Foundation
import SceneKit
import SwiftUI
import UIKit
import os
import simd

/// 60/120fps native SceneKit + Metal 3D grand piano stage hosting the 88-key grand piano,
/// glowing waterfall cascade, 25-bone crystal translucent hands, studio concert lighting,
/// aspect-adaptive camera presets, and multi-touch free play + glissando.
struct PianoStage3DView: UIViewRepresentable {
    let song: SongDefinition
    @ObservedObject var engine: PlaybackEngine
    let settings: VisualizerSettings
    let manualActiveNotes: Set<Int>
    let manualPedal: Bool
    let onManualNoteOn: (Int, Double) -> Void
    let onManualNoteOff: (Int) -> Void
    var onFpsUpdate: ((Int) -> Void)? = nil

    func makeCoordinator() -> StageCoordinator {
        StageCoordinator(
            song: song,
            engine: engine,
            settings: settings,
            manualActiveNotes: manualActiveNotes,
            manualPedal: manualPedal,
            onManualNoteOn: onManualNoteOn,
            onManualNoteOff: onManualNoteOff,
            onFpsUpdate: onFpsUpdate
        )
    }

    func makeUIView(context: Context) -> InteractivePianoSCNView {
        let options: [String: Any] = [
            SCNView.Option.preferredRenderingAPI.rawValue: SCNRenderingAPI.metal.rawValue,
        ]
        let view = InteractivePianoSCNView(frame: .zero, options: options)
        view.backgroundColor = UIColor(red: 8.0 / 255.0, green: 10.0 / 255.0, blue: 15.0 / 255.0, alpha: 1.0)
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
        view.onCameraPinchZoom = { scaleDelta in
            context.coordinator.applyUserZoomDelta(scale: scaleDelta)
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
            onFpsUpdate: onFpsUpdate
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
    var onCameraPinchZoom: ((CGFloat) -> Void)?
    var onCameraReset: (() -> Void)?
    var onViewportSizeChanged: ((CGSize) -> Void)?

    private var lastReportedBoundsSize: CGSize = .zero
    private var activeKeyTouches: [ObjectIdentifier: Int] = [:]
    private var orbitTouchId: ObjectIdentifier?
    private var lastOrbitPoint: CGPoint = .zero
    private var pinchTouches: [ObjectIdentifier: CGPoint] = [:]
    private var lastPinchDistance: CGFloat = 0
    private var lastEmptyTapTime: TimeInterval = 0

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

            if let hit = hitTestKey(at: point) {
                activeKeyTouches[tid] = hit.midi
                onKeyTouchDown?(hit.midi, hit.velocity)
            } else if activeKeyTouches.isEmpty {
                pinchTouches[tid] = point
                if pinchTouches.count == 1 {
                    let now = CACurrentMediaTime()
                    if now - lastEmptyTapTime < 0.30 {
                        onCameraReset?()
                        lastEmptyTapTime = 0
                    } else {
                        lastEmptyTapTime = now
                    }
                    orbitTouchId = tid
                    lastOrbitPoint = point
                } else if pinchTouches.count >= 2 {
                    orbitTouchId = nil
                    lastPinchDistance = currentPinchDistance()
                }
            }
        }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        var pinchMoved = false
        for touch in touches {
            let tid = ObjectIdentifier(touch)
            let point = touch.location(in: self)

            if let prevMidi = activeKeyTouches[tid] {
                // Multi-finger glissando across keys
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
            } else if pinchTouches[tid] != nil {
                pinchTouches[tid] = point
                if pinchTouches.count >= 2 {
                    pinchMoved = true
                } else if orbitTouchId == tid {
                    let dx = point.x - lastOrbitPoint.x
                    let dy = point.y - lastOrbitPoint.y
                    lastOrbitPoint = point
                    if abs(dx) > 0.2 || abs(dy) > 0.2 {
                        onCameraOrbitDrag?(dx, dy)
                    }
                }
            }
        }

        if pinchMoved && pinchTouches.count >= 2 {
            let dist = currentPinchDistance()
            if lastPinchDistance > 8 && dist > 8 {
                onCameraPinchZoom?(lastPinchDistance / dist)
            }
            lastPinchDistance = dist
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        releaseTouches(touches)
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        releaseTouches(touches)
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
            pinchTouches.removeValue(forKey: tid)
        }
        if pinchTouches.count < 2 {
            lastPinchDistance = 0
        }
    }

    private func currentPinchDistance() -> CGFloat {
        let pts = Array(pinchTouches.values)
        guard pts.count >= 2 else { return 0 }
        return hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)
    }

    private func hitTestKey(at point: CGPoint) -> (midi: Int, velocity: Double)? {
        let options: [SCNHitTestOption: Any] = [
            .searchMode: SCNHitTestSearchMode.closest.rawValue,
            .categoryBitMask: PianoStageMetrics.keyHitCategoryBitMask,
            .ignoreHiddenNodes: true,
        ]
        var results = hitTest(point, options: options)

        // Small horizontal snap tolerance when touch lands in the 1px gap between keys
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

        // Pressing closer to front lip plays fuller, closer to back fulcrum plays softer
        let zNorm = Double(max(0, min(1, (hit.worldCoordinates.z - PianoStageMetrics.keyBackZ) / (PianoStageMetrics.keyFrontZ - PianoStageMetrics.keyBackZ))))
        let velocity = 0.48 + zNorm * 0.44
        return (midi, velocity)
    }
}

// MARK: - SceneKit Coordinator & 60/120fps Render Loop

final class StageCoordinator: NSObject, SCNSceneRendererDelegate {
    let scene = SCNScene()
    let cameraNode = SCNNode()

    private let keyboardNode = PianoKeyboard3DNode()
    private let waterfallNode = WaterfallNotes3DNode()
    private let handsNode = TranslucentHands3DNode()
    private let keyLightNode = SCNNode()

    private weak var scnView: InteractivePianoSCNView?
    private weak var engine: PlaybackEngine?
    private var syncDisplayLink: CADisplayLink?

    // Lock-protected mirror of SwiftUI props + engine.liveState for 100% race-free Metal render reads
    private let stateLock = OSAllocatedUnfairLock(initialState: StageSyncState())

    private struct StageSyncState {
        var song: SongDefinition?
        var settings: VisualizerSettings?
        var manualActiveNotes: Set<Int> = []
        var manualPedal: Bool = false
        var viewportSize: CGSize = CGSize(width: 390, height: 844)
        var userZoom: Float = 1.0
        var userYawDelta: Float = 0.0
        var userPitchDelta: Float = 0.0
        // Live playback snapshot mirrored from engine.liveState on main thread (60/120Hz, zero SwiftUI churn)
        var currentBeat: Double = 0
        var isPlaying: Bool = false
        var activeNotes: [NoteEvent] = []
        var allNotes: [NoteEvent] = []
        var pedalActive: Bool = false
    }

    private var onManualNoteOn: (Int, Double) -> Void
    private var onManualNoteOff: (Int) -> Void
    private var onFpsUpdate: ((Int) -> Void)?

    // Render-thread state
    private var lastRenderTime: TimeInterval = 0
    private var elapsedPlayTime: Float = 0
    private var lastSongId: String = ""
    private var lastCameraPreset: CameraPreset?
    private var songCenterX: Float = 0
    private var songSpanWidth: Float = 7.4
    private var currentCamPos = SIMD3<Float>(0, 8.8, 5.2)
    private var currentLookAt = SIMD3<Float>(0, 0.28, -1.2)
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
        onFpsUpdate: ((Int) -> Void)?
    ) {
        self.engine = engine
        self.onManualNoteOn = onManualNoteOn
        self.onManualNoteOff = onManualNoteOff
        self.onFpsUpdate = onFpsUpdate
        super.init()

        stateLock.withLock { box in
            box.song = song
            box.settings = settings
            box.manualActiveNotes = manualActiveNotes
            box.manualPedal = manualPedal
            box.currentBeat = engine.liveState.currentBeat
            box.isPlaying = engine.liveState.isPlaying
            box.activeNotes = engine.liveState.activeNotes
            box.allNotes = engine.liveState.notes.isEmpty ? song.score.notes : engine.liveState.notes
            box.pedalActive = engine.liveState.pedalActive
        }

        setupSceneAndLighting()
        applySongBounds(song: song, settings: settings, snapCamera: true)
    }

    func attachView(_ view: InteractivePianoSCNView) {
        scnView = view
        let size = view.bounds.size
        if size.width > 10 && size.height > 10 {
            stateLock.withLock { $0.viewportSize = size }
        }
        startLiveStateSyncLink()
    }

    func detachView() {
        syncDisplayLink?.invalidate()
        syncDisplayLink = nil
        scnView = nil
    }

    func updateViewportSize(_ size: CGSize) {
        stateLock.withLock { $0.viewportSize = size }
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
        onFpsUpdate: ((Int) -> Void)?
    ) {
        self.engine = engine
        self.onManualNoteOn = onManualNoteOn
        self.onManualNoteOff = onManualNoteOff
        self.onFpsUpdate = onFpsUpdate

        let live = engine.liveState
        let currentSize = scnView?.bounds.size ?? .zero
        stateLock.withLock { box in
            if box.settings?.cameraPreset != settings.cameraPreset {
                box.userZoom = 1.0
                box.userYawDelta = 0.0
                box.userPitchDelta = 0.0
            }
            box.song = song
            box.settings = settings
            box.manualActiveNotes = manualActiveNotes
            box.manualPedal = manualPedal
            box.currentBeat = live.currentBeat
            box.isPlaying = live.isPlaying
            box.activeNotes = live.activeNotes
            box.allNotes = live.notes.isEmpty ? song.score.notes : live.notes
            box.pedalActive = live.pedalActive
            if currentSize.width > 10 && currentSize.height > 10 {
                box.viewportSize = currentSize
            }
        }
    }

    func handleKeyTouchDown(midi: Int, velocity: Double) {
        onManualNoteOn(midi, velocity)
    }

    func handleKeyTouchUp(midi: Int) {
        onManualNoteOff(midi)
    }

    func applyUserOrbitDelta(dx: CGFloat, dy: CGFloat) {
        stateLock.withLock { box in
            box.userYawDelta = max(-0.85, min(0.85, box.userYawDelta - Float(dx) * 0.0042))
            box.userPitchDelta = max(-0.42, min(0.42, box.userPitchDelta + Float(dy) * 0.0032))
        }
    }

    func applyUserZoomDelta(scale: CGFloat) {
        stateLock.withLock { box in
            box.userZoom = max(0.58, min(1.55, box.userZoom * Float(scale)))
        }
    }

    func resetUserCamera() {
        stateLock.withLock { box in
            box.userZoom = 1.0
            box.userYawDelta = 0.0
            box.userPitchDelta = 0.0
        }
    }

    // MARK: - Scene & Studio Lighting Rig

    private func setupSceneAndLighting() {
        let obsidianBg = UIColor(red: 8.0 / 255.0, green: 10.0 / 255.0, blue: 15.0 / 255.0, alpha: 1.0) // #080a0f
        scene.background.contents = obsidianBg
        scene.fogColor = obsidianBg
        scene.fogStartDistance = 14.0
        scene.fogEndDistance = 42.0
        scene.fogDensityExponent = 1.6

        // Camera
        let camera = SCNCamera()
        camera.fieldOfView = 40.0
        camera.zNear = 0.1
        camera.zFar = 85.0
        camera.wantsHDR = true
        camera.exposureOffset = -0.06
        camera.bloomIntensity = 0.22
        camera.bloomThreshold = 1.08
        camera.bloomBlurRadius = 5.5
        cameraNode.name = "StageCamera"
        cameraNode.camera = camera
        scene.rootNode.addChildNode(cameraNode)

        // 1. Soft concert-hall ambient fill (cool top sky + warm ebony rebound)
        let ambientLight = SCNLight()
        ambientLight.type = .ambient
        ambientLight.color = UIColor(red: 0.78, green: 0.85, blue: 0.96, alpha: 1.0)
        ambientLight.intensity = 370
        let ambientNode = SCNNode()
        ambientNode.light = ambientLight
        scene.rootNode.addChildNode(ambientNode)

        // 2. Warm overhead/front concert key light
        let keyLight = SCNLight()
        keyLight.type = .directional
        keyLight.color = UIColor(red: 1.0, green: 0.953, blue: 0.863, alpha: 1.0) // #fff3dc
        keyLight.intensity = 780
        keyLight.castsShadow = false
        keyLightNode.name = "ConcertKeyLight"
        keyLightNode.light = keyLight
        keyLightNode.simdPosition = SIMD3<Float>(1.8, 9.2, 6.8)
        keyLightNode.look(at: SCNVector3(0, 0.22, 0))
        scene.rootNode.addChildNode(keyLightNode)

        // 3. Crisp silver-sapphire back-left rim light carving cheeks & crystal hands
        let rimLight = SCNLight()
        rimLight.type = .directional
        rimLight.color = UIColor(red: 0.576, green: 0.773, blue: 0.992, alpha: 1.0) // #93c5fd
        rimLight.intensity = 720
        rimLight.castsShadow = false
        let rimNode = SCNNode()
        rimNode.name = "ConcertRimLight"
        rimNode.light = rimLight
        rimNode.simdPosition = SIMD3<Float>(-5.0, 5.6, -7.0)
        rimNode.look(at: SCNVector3(0, 0.22, 0))
        scene.rootNode.addChildNode(rimNode)

        // Stage subtrees
        scene.rootNode.addChildNode(keyboardNode)
        scene.rootNode.addChildNode(waterfallNode)
        scene.rootNode.addChildNode(handsNode)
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
            cameraNode.camera?.fieldOfView = CGFloat(target.fov)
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

        // Snapshot lock-protected state (zero main-thread UIView access on render thread)
        let sync = stateLock.withLock { $0 }

        guard let song = sync.song, let settings = sync.settings else { return }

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

        // 1. Update 88-key grand piano & brass damper rail
        keyboardNode.update(
            dt: dt,
            activeNotes: activeNotes,
            manualActiveNotes: sync.manualActiveNotes,
            pedalActive: pedalActive,
            settings: settings
        )

        // 2. Update glowing 3D waterfall notes, grid lines & impact sparks
        waterfallNode.update(
            dt: dt,
            currentBeat: currentBeat,
            notes: allNotes,
            activeNotes: activeNotes,
            songMeta: song.meta,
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

        // 4. Smooth aspect-adaptive camera preset interpolation
        let target = computeCameraTarget(settings: settings, sync: sync)
        let presetChanged = lastCameraPreset != nil && lastCameraPreset != settings.cameraPreset
        lastCameraPreset = settings.cameraPreset

        if !cameraInitialized {
            currentCamPos = target.pos
            currentLookAt = target.lookAt
            cameraNode.camera?.fieldOfView = CGFloat(target.fov)
            cameraInitialized = true
        } else {
            let tau: Float = presetChanged ? 0.24 : 0.16
            let rate = 1.0 - exp(-dt / tau)
            currentCamPos += (target.pos - currentCamPos) * rate
            currentLookAt += (target.lookAt - currentLookAt) * rate
            if let cam = cameraNode.camera {
                let curFov = Float(cam.fieldOfView)
                cam.fieldOfView = CGFloat(curFov + (target.fov - curFov) * rate)
            }
        }

        cameraNode.simdPosition = currentCamPos
        cameraNode.look(at: SCNVector3(currentLookAt.x, currentLookAt.y, currentLookAt.z))

        // Subtle dynamic key-light warmth pulse with chord density
        if let light = keyLightNode.light {
            let targetIntensity = CGFloat(740.0 + min(180.0, Double(activeNotes.count) * 30.0))
            light.intensity += (targetIntensity - light.intensity) * CGFloat(1.0 - exp(-dt / 0.14))
        }

        // 5. Throttled FPS callback (~2Hz)
        updateFpsCounter(now: time)
    }

    // MARK: - Aspect-Adaptive Camera Presets

    private func computeCameraTarget(
        settings: VisualizerSettings,
        sync: StageSyncState
    ) -> (pos: SIMD3<Float>, lookAt: SIMD3<Float>, fov: Float) {
        let w = max(1.0, Float(sync.viewportSize.width))
        let h = max(1.0, Float(sync.viewportSize.height))
        let aspect = max(0.42, min(2.6, w / h))
        let isPortrait = aspect < 0.85
        let isWideLandscape = aspect > 1.50

        // Adapt vertical FOV cleanly for portrait iPhone vs wide landscape phone vs iPad
        let vFovDeg: Float = isPortrait ? 52.0 : (isWideLandscape ? 42.0 : 38.0)
        let vFovRad = vFovDeg * .pi / 180.0
        let hFovRad = 2.0 * atan(tan(vFovRad * 0.5) * aspect)

        // Frame active song span nicely (compact crop on portrait so keys stay large & playable!)
        let maxSpan: Float = isPortrait ? min(PianoStageMetrics.keyboardTotalWidth, 8.6) : (PianoStageMetrics.keyboardTotalWidth + 0.22)
        let paddedSpan = min(maxSpan, max(4.6, songSpanWidth + 1.35))
        let halfSpan = paddedSpan * 0.5
        let fillRatio: Float = settings.mode == .sheet ? 0.93 : (isWideLandscape ? 0.88 : 0.95)
        let baseDist = max(
            isWideLandscape ? 6.2 : 4.2,
            min(19.0, halfSpan / max(0.24, tan(hFovRad * 0.5) * fillRatio))
        )

        let cx = songCenterX
        let keyFrontZ = PianoStageMetrics.keyFrontZ
        let keyTopY = PianoStageMetrics.whiteKeyTopY

        var basePos: SIMD3<Float>
        var baseLook: SIMD3<Float>

        if settings.mode == .sheet {
            let d = baseDist * 0.90
            basePos = SIMD3<Float>(cx, 1.25 + d * 0.78, keyFrontZ + 0.35 + d * 0.44)
            baseLook = SIMD3<Float>(cx, keyTopY + 0.06, -0.06)
        } else {
            switch settings.cameraPreset {
            case .performer:
                let d = baseDist * (isPortrait ? 0.96 : (isWideLandscape ? 1.12 : 1.00))
                basePos = SIMD3<Float>(cx, 1.45 + d * 0.70, keyFrontZ + 0.52 + d * 0.52)
                baseLook = SIMD3<Float>(cx, keyTopY + 0.08, isPortrait ? -1.55 : (isWideLandscape ? -0.55 : -0.95))
            case .cinematic:
                let driftX = sin(elapsedPlayTime * 0.22) * 1.05
                let driftY = cos(elapsedPlayTime * 0.16) * 0.16
                let d = baseDist * (isPortrait ? 0.98 : (isWideLandscape ? 1.12 : 1.02))
                basePos = SIMD3<Float>(
                    cx - 1.9 + driftX,
                    1.38 + d * 0.58 + driftY,
                    keyFrontZ + 0.62 + d * 0.62
                )
                baseLook = SIMD3<Float>(cx + 0.1, keyTopY + 0.16, isPortrait ? -1.65 : (isWideLandscape ? -0.65 : -1.15))
            case .classic:
                let d = baseDist * (isPortrait ? 0.88 : (isWideLandscape ? 1.10 : 0.92))
                basePos = SIMD3<Float>(cx, 1.55 + d * 0.90, keyFrontZ + 0.28 + d * 0.42)
                baseLook = SIMD3<Float>(cx, keyTopY + 0.08, isPortrait ? -2.10 : (isWideLandscape ? -0.65 : -1.25))
            }
        }

        // Apply user spherical orbit & zoom offsets cleanly around baseLook
        let offset = basePos - baseLook
        let baseR = max(0.1, simd_length(offset))
        let baseYaw = atan2(offset.x, offset.z)
        let basePitch = asin(max(-0.98, min(0.98, offset.y / baseR)))

        let finalR = max(2.8, min(25.0, baseR * sync.userZoom))
        let finalYaw = baseYaw + sync.userYawDelta
        let finalPitch = max(0.14, min(1.48, basePitch + sync.userPitchDelta))
        let cosP = cos(finalPitch)

        let finalPos = SIMD3<Float>(
            baseLook.x + sin(finalYaw) * cosP * finalR,
            baseLook.y + sin(finalPitch) * finalR,
            baseLook.z + cos(finalYaw) * cosP * finalR
        )
        return (finalPos, baseLook, vFovDeg)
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
