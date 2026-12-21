import Foundation
import SceneKit
import UIKit
import simd

/// Pre-allocated, zero-churn 3D waterfall cascade aligned 1:1 with the 88 piano keys.
/// Renders glowing rounded note bars, sliding measure/beat grid lines, luminous strike rail
/// with dynamic impact blooms, and crisp pill note badges (`1–5` / solfege / pitch / jianpu).
final class WaterfallNotes3DNode: SCNNode {
    static let runwayLength: Float = 13.5
    static let runwayTiltX: Float = 0.14
    static let baseSpeedUnit: Float = 1.18

    private static let barPoolSize: Int = 180
    private static let badgePoolSize: Int = 48
    private static let measureLinePoolSize: Int = 18
    private static let beatLinePoolSize: Int = 52
    private static let sparkPoolSize: Int = 24

    private let runwayNode = SCNNode()

    private let strikeRailMaterial = SCNMaterial()
    private let strikeHaloMaterial = SCNMaterial()
    private let sparkImage: UIImage

    // Shared bar materials (4 states -> zero per-frame material allocations)
    private let rhIdleMat = SCNMaterial()
    private let rhActiveMat = SCNMaterial()
    private let lhIdleMat = SCNMaterial()
    private let lhActiveMat = SCNMaterial()

    // Pre-allocated node pools
    private var barNodes: [SCNNode] = []
    private var barMaterialsCurrent: [Int] = [] // 0=lhIdle, 1=lhAct, 2=rhIdle, 3=rhAct
    private var badgeNodes: [SCNNode] = []
    private var badgeMaterials: [SCNMaterial] = []
    private var badgeAssignedKeys: [String] = []
    private var measureLineNodes: [SCNNode] = []
    private var beatLineNodes: [SCNNode] = []
    private var sparkNodes: [SCNNode] = []
    private var sparkMaterials: [SCNMaterial] = []

    // Dynamic badge texture cache keyed by "L|text" / "R|text"
    private var badgeTextureCache: [String: (image: UIImage, aspect: Float)] = [:]
    private let maxCachedBadges: Int = 220

    private var pulsePhase: Float = 0
    private var currentOpacity: Float = 1.0

    override init() {
        self.sparkImage = Self.createSparkImage()
        super.init()
        name = "WaterfallNotes3D"

        runwayNode.name = "WaterfallRunway"
        runwayNode.simdPosition = SIMD3<Float>(0, 0.43, PianoStageMetrics.keyBackZ - 0.03)
        runwayNode.eulerAngles = SCNVector3(Self.runwayTiltX, 0, 0)
        addChildNode(runwayNode)

        configureBarMaterials()
        buildBackdrop()
        buildStrikeLine()
        buildBarPool()
        buildBadgePool()
        buildGridLinePools()
        buildSparkPool()
        prewarmFingerBadges()
    }

    private func prewarmFingerBadges() {
        for finger in 1...5 {
            let label = "\(finger)"
            _ = badgeTexture(for: "L|\(label)", hand: .left, text: label)
            _ = badgeTexture(for: "R|\(label)", hand: .right, text: label)
        }
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    // MARK: - Frame Update (Zero Allocations on Steady-State Playback)

    func update(
        dt: Float,
        currentBeat: Double,
        notes: [NoteEvent],
        activeNotes: [NoteEvent],
        songMeta: SongCatalogEntry,
        settings: VisualizerSettings
    ) {
        let targetVisible = settings.mode == .waterfall
        let fadeRate = 1.0 - exp(-dt / 0.14)
        currentOpacity += ((targetVisible ? 1.0 : 0.0) - currentOpacity) * fadeRate
        if currentOpacity < 0.01 && !targetVisible {
            isHidden = true
            return
        }
        isHidden = false
        opacity = CGFloat(currentOpacity)

        pulsePhase += dt * 3.8
        let speedScale = max(0.35, min(3.0, Float(settings.waterfallSpeed)))
        let speedUnit = Self.baseSpeedUnit * speedScale
        let visibleAheadBeats = Double(Self.runwayLength / speedUnit) + 1.0

        // 1. Dynamic strike line pulse with active note density
        let activeCount = Float(min(10, activeNotes.count))
        let railPulse = 0.68 + 0.08 * sin(pulsePhase) + min(0.24, activeCount * 0.04)
        strikeRailMaterial.transparency = CGFloat(min(1.0, railPulse))
        strikeHaloMaterial.transparency = CGFloat(min(0.55, 0.22 + activeCount * 0.045))

        // 2. Update sliding measure & beat horizontal guide lines
        updateGridLines(currentBeat: currentBeat, speedUnit: speedUnit, songMeta: songMeta)

        // 3. Find first potentially visible note via O(log N) binary search
        let lookbehindBeats = 12.0
        let firstIdx = firstIndexWhereStartAtLeast(notes: notes, targetBeat: currentBeat - lookbehindBeats)

        var usedBars = 0
        var usedBadges = 0
        let showBadges = settings.noteBadgeMode != .none
        let preferFlats = songMeta.keySignature.sharps < 0
        let movableRoot = settings.solfegeSystem == .movable
            ? PianoStageMetrics.movableRootPc(for: songMeta.keySignature)
            : 0

        let count = notes.count
        var idx = firstIdx
        while idx < count && usedBars < Self.barPoolSize {
            let note = notes[idx]
            idx += 1

            let startBeat = note.startBeat
            if startBeat > currentBeat + visibleAheadBeats {
                break
            }
            let endBeat = startBeat + max(0.05, note.durationBeats)
            if endBeat <= currentBeat - 0.02 {
                continue
            }
            if settings.handMode == .left && note.hand != .left { continue }
            if settings.handMode == .right && note.hand != .right { continue }
            guard note.midi >= PianoStageMetrics.minMidi, note.midi <= PianoStageMetrics.maxMidi else { continue }

            let spec = PianoStageMetrics.keySpec(for: note.midi)
            let isActive = currentBeat >= startBeat - 0.015 && currentBeat <= endBeat

            let distFromStrike: Float
            let rawLength: Float
            if isActive {
                distFromStrike = 0.0
                rawLength = Float(max(0.06, (endBeat - currentBeat) * Double(speedUnit)))
            } else {
                distFromStrike = Float((startBeat - currentBeat) * Double(speedUnit))
                rawLength = Float(max(0.08, note.durationBeats * Double(speedUnit)))
            }

            if distFromStrike >= Self.runwayLength {
                continue
            }
            let clippedLength = min(rawLength, Self.runwayLength - distFromStrike)
            if clippedLength <= 0.03 {
                continue
            }

            let vel = PianoStageMetrics.normalizeVelocity(note.velocity)
            let widthFactor: Float = spec.isBlack ? 0.88 : 0.80
            let barWidth = spec.width * widthFactor
            let dynamicScale: Float = settings.showDynamics ? (0.78 + vel * 0.42) : 1.0
            let barHeight: Float = (spec.isBlack ? 0.095 : 0.082) * dynamicScale * (isActive ? 1.18 : 1.0)
            let baseY: Float = spec.isBlack ? 0.036 : 0.012

            let barNode = barNodes[usedBars]
            barNode.isHidden = false
            barNode.simdPosition = SIMD3<Float>(spec.x, baseY, -(distFromStrike + clippedLength * 0.5))
            barNode.simdScale = SIMD3<Float>(barWidth, barHeight, clippedLength)

            let matIndex = (note.hand == .right ? 2 : 0) + (isActive ? 1 : 0)
            if barMaterialsCurrent[usedBars] != matIndex {
                barNode.geometry?.firstMaterial = materialForIndex(matIndex)
                barMaterialsCurrent[usedBars] = matIndex
            }

            // Smooth horizon fade-in along far 2.2 units of runway
            let horizonFade = min(1.0, max(0.0, (Self.runwayLength - distFromStrike) / 2.2))
            barNode.opacity = CGFloat(horizonFade * (isActive ? 1.0 : (0.86 + vel * 0.14)))

            // Optional floating pill badge near leading edge of approaching/active note
            if showBadges && usedBadges < Self.badgePoolSize && distFromStrike < Self.runwayLength * 0.78 {
                let text = formatBadgeText(
                    note: note,
                    mode: settings.noteBadgeMode,
                    preferFlats: preferFlats,
                    rootPc: movableRoot
                )
                if !text.isEmpty {
                    let cacheKey = (note.hand == .right ? "R|" : "L|") + text
                    let badgeEntry = badgeTexture(for: cacheKey, hand: note.hand, text: text)
                    let badgeNode = badgeNodes[usedBadges]
                    badgeNode.isHidden = false
                    let badgeH: Float = 0.21
                    let badgeW = min(0.46, badgeH * badgeEntry.aspect)
                    badgeNode.simdScale = SIMD3<Float>(badgeW, badgeH, 1.0)
                    badgeNode.simdPosition = SIMD3<Float>(
                        spec.x,
                        baseY + barHeight + 0.08,
                        -(distFromStrike + min(0.18, clippedLength * 0.45))
                    )
                    let badgeFade = min(1.0, max(0.0, (Self.runwayLength * 0.78 - distFromStrike) / 1.8))
                    badgeNode.opacity = CGFloat(badgeFade * (isActive ? 1.0 : 0.90))
                    if badgeAssignedKeys[usedBadges] != cacheKey {
                        badgeMaterials[usedBadges].diffuse.contents = badgeEntry.image
                        badgeAssignedKeys[usedBadges] = cacheKey
                    }
                    usedBadges += 1
                }
            }

            usedBars += 1
        }

        // Hide unused pooled bars & badges
        while usedBars < Self.barPoolSize {
            if !barNodes[usedBars].isHidden {
                barNodes[usedBars].isHidden = true
            }
            usedBars += 1
        }
        while usedBadges < Self.badgePoolSize {
            if !badgeNodes[usedBadges].isHidden {
                badgeNodes[usedBadges].isHidden = true
            }
            usedBadges += 1
        }

        // 4. Update dynamic impact bloom sparks along the strike line
        var usedSparks = 0
        for note in activeNotes {
            guard usedSparks < Self.sparkPoolSize else { break }
            if settings.handMode == .left && note.hand != .left { continue }
            if settings.handMode == .right && note.hand != .right { continue }
            guard note.midi >= PianoStageMetrics.minMidi, note.midi <= PianoStageMetrics.maxMidi else { continue }

            let spec = PianoStageMetrics.keySpec(for: note.midi)
            let vel = PianoStageMetrics.normalizeVelocity(note.velocity)
            let sparkNode = sparkNodes[usedSparks]
            sparkNode.isHidden = false
            let radius = 0.28 + vel * 0.24 + 0.04 * sin(pulsePhase + Float(note.midi))
            sparkNode.simdPosition = SIMD3<Float>(spec.x, spec.isBlack ? 0.065 : 0.045, 0.01)
            sparkNode.simdScale = SIMD3<Float>(radius, radius, 1.0)

            let mat = sparkMaterials[usedSparks]
            mat.diffuse.contents = sparkImage
            mat.multiply.contents = note.hand == .right
                ? UIColor(red: 0.992, green: 0.855, blue: 0.365, alpha: 1.0)
                : UIColor(red: 0.490, green: 0.827, blue: 0.988, alpha: 1.0)
            mat.transparency = CGFloat(0.55 + vel * 0.40)
            usedSparks += 1
        }
        while usedSparks < Self.sparkPoolSize {
            if !sparkNodes[usedSparks].isHidden {
                sparkNodes[usedSparks].isHidden = true
            }
            usedSparks += 1
        }
    }

    // MARK: - Grid Lines

    private func updateGridLines(currentBeat: Double, speedUnit: Float, songMeta: SongCatalogEntry) {
        let beatsPerMeasure = max(1.0, Double(songMeta.timeSignature.numerator) * (4.0 / Double(max(1, songMeta.timeSignature.denominator))))
        let pickup = max(0.0, songMeta.pickupBeats ?? 0.0)
        let visibleBeats = Double(Self.runwayLength / speedUnit)

        let firstBeatIndex = Int(ceil(currentBeat))
        let lastBeatIndex = Int(floor(currentBeat + visibleBeats))

        var usedMeasures = 0
        var usedBeats = 0

        if firstBeatIndex <= lastBeatIndex {
            for b in firstBeatIndex...lastBeatIndex {
                let beatPos = Double(b)
                let dist = Float((beatPos - currentBeat) * Double(speedUnit))
                if dist < 0 || dist > Self.runwayLength { continue }

                let shifted = beatPos - pickup
                let isMeasure = shifted >= -1e-4 && abs(shifted.truncatingRemainder(dividingBy: beatsPerMeasure)) < 0.02
                let fade = min(1.0, max(0.0, (Self.runwayLength - dist) / 2.0))

                if isMeasure && usedMeasures < Self.measureLinePoolSize {
                    let line = measureLineNodes[usedMeasures]
                    line.isHidden = false
                    line.simdPosition = SIMD3<Float>(0, 0.005, -dist)
                    line.opacity = CGFloat(0.30 * fade)
                    usedMeasures += 1
                } else if !isMeasure && usedBeats < Self.beatLinePoolSize {
                    let line = beatLineNodes[usedBeats]
                    line.isHidden = false
                    line.simdPosition = SIMD3<Float>(0, 0.003, -dist)
                    line.opacity = CGFloat(0.13 * fade)
                    usedBeats += 1
                }
            }
        }

        while usedMeasures < Self.measureLinePoolSize {
            measureLineNodes[usedMeasures].isHidden = true
            usedMeasures += 1
        }
        while usedBeats < Self.beatLinePoolSize {
            beatLineNodes[usedBeats].isHidden = true
            usedBeats += 1
        }
    }

    // MARK: - Binary Search & Badge Formatting

    private func firstIndexWhereStartAtLeast(notes: [NoteEvent], targetBeat: Double) -> Int {
        var lo = 0
        var hi = notes.count
        while lo < hi {
            let mid = (lo + hi) >> 1
            if notes[mid].startBeat < targetBeat {
                lo = mid + 1
            } else {
                hi = mid
            }
        }
        return lo
    }

    private func formatBadgeText(
        note: NoteEvent,
        mode: NoteBadgeMode,
        preferFlats: Bool,
        rootPc: Int
    ) -> String {
        switch mode {
        case .finger:
            let clamped = max(1, min(5, note.finger))
            return "\(clamped)"
        case .solfege:
            return PianoStageMetrics.solfegeLabel(note.midi, preferFlats: preferFlats, rootPc: rootPc)
        case .note:
            return PianoStageMetrics.noteLabel(note.midi, preferFlats: preferFlats)
        case .jianpu:
            return PianoStageMetrics.jianpuLabel(note.midi, preferFlats: preferFlats, rootPc: rootPc)
        case .none:
            return ""
        }
    }

    private func materialForIndex(_ index: Int) -> SCNMaterial {
        switch index {
        case 0: return lhIdleMat
        case 1: return lhActiveMat
        case 2: return rhIdleMat
        default: return rhActiveMat
        }
    }

    // MARK: - Construction

    private func configureBarMaterials() {
        // Right hand idle: rich amber gold (#f59e0b)
        rhIdleMat.lightingModel = .phong
        rhIdleMat.diffuse.contents = UIColor(red: 0.961, green: 0.620, blue: 0.043, alpha: 1.0)
        rhIdleMat.emission.contents = UIColor(red: 0.850, green: 0.467, blue: 0.024, alpha: 1.0)
        rhIdleMat.emission.intensity = 0.48
        rhIdleMat.specular.contents = UIColor(red: 1.0, green: 0.93, blue: 0.68, alpha: 1.0)
        rhIdleMat.shininess = 68.0

        // Right hand striking: bright champagne-amber glow (#fcd34d)
        rhActiveMat.lightingModel = .phong
        rhActiveMat.diffuse.contents = UIColor(red: 0.988, green: 0.827, blue: 0.302, alpha: 1.0)
        rhActiveMat.emission.contents = UIColor(red: 0.992, green: 0.855, blue: 0.365, alpha: 1.0)
        rhActiveMat.emission.intensity = 0.92
        rhActiveMat.specular.contents = UIColor.white
        rhActiveMat.shininess = 96.0

        // Left hand idle: luminous sky blue (#38bdf8)
        lhIdleMat.lightingModel = .phong
        lhIdleMat.diffuse.contents = UIColor(red: 0.220, green: 0.741, blue: 0.973, alpha: 1.0)
        lhIdleMat.emission.contents = UIColor(red: 0.055, green: 0.560, blue: 0.840, alpha: 1.0)
        lhIdleMat.emission.intensity = 0.48
        lhIdleMat.specular.contents = UIColor(red: 0.82, green: 0.94, blue: 1.0, alpha: 1.0)
        lhIdleMat.shininess = 68.0

        // Left hand striking: bright ice-cyan glow (#7dd3fc)
        lhActiveMat.lightingModel = .phong
        lhActiveMat.diffuse.contents = UIColor(red: 0.490, green: 0.827, blue: 0.988, alpha: 1.0)
        lhActiveMat.emission.contents = UIColor(red: 0.560, green: 0.875, blue: 0.995, alpha: 1.0)
        lhActiveMat.emission.intensity = 0.92
        lhActiveMat.specular.contents = UIColor.white
        lhActiveMat.shininess = 96.0
    }

    private func buildBackdrop() {
        let runwayW = CGFloat(PianoStageMetrics.keyboardTotalWidth + 0.30)
        let plane = SCNPlane(width: runwayW, height: CGFloat(Self.runwayLength))
        let mat = SCNMaterial()
        mat.lightingModel = .constant
        mat.diffuse.contents = createBackdropImage()
        mat.isDoubleSided = true
        plane.materials = [mat]

        let node = SCNNode(geometry: plane)
        node.name = "WaterfallBackdrop"
        node.eulerAngles = SCNVector3(-Float.pi * 0.5, 0, 0)
        node.simdPosition = SIMD3<Float>(0, -0.02, -Self.runwayLength * 0.5)
        node.renderingOrder = 0
        runwayNode.addChildNode(node)
    }

    private func buildStrikeLine() {
        let totalW = CGFloat(PianoStageMetrics.keyboardTotalWidth)
        let railGeo = SCNBox(width: totalW + 0.12, height: 0.022, length: 0.036, chamferRadius: 0.005)
        strikeRailMaterial.lightingModel = .constant
        strikeRailMaterial.diffuse.contents = UIColor(red: 0.992, green: 0.902, blue: 0.541, alpha: 1.0) // #fde68a
        strikeRailMaterial.blendMode = .add
        strikeRailMaterial.writesToDepthBuffer = false
        strikeRailMaterial.transparency = 0.72
        railGeo.materials = [strikeRailMaterial]

        let railNode = SCNNode(geometry: railGeo)
        railNode.simdPosition = SIMD3<Float>(0, 0.020, 0.0)
        railNode.renderingOrder = 3
        runwayNode.addChildNode(railNode)

        let haloGeo = SCNPlane(width: totalW + 0.25, height: 0.28)
        strikeHaloMaterial.lightingModel = .constant
        strikeHaloMaterial.diffuse.contents = sparkImage
        strikeHaloMaterial.multiply.contents = UIColor(red: 0.961, green: 0.620, blue: 0.043, alpha: 1.0)
        strikeHaloMaterial.blendMode = .add
        strikeHaloMaterial.writesToDepthBuffer = false
        strikeHaloMaterial.transparency = 0.26
        haloGeo.materials = [strikeHaloMaterial]

        let haloNode = SCNNode(geometry: haloGeo)
        haloNode.eulerAngles = SCNVector3(-Float.pi * 0.5, 0, 0)
        haloNode.simdPosition = SIMD3<Float>(0, 0.010, -0.02)
        haloNode.renderingOrder = 2
        runwayNode.addChildNode(haloNode)
    }

    private func buildBarPool() {
        // Rounded-top extruded unit bar: X in [-0.5, 0.5], Y in [0, 1], Z in [-0.5, 0.5]
        let path = UIBezierPath()
        let hw: CGFloat = 0.5
        let b: CGFloat = 0.14
        path.move(to: CGPoint(x: -hw, y: 0))
        path.addLine(to: CGPoint(x: hw, y: 0))
        path.addLine(to: CGPoint(x: hw, y: 1.0 - b * 1.4))
        path.addQuadCurve(to: CGPoint(x: hw - b, y: 1.0), controlPoint: CGPoint(x: hw, y: 1.0))
        path.addLine(to: CGPoint(x: -hw + b, y: 1.0))
        path.addQuadCurve(to: CGPoint(x: -hw, y: 1.0 - b * 1.4), controlPoint: CGPoint(x: -hw, y: 1.0))
        path.close()

        let templateShape = SCNShape(path: path, extrusionDepth: 1.0)
        templateShape.chamferRadius = 0.0

        barNodes.reserveCapacity(Self.barPoolSize)
        barMaterialsCurrent = Array(repeating: 0, count: Self.barPoolSize)

        for idx in 0..<Self.barPoolSize {
            let geom = templateShape.copy() as! SCNShape
            geom.materials = [lhIdleMat]
            let node = SCNNode(geometry: geom)
            node.name = "WaterfallBar_\(idx)"
            node.isHidden = true
            node.castsShadow = false
            node.renderingOrder = 1
            runwayNode.addChildNode(node)
            barNodes.append(node)
        }
    }

    private func buildBadgePool() {
        let templatePlane = SCNPlane(width: 1.0, height: 1.0)
        let billboardConstraint = SCNBillboardConstraint()
        billboardConstraint.freeAxes = [.X, .Y]

        badgeNodes.reserveCapacity(Self.badgePoolSize)
        badgeMaterials.reserveCapacity(Self.badgePoolSize)
        badgeAssignedKeys = Array(repeating: "", count: Self.badgePoolSize)

        for idx in 0..<Self.badgePoolSize {
            let plane = templatePlane.copy() as! SCNPlane
            let mat = SCNMaterial()
            mat.lightingModel = .constant
            mat.writesToDepthBuffer = false
            mat.readsFromDepthBuffer = true
            plane.materials = [mat]

            let node = SCNNode(geometry: plane)
            node.name = "WaterfallBadge_\(idx)"
            node.constraints = [billboardConstraint]
            node.isHidden = true
            node.renderingOrder = 6
            runwayNode.addChildNode(node)

            badgeNodes.append(node)
            badgeMaterials.append(mat)
        }
    }

    private func buildGridLinePools() {
        let totalW = CGFloat(PianoStageMetrics.keyboardTotalWidth + 0.18)

        let measureMat = SCNMaterial()
        measureMat.lightingModel = .constant
        measureMat.diffuse.contents = UIColor(red: 0.996, green: 0.953, blue: 0.780, alpha: 1.0) // #fef3c7
        measureMat.writesToDepthBuffer = false

        let beatMat = SCNMaterial()
        beatMat.lightingModel = .constant
        beatMat.diffuse.contents = UIColor(red: 0.580, green: 0.639, blue: 0.722, alpha: 1.0) // #94a3b8
        beatMat.writesToDepthBuffer = false

        let measureGeo = SCNPlane(width: totalW, height: 0.030)
        measureGeo.materials = [measureMat]

        let beatGeo = SCNPlane(width: totalW, height: 0.014)
        beatGeo.materials = [beatMat]

        measureLineNodes.reserveCapacity(Self.measureLinePoolSize)
        for _ in 0..<Self.measureLinePoolSize {
            let node = SCNNode(geometry: measureGeo)
            node.eulerAngles = SCNVector3(-Float.pi * 0.5, 0, 0)
            node.isHidden = true
            node.renderingOrder = 1
            runwayNode.addChildNode(node)
            measureLineNodes.append(node)
        }

        beatLineNodes.reserveCapacity(Self.beatLinePoolSize)
        for _ in 0..<Self.beatLinePoolSize {
            let node = SCNNode(geometry: beatGeo)
            node.eulerAngles = SCNVector3(-Float.pi * 0.5, 0, 0)
            node.isHidden = true
            node.renderingOrder = 1
            runwayNode.addChildNode(node)
            beatLineNodes.append(node)
        }
    }

    private func buildSparkPool() {
        let planeTemplate = SCNPlane(width: 1.0, height: 1.0)
        let billboard = SCNBillboardConstraint()
        billboard.freeAxes = [.X, .Y]

        sparkNodes.reserveCapacity(Self.sparkPoolSize)
        sparkMaterials.reserveCapacity(Self.sparkPoolSize)

        for idx in 0..<Self.sparkPoolSize {
            let plane = planeTemplate.copy() as! SCNPlane
            let mat = SCNMaterial()
            mat.lightingModel = .constant
            mat.diffuse.contents = sparkImage
            mat.blendMode = .add
            mat.writesToDepthBuffer = false
            plane.materials = [mat]

            let node = SCNNode(geometry: plane)
            node.name = "WaterfallSpark_\(idx)"
            node.constraints = [billboard]
            node.isHidden = true
            node.renderingOrder = 5
            runwayNode.addChildNode(node)

            sparkNodes.append(node)
            sparkMaterials.append(mat)
        }
    }

    // MARK: - Procedural Textures

    private func createBackdropImage() -> UIImage {
        let size = CGSize(width: 1024, height: 256)
        let renderer = UIGraphicsImageRenderer(size: size)
        return renderer.image { ctx in
            let cg = ctx.cgContext

            // Deep obsidian concert backdrop gradient
            let colorSpace = CGColorSpaceCreateDeviceRGB()
            let colors = [
                UIColor(red: 0.035, green: 0.047, blue: 0.078, alpha: 1.0).cgColor, // #090c14
                UIColor(red: 0.039, green: 0.051, blue: 0.086, alpha: 1.0).cgColor, // #0a0d16
                UIColor(red: 0.024, green: 0.031, blue: 0.055, alpha: 1.0).cgColor, // #06080e
            ] as CFArray
            if let gradient = CGGradient(colorsSpace: colorSpace, colors: colors, locations: [0.0, 0.55, 1.0]) {
                cg.drawLinearGradient(
                    gradient,
                    start: CGPoint(x: 0, y: 0),
                    end: CGPoint(x: 0, y: size.height),
                    options: []
                )
            }

            let runwayW = PianoStageMetrics.keyboardTotalWidth + 0.30
            let halfW = runwayW * 0.5
            func toPxX(_ worldX: Float) -> CGFloat {
                CGFloat((worldX + halfW) / runwayW) * size.width
            }

            // Subtle dark lane tints aligned behind black keys
            cg.setFillColor(UIColor(red: 0.012, green: 0.020, blue: 0.039, alpha: 0.44).cgColor)
            for spec in PianoStageMetrics.allKeySpecs where spec.isBlack {
                let laneW = spec.width * 0.98
                let x0 = toPxX(spec.x - laneW * 0.5)
                let x1 = toPxX(spec.x + laneW * 0.5)
                cg.fill(CGRect(x: x0, y: 0, width: max(1.0, x1 - x0), height: size.height))
            }

            // Delicate C-octave vertical divider hairlines
            cg.setFillColor(UIColor(red: 0.580, green: 0.639, blue: 0.722, alpha: 0.16).cgColor)
            for spec in PianoStageMetrics.allKeySpecs where !spec.isBlack && (spec.midi % 12 == 0) {
                let cx = spec.x - spec.width * 0.5 - 0.006
                let x0 = toPxX(cx)
                cg.fill(CGRect(x: x0, y: 0, width: 1.5, height: size.height))
            }
        }
    }

    private static func createSparkImage() -> UIImage {
        let size = CGSize(width: 128, height: 128)
        let renderer = UIGraphicsImageRenderer(size: size)
        return renderer.image { ctx in
            let cg = ctx.cgContext
            cg.clear(CGRect(origin: .zero, size: size))
            let colorSpace = CGColorSpaceCreateDeviceRGB()
            let colors = [
                UIColor(white: 1.0, alpha: 1.0).cgColor,
                UIColor(white: 1.0, alpha: 0.72).cgColor,
                UIColor(white: 1.0, alpha: 0.20).cgColor,
                UIColor(white: 1.0, alpha: 0.0).cgColor,
            ] as CFArray
            if let grad = CGGradient(colorsSpace: colorSpace, colors: colors, locations: [0.0, 0.30, 0.66, 1.0]) {
                let center = CGPoint(x: 64, y: 64)
                cg.drawRadialGradient(grad, startCenter: center, startRadius: 2, endCenter: center, endRadius: 64, options: [])
            }
        }
    }

    private func badgeTexture(for cacheKey: String, hand: Hand, text: String) -> (image: UIImage, aspect: Float) {
        if let existing = badgeTextureCache[cacheKey] {
            return existing
        }
        if badgeTextureCache.count >= maxCachedBadges {
            badgeTextureCache.removeAll(keepingCapacity: true)
        }

        let isRight = hand == .right
        let heightPx: CGFloat = 96
        let fontSize: CGFloat = text.count <= 1 ? 52 : (text.count <= 2 ? 42 : 34)
        let font = UIFont.systemFont(ofSize: fontSize, weight: .heavy)
        let attrs: [NSAttributedString.Key: Any] = [
            .font: font,
            .foregroundColor: isRight
                ? UIColor(red: 0.996, green: 0.953, blue: 0.780, alpha: 1.0)
                : UIColor(red: 0.878, green: 0.949, blue: 0.996, alpha: 1.0),
        ]
        let textSize = (text as NSString).size(withAttributes: attrs)
        let widthPx = max(heightPx, min(240, ceil(textSize.width + 44)))
        let size = CGSize(width: widthPx, height: heightPx)

        let renderer = UIGraphicsImageRenderer(size: size)
        let image = renderer.image { ctx in
            let cg = ctx.cgContext
            cg.clear(CGRect(origin: .zero, size: size))

            let insetRect = CGRect(origin: .zero, size: size).insetBy(dx: 6, dy: 6)
            let pillPath = UIBezierPath(roundedRect: insetRect, cornerRadius: insetRect.height * 0.5)

            let fillColor = isRight
                ? UIColor(red: 0.110, green: 0.067, blue: 0.012, alpha: 0.90)
                : UIColor(red: 0.016, green: 0.086, blue: 0.133, alpha: 0.90)
            fillColor.setFill()
            pillPath.fill()

            let strokeColor = isRight
                ? UIColor(red: 0.992, green: 0.878, blue: 0.278, alpha: 0.95)
                : UIColor(red: 0.490, green: 0.827, blue: 0.988, alpha: 0.95)
            strokeColor.setStroke()
            pillPath.lineWidth = 5.0
            pillPath.stroke()

            let textRect = CGRect(
                x: (size.width - textSize.width) * 0.5,
                y: (size.height - textSize.height) * 0.5,
                width: textSize.width,
                height: textSize.height
            )
            (text as NSString).draw(in: textRect, withAttributes: attrs)
        }

        let entry = (image: image, aspect: Float(widthPx / heightPx))
        badgeTextureCache[cacheKey] = entry
        return entry
    }
}
