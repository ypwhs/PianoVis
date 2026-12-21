import Foundation
import SceneKit
import simd

/// Drives left and right 25-bone crystal translucent pianist hands over the 88-key grand piano
/// using PianoVis's coupled-arch analytical 3-segment finger IK solver, key-surface clearance,
/// two-hand separation + crossover stagger, and dark/light theme sync.
final class TranslucentHands3DNode: SCNNode {
    private static let handScale: Float = GLBHandLoader.handScale
    private static let invHandScale: Float = 1.0 / GLBHandLoader.handScale

    // Calibrated knuckle-aligned finger X spread offsets (RH; mirrored for LH)
    private static let fingerSpreadX: [Int: Float] = [
        1: -2.55 * PianoStageMetrics.whiteKeyPitch,
        2: -0.95 * PianoStageMetrics.whiteKeyPitch,
        3: 0.15 * PianoStageMetrics.whiteKeyPitch,
        4: 1.15 * PianoStageMetrics.whiteKeyPitch,
        5: 2.05 * PianoStageMetrics.whiteKeyPitch,
    ]

    // Natural resting Z landing offsets inward from keyFrontZ on white keys
    private static let whiteStrikeZOffset: [Int: Float] = [
        1: -0.14, // z = +0.60
        2: -0.34, // z = +0.40
        3: -0.38, // z = +0.36
        4: -0.34, // z = +0.40
        5: -0.24, // z = +0.50
    ]

    // Natural relaxed pianist C-arch resting tip offsets relative to each knuckle (aligned meters, matches Web REST_CURVE_LOCAL)
    private static let restCurveLocal: [Int: SIMD3<Float>] = [
        1: SIMD3<Float>(0.018, -0.006, -0.077),
        2: SIMD3<Float>(-0.004, -0.013, -0.075),
        3: SIMD3<Float>(-0.008, -0.014, -0.080),
        4: SIMD3<Float>(-0.016, -0.013, -0.074),
        5: SIMD3<Float>(-0.016, -0.009, -0.060),
    ]

    // Active fingertip pad elevation above depressed key surface (scene units)
    private static let activeTipYPad: [Int: Float] = [
        1: 0.090,
        2: 0.080,
        3: 0.090,
        4: 0.085,
        5: 0.068,
    ]

    // Physical fingertip skin radii for idle key-surface clearance
    private static let fingerTipSkinRadius: [Int: Float] = [
        1: 0.105,
        2: 0.094,
        3: 0.105,
        4: 0.100,
        5: 0.078,
    ]

    private static let idleMaxSplayRad: [Int: Float] = [
        1: 24.0 * .pi / 180.0,
        2: 14.0 * .pi / 180.0,
        3: 12.0 * .pi / 180.0,
        4: 14.0 * .pi / 180.0,
        5: 18.0 * .pi / 180.0,
    ]

    private static let activeMaxSplayRad: [Int: Float] = [
        1: 50.0 * .pi / 180.0,
        2: 27.0 * .pi / 180.0,
        3: 26.0 * .pi / 180.0,
        4: 27.0 * .pi / 180.0,
        5: 33.0 * .pi / 180.0,
    ]

    private static let minPalmSeparationX: Float = PianoStageMetrics.whiteKeyPitch * 7.6 // ~1.839 units
    private static let crossingLiftY: Float = 0.40
    private static let crossingUpperShiftZ: Float = -0.16
    private static let crossingLowerShiftZ: Float = 0.08

    private final class FingerChain {
        let finger: Int
        let isThumb: Bool
        let bones: [SCNNode] // 4 nodes: proximal(j0), intermediate(j1), distal(j2), tip(j3)
        let restPosArm: [SIMD3<Float>]
        let restQuatArm: [simd_quatf]
        let restPosAligned: [SIMD3<Float>]
        let restDirAligned: [SIMD3<Float>]
        let lengths: (Float, Float, Float)
        let gamma: Float
        let uMax: Float
        let reachLut: [Float]
        let restYaw: Float

        var currentTipLocal: SIMD3<Float>
        var targetTipLocal: SIMD3<Float>
        var isActive: Bool = false

        init?(finger: Int, loaded: LoadedHandRig) {
            guard let names = GLBHandLoader.fingerBoneNames[finger], names.count == 4 else { return nil }
            var foundBones: [SCNNode] = []
            for boneName in names {
                guard let node = loaded.bonesByName[boneName] else { return nil }
                foundBones.append(node)
            }
            self.finger = finger
            self.isThumb = finger == 1
            self.bones = foundBones

            let rPosArm = foundBones.map { $0.simdPosition }
            let rQuatArm = foundBones.map { simd_normalize($0.simdOrientation) }
            self.restPosArm = rPosArm
            self.restQuatArm = rQuatArm

            let alignQ = loaded.restAlignOrientation
            let wristP = loaded.wristRestPosition
            let rPosAligned = rPosArm.map { alignQ.act($0 - wristP) }
            self.restPosAligned = rPosAligned

            let v0 = rPosAligned[1] - rPosAligned[0]
            let v1 = rPosAligned[2] - rPosAligned[1]
            let v2 = rPosAligned[3] - rPosAligned[2]
            let l0 = max(0.001, simd_length(v0))
            let l1 = max(0.001, simd_length(v1))
            let l2 = max(0.001, simd_length(v2))
            self.lengths = (l0, l1, l2)
            self.restDirAligned = [v0 / l0, v1 / l1, v2 / l2]

            let tipSpan = rPosAligned[3] - rPosAligned[0]
            self.restYaw = atan2(tipSpan.x, -tipSpan.z)

            let gammaVal: Float = finger == 1 ? 0.40 : (finger == 5 ? 0.42 : 0.46)
            let maxRad = min(
                (finger == 1 ? 52.0 : 72.0) * Float.pi / 180.0,
                (Float.pi / (1.0 + gammaVal)) * 0.92
            )
            self.gamma = gammaVal
            self.uMax = maxRad

            var lut = [Float](repeating: 0, count: 65)
            for k in 0...64 {
                let uk = (maxRad * Float(k)) / 64.0
                let uk2 = (1.0 + gammaVal) * uk
                let ax = l0 + l1 * cos(uk) + l2 * cos(uk2)
                let ay = -(l1 * sin(uk) + l2 * sin(uk2))
                lut[k] = hypot(ax, ay)
            }
            self.reachLut = lut

            let sign: Float = loaded.hand == .right ? 1.0 : -1.0
            let curve = TranslucentHands3DNode.restCurveLocal[finger] ?? SIMD3<Float>(0, -0.013, -0.075)
            let initialTip = SIMD3<Float>(
                rPosAligned[0].x + curve.x * (-sign),
                rPosAligned[0].y + curve.y,
                rPosAligned[0].z + curve.z
            )
            self.currentTipLocal = initialTip
            self.targetTipLocal = initialTip
        }
    }

    private final class HandRigState {
        let hand: Hand
        let sign: Float // +1 right, -1 left
        let loaded: LoadedHandRig
        let palmNode: SCNNode
        let chains: [FingerChain]

        var palmPosition: SIMD3<Float>
        var targetPalmPosition: SIMD3<Float>
        var currentPitch: Float = 0.04
        var targetPitch: Float = 0.04
        var currentYaw: Float = 0.0
        var targetYaw: Float = 0.0
        var currentRoll: Float = 0.0
        var targetRoll: Float = 0.0
        var currentSpreadX: Float = 1.0
        var targetSpreadX: Float = 1.0
        var currentOpacity: Float = 0.85
        var currentRimBoost: Float = 0.0
        var weightDip: Float = 0.0
        var lastActiveCount: Int = 0

        init(hand: Hand, loaded: LoadedHandRig) {
            self.hand = hand
            self.sign = hand == .right ? 1.0 : -1.0
            self.loaded = loaded

            let pNode = SCNNode()
            pNode.name = "HandPalm_\(hand.rawValue)"
            pNode.addChildNode(loaded.armatureNode)
            self.palmNode = pNode

            var builtChains: [FingerChain] = []
            for f in 1...5 {
                if let chain = FingerChain(finger: f, loaded: loaded) {
                    builtChains.append(chain)
                }
            }
            self.chains = builtChains

            let startX: Float = hand == .right ? 0.65 : -1.35
            let startPos = SIMD3<Float>(
                startX,
                PianoStageMetrics.whiteKeyTopY + 0.58,
                PianoStageMetrics.keyFrontZ + 1.44
            )
            self.palmPosition = startPos
            self.targetPalmPosition = startPos
            pNode.simdPosition = startPos
        }
    }

    private let leftRig: HandRigState
    private let rightRig: HandRigState
    private var idleBreathPhase: Float = 0

    // Reusable per-frame scratch buffers (zero heap allocation inside update loop)
    private var leftActiveScratch: [NoteEvent] = []
    private var rightActiveScratch: [NoteEvent] = []
    private var leftUpcomingScratch: [NoteEvent] = []
    private var rightUpcomingScratch: [NoteEvent] = []

    override init() {
        let leftLoaded = GLBHandLoader.loadHand(hand: .left)
        let rightLoaded = GLBHandLoader.loadHand(hand: .right)
        self.leftRig = HandRigState(hand: .left, loaded: leftLoaded)
        self.rightRig = HandRigState(hand: .right, loaded: rightLoaded)

        super.init()
        name = "TranslucentHands3D"
        addChildNode(leftRig.palmNode)
        addChildNode(rightRig.palmNode)

        leftActiveScratch.reserveCapacity(12)
        rightActiveScratch.reserveCapacity(12)
        leftUpcomingScratch.reserveCapacity(12)
        rightUpcomingScratch.reserveCapacity(12)

        applyIdlePose(rig: leftRig)
        applyIdlePose(rig: rightRig)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func setTheme(isDark: Bool) {
        leftRig.loaded.applyTheme(isDark: isDark)
        rightRig.loaded.applyTheme(isDark: isDark)
    }

    /// Snaps hands smoothly toward the song's opening registers when a new song loads.
    func alignToSong(_ song: SongDefinition) {
        var leftSum: Float = 0
        var leftCount = 0
        var rightSum: Float = 0
        var rightCount = 0

        for note in song.score.notes.prefix(24) {
            guard note.midi >= PianoStageMetrics.minMidi, note.midi <= PianoStageMetrics.maxMidi else { continue }
            let x = PianoStageMetrics.keySpec(for: note.midi).x
            if note.hand == .left {
                leftSum += x
                leftCount += 1
            } else {
                rightSum += x
                rightCount += 1
            }
        }

        var leftX = leftCount > 0 ? (leftSum / Float(leftCount)) : -1.35
        var rightX = rightCount > 0 ? (rightSum / Float(rightCount)) : 0.65
        if rightX - leftX < Self.minPalmSeparationX {
            let mid = (leftX + rightX) * 0.5
            leftX = mid - Self.minPalmSeparationX * 0.5
            rightX = mid + Self.minPalmSeparationX * 0.5
        }

        leftRig.palmPosition.x = leftX
        leftRig.targetPalmPosition.x = leftX
        leftRig.palmNode.simdPosition = leftRig.palmPosition

        rightRig.palmPosition.x = rightX
        rightRig.targetPalmPosition.x = rightX
        rightRig.palmNode.simdPosition = rightRig.palmPosition
    }

    // MARK: - 60/120fps Kinematic Update

    func update(
        dt: Float,
        currentBeat: Double,
        allNotes: [NoteEvent],
        activeNotes: [NoteEvent],
        keyboard: PianoKeyboard3DNode,
        settings: VisualizerSettings
    ) {
        let handsEnabled = settings.showHands
        if !handsEnabled && leftRig.currentOpacity < 0.02 && rightRig.currentOpacity < 0.02 {
            isHidden = true
            return
        }
        isHidden = false
        idleBreathPhase += dt * 1.45

        // Partition active notes by hand
        leftActiveScratch.removeAll(keepingCapacity: true)
        rightActiveScratch.removeAll(keepingCapacity: true)
        for note in activeNotes {
            if note.hand == .left {
                leftActiveScratch.append(note)
            } else {
                rightActiveScratch.append(note)
            }
        }

        // Gather near-horizon upcoming notes (next 1.6 beats) for smooth pianist anticipation
        leftUpcomingScratch.removeAll(keepingCapacity: true)
        rightUpcomingScratch.removeAll(keepingCapacity: true)
        let lookaheadEnd = currentBeat + 1.6
        let startIdx = binarySearchStartBeat(notes: allNotes, targetBeat: currentBeat + 0.001)
        var scanIdx = startIdx
        while scanIdx < allNotes.count {
            let note = allNotes[scanIdx]
            if note.startBeat > lookaheadEnd { break }
            if note.hand == .left && leftUpcomingScratch.count < 8 {
                leftUpcomingScratch.append(note)
            } else if note.hand == .right && rightUpcomingScratch.count < 8 {
                rightUpcomingScratch.append(note)
            }
            scanIdx += 1
        }

        let leftVisible = handsEnabled && (settings.handMode == .both || settings.handMode == .left)
        let rightVisible = handsEnabled && (settings.handMode == .both || settings.handMode == .right)

        computeTargetPalmPose(
            rig: leftRig,
            active: leftActiveScratch,
            upcoming: leftUpcomingScratch,
            visible: leftVisible,
            dt: dt
        )
        computeTargetPalmPose(
            rig: rightRig,
            active: rightActiveScratch,
            upcoming: rightUpcomingScratch,
            visible: rightVisible,
            dt: dt
        )

        // Two-hand lateral clearance + vertical/depth crossover stagger
        if leftVisible && rightVisible {
            let gap = rightRig.targetPalmPosition.x - leftRig.targetPalmPosition.x
            if gap < Self.minPalmSeparationX {
                let crossing = gap < PianoStageMetrics.whiteKeyPitch * 0.5
                if crossing && !leftActiveScratch.isEmpty && !rightActiveScratch.isEmpty {
                    let leftIsCrossover = leftActiveScratch.contains { $0.isCrossover == true }
                    if leftIsCrossover {
                        leftRig.targetPalmPosition.y += Self.crossingLiftY
                        leftRig.targetPalmPosition.z += Self.crossingUpperShiftZ
                        rightRig.targetPalmPosition.z += Self.crossingLowerShiftZ
                    } else {
                        rightRig.targetPalmPosition.y += Self.crossingLiftY
                        rightRig.targetPalmPosition.z += Self.crossingUpperShiftZ
                        leftRig.targetPalmPosition.z += Self.crossingLowerShiftZ
                    }
                } else {
                    let push = (Self.minPalmSeparationX - gap) * 0.5
                    if leftActiveScratch.isEmpty && !rightActiveScratch.isEmpty {
                        leftRig.targetPalmPosition.x -= push * 2.0
                    } else if rightActiveScratch.isEmpty && !leftActiveScratch.isEmpty {
                        rightRig.targetPalmPosition.x += push * 2.0
                    } else {
                        let clampedPush = min(PianoStageMetrics.whiteKeyPitch * 0.85, push)
                        leftRig.targetPalmPosition.x -= clampedPush
                        rightRig.targetPalmPosition.x += clampedPush
                    }
                }
            }
        }

        integrateAndSolveHand(
            rig: leftRig,
            active: leftActiveScratch,
            upcoming: leftUpcomingScratch,
            keyboard: keyboard,
            visible: leftVisible,
            dt: dt
        )
        integrateAndSolveHand(
            rig: rightRig,
            active: rightActiveScratch,
            upcoming: rightUpcomingScratch,
            keyboard: keyboard,
            visible: rightVisible,
            dt: dt
        )
    }

    private func computeTargetPalmPose(
        rig: HandRigState,
        active: [NoteEvent],
        upcoming: [NoteEvent],
        visible: Bool,
        dt: Float
    ) {
        guard visible else { return }

        let referenceNotes = active.isEmpty ? upcoming : active
        var blackKeyWeight: Float = 0
        var meanWristX = rig.targetPalmPosition.x
        var minKeyX: Float = 0
        var maxKeyX: Float = 0

        if !referenceNotes.isEmpty {
            var wristXSum: Float = 0
            var weightSum: Float = 0
            minKeyX = Float.greatestFiniteMagnitude
            maxKeyX = -Float.greatestFiniteMagnitude

            for note in referenceNotes {
                guard note.midi >= PianoStageMetrics.minMidi, note.midi <= PianoStageMetrics.maxMidi else { continue }
                let spec = PianoStageMetrics.keySpec(for: note.midi)
                let finger = max(1, min(5, note.finger))
                let fingerOffset = (Self.fingerSpreadX[finger] ?? 0) * rig.sign
                let desiredWristX = spec.x - fingerOffset
                let weight: Float = active.isEmpty ? 0.65 : 1.0
                wristXSum += desiredWristX * weight
                weightSum += weight
                if spec.isBlack { blackKeyWeight += weight }
                if spec.x < minKeyX { minKeyX = spec.x }
                if spec.x > maxKeyX { maxKeyX = spec.x }
            }

            if weightSum > 0 {
                meanWristX = wristXSum / weightSum
                blackKeyWeight /= weightSum
            }
        }

        if active.count > rig.lastActiveCount {
            rig.weightDip = min(0.065, rig.weightDip + 0.038)
        }
        rig.lastActiveCount = active.count
        rig.weightDip *= exp(-dt / 0.11)

        let breathY: Float = active.isEmpty ? (sin(idleBreathPhase + (rig.sign > 0 ? 0.0 : 1.1)) * 0.018) : 0.0
        let baseY: Float = PianoStageMetrics.whiteKeyTopY + (active.isEmpty ? 0.58 : 0.51) + blackKeyWeight * 0.14 - rig.weightDip + breathY
        let baseZ: Float = PianoStageMetrics.keyFrontZ + 1.44 - blackKeyWeight * 0.42

        let halfBoard = PianoStageMetrics.keyboardTotalWidth * 0.5
        rig.targetPalmPosition = SIMD3<Float>(
            max(-halfBoard + 0.3, min(halfBoard - 0.3, meanWristX)),
            baseY,
            baseZ
        )

        let chordSpan = max(0, maxKeyX - minKeyX)
        rig.targetSpreadX = max(1.0, min(1.22, 1.0 + max(0, chordSpan - 1.25) * 0.14))
        rig.targetPitch = active.isEmpty ? 0.06 : (0.02 + blackKeyWeight * 0.04)
        rig.targetRoll = active.isEmpty ? 0.0 : (rig.sign * min(0.08, chordSpan * 0.03))
        rig.targetYaw = max(-0.14, min(0.14, (meanWristX - rig.palmPosition.x) * 0.08))
    }

    private func integrateAndSolveHand(
        rig: HandRigState,
        active: [NoteEvent],
        upcoming: [NoteEvent],
        keyboard: PianoKeyboard3DNode,
        visible: Bool,
        dt: Float
    ) {
        let targetOp: Float = visible ? (active.isEmpty ? 0.72 : 0.90) : 0.0
        let opRate = 1.0 - exp(-dt / 0.14)
        rig.currentOpacity += (targetOp - rig.currentOpacity) * opRate
        rig.palmNode.isHidden = rig.currentOpacity < 0.015
        if rig.palmNode.isHidden { return }

        let targetRimBoost: Float = active.isEmpty ? 0.0 : min(1.0, Float(active.count) * 0.32)
        rig.currentRimBoost += (targetRimBoost - rig.currentRimBoost) * (1.0 - exp(-dt / 0.09))
        rig.loaded.updateGlassUniforms(opacity: rig.currentOpacity, rimBoost: rig.currentRimBoost)

        let posTau: Float = active.isEmpty ? 0.14 : 0.055
        let posRate = 1.0 - exp(-dt / posTau)
        rig.palmPosition += (rig.targetPalmPosition - rig.palmPosition) * posRate

        let rotRate = 1.0 - exp(-dt / 0.09)
        rig.currentPitch += (rig.targetPitch - rig.currentPitch) * rotRate
        rig.currentYaw += (rig.targetYaw - rig.currentYaw) * rotRate
        rig.currentRoll += (rig.targetRoll - rig.currentRoll) * rotRate
        rig.currentSpreadX += (rig.targetSpreadX - rig.currentSpreadX) * rotRate

        let palmQuat = simd_normalize(
            simd_quatf(angle: rig.currentYaw, axis: SIMD3<Float>(0, 1, 0)) *
            simd_quatf(angle: rig.currentPitch, axis: SIMD3<Float>(1, 0, 0)) *
            simd_quatf(angle: rig.currentRoll, axis: SIMD3<Float>(0, 0, 1))
        )
        rig.palmNode.simdPosition = rig.palmPosition
        rig.palmNode.simdOrientation = palmQuat
        rig.palmNode.simdScale = SIMD3<Float>(rig.currentSpreadX, 1.0, 1.0)

        let invPalmQuat = palmQuat.inverse

        // Assign distinct physical fingers 1..5 to active chord notes (resolving duplicates monotonically)
        let activeByFinger = assignDistinctFingers(notes: active, isRight: rig.hand == .right)
        let upcomingByFinger = assignDistinctFingers(notes: upcoming, isRight: rig.hand == .right)

        for chain in rig.chains {
            let f = chain.finger
            if let note = activeByFinger[f],
               note.midi >= PianoStageMetrics.minMidi,
               note.midi <= PianoStageMetrics.maxMidi {
                chain.isActive = true
                let spec = PianoStageMetrics.keySpec(for: note.midi)
                let strikeZ: Float = spec.isBlack
                    ? (PianoStageMetrics.blackKeyCenterZ + 0.14)
                    : (PianoStageMetrics.keyFrontZ + (Self.whiteStrikeZOffset[f] ?? -0.32))
                let strikeY = keyboard.keyTopSurfaceY(for: note.midi) + (Self.activeTipYPad[f] ?? 0.082)
                let worldTarget = SIMD3<Float>(spec.x, strikeY, strikeZ)
                chain.targetTipLocal = worldToAlignedLocal(
                    worldPoint: worldTarget,
                    palmPos: rig.palmPosition,
                    invPalmQuat: invPalmQuat,
                    spreadX: rig.currentSpreadX
                )
            } else if let nextNote = upcomingByFinger[f],
                      nextNote.midi >= PianoStageMetrics.minMidi,
                      nextNote.midi <= PianoStageMetrics.maxMidi {
                chain.isActive = false
                let spec = PianoStageMetrics.keySpec(for: nextNote.midi)
                let strikeZ: Float = spec.isBlack
                    ? (PianoStageMetrics.blackKeyCenterZ + 0.16)
                    : (PianoStageMetrics.keyFrontZ + (Self.whiteStrikeZOffset[f] ?? -0.32))
                let surfaceY = keySurfaceHeightAt(x: spec.x, z: strikeZ, radiusX: 0.085, radiusZ: 0.095)
                let hoverY = max(
                    surfaceY + (Self.fingerTipSkinRadius[f] ?? 0.094) + 0.04,
                    (spec.isBlack
                        ? (PianoStageMetrics.whiteKeyTopY + PianoStageMetrics.blackKeyHeight)
                        : PianoStageMetrics.whiteKeyTopY) + (Self.activeTipYPad[f] ?? 0.082) + 0.13
                )
                let worldHover = SIMD3<Float>(spec.x, hoverY, strikeZ)
                chain.targetTipLocal = worldToAlignedLocal(
                    worldPoint: worldHover,
                    palmPos: rig.palmPosition,
                    invPalmQuat: invPalmQuat,
                    spreadX: rig.currentSpreadX
                )
            } else {
                chain.isActive = false
                let curve = Self.restCurveLocal[f] ?? SIMD3<Float>(0, -0.013, -0.075)
                var restLocal = SIMD3<Float>(
                    chain.restPosAligned[0].x + curve.x * (-rig.sign),
                    chain.restPosAligned[0].y + curve.y,
                    chain.restPosAligned[0].z + curve.z
                )
                // Lift idle fingertip gently if resting curve dips into raised black keys
                let worldRest = alignedLocalToWorld(
                    localPoint: restLocal,
                    palmPos: rig.palmPosition,
                    palmQuat: palmQuat,
                    spreadX: rig.currentSpreadX
                )
                let surfaceY = keySurfaceHeightAt(x: worldRest.x, z: worldRest.z, radiusX: 0.085, radiusZ: 0.095)
                let minSafeY = surfaceY + (Self.fingerTipSkinRadius[f] ?? 0.094) + 0.030
                if worldRest.y < minSafeY {
                    let liftedWorld = SIMD3<Float>(worldRest.x, minSafeY, worldRest.z)
                    restLocal = worldToAlignedLocal(
                        worldPoint: liftedWorld,
                        palmPos: rig.palmPosition,
                        invPalmQuat: invPalmQuat,
                        spreadX: rig.currentSpreadX
                    )
                }
                chain.targetTipLocal = restLocal
            }

            let tipTau: Float = chain.isActive ? 0.026 : 0.075
            let tipRate = 1.0 - exp(-dt / tipTau)
            chain.currentTipLocal += (chain.targetTipLocal - chain.currentTipLocal) * tipRate

            solveAndCommitFingerIK(rig: rig, chain: chain, targetTipAligned: chain.currentTipLocal)
        }
    }

    private func assignDistinctFingers(notes: [NoteEvent], isRight: Bool) -> [NoteEvent?] {
        var assigned: [NoteEvent?] = [nil, nil, nil, nil, nil, nil]
        guard !notes.isEmpty else { return assigned }

        var collisions: [NoteEvent] = []
        for note in notes {
            let f = note.finger
            if f >= 1 && f <= 5 && assigned[f] == nil {
                assigned[f] = note
            } else {
                collisions.append(note)
            }
        }
        if !collisions.isEmpty {
            let sorted = collisions.sorted { isRight ? ($0.midi < $1.midi) : ($0.midi > $1.midi) }
            for note in sorted {
                for candidate in 1...5 where assigned[candidate] == nil {
                    assigned[candidate] = note
                    break
                }
            }
        }
        return assigned
    }

    private func keySurfaceHeightAt(x: Float, z: Float, radiusX: Float, radiusZ: Float) -> Float {
        let featherX: Float = 0.06
        let featherZ: Float = 0.14
        if x < PianoStageMetrics.keyMinX - radiusX - featherX || x > PianoStageMetrics.keyMaxX + radiusX + featherX {
            return 0.0
        }
        if z < PianoStageMetrics.keyBackZ - radiusZ - featherZ || z > PianoStageMetrics.keyFrontZ + radiusZ + featherZ {
            return 0.0
        }

        let zHard = PianoStageMetrics.blackKeyFrontZ + radiusZ
        let zSoft = zHard + featherZ
        var wz: Float = 0.0
        if z <= zHard {
            wz = 1.0
        } else if z < zSoft {
            let t = 1.0 - (z - zHard) / featherZ
            wz = t * t * (3.0 - 2.0 * t)
        }

        if wz > 0.0 {
            let halfW = PianoStageMetrics.blackKeyWidth * 0.5
            let xHard = halfW + radiusX
            let xSoft = xHard + featherX
            var maxW: Float = 0.0
            for bx in PianoStageMetrics.blackKeyXs {
                if bx - x > xSoft { break }
                let dx = abs(x - bx)
                if dx <= xHard {
                    maxW = 1.0
                    break
                }
                if dx < xSoft {
                    let t = 1.0 - (dx - xHard) / featherX
                    let wx = t * t * (3.0 - 2.0 * t)
                    if wx > maxW { maxW = wx }
                }
            }
            if maxW > 0.0 {
                return PianoStageMetrics.whiteKeyTopY + PianoStageMetrics.blackKeyHeight * (maxW * wz)
            }
        }
        return PianoStageMetrics.whiteKeyTopY
    }

    private func applyIdlePose(rig: HandRigState) {
        for chain in rig.chains {
            solveAndCommitFingerIK(rig: rig, chain: chain, targetTipAligned: chain.currentTipLocal)
        }
    }

    private func worldToAlignedLocal(
        worldPoint: SIMD3<Float>,
        palmPos: SIMD3<Float>,
        invPalmQuat: simd_quatf,
        spreadX: Float
    ) -> SIMD3<Float> {
        let localScene = invPalmQuat.act(worldPoint - palmPos)
        return SIMD3<Float>(
            localScene.x / (Self.handScale * max(0.5, spreadX)),
            localScene.y * Self.invHandScale,
            localScene.z * Self.invHandScale
        )
    }

    private func alignedLocalToWorld(
        localPoint: SIMD3<Float>,
        palmPos: SIMD3<Float>,
        palmQuat: simd_quatf,
        spreadX: Float
    ) -> SIMD3<Float> {
        let scaled = SIMD3<Float>(
            localPoint.x * Self.handScale * spreadX,
            localPoint.y * Self.handScale,
            localPoint.z * Self.handScale
        )
        return palmPos + palmQuat.act(scaled)
    }

    // MARK: - Coupled-Arch 3-Segment Analytical Finger IK

    private func solveAndCommitFingerIK(
        rig: HandRigState,
        chain: FingerChain,
        targetTipAligned: SIMD3<Float>
    ) {
        let j0 = chain.restPosAligned[0]
        let delta = targetTipAligned - j0
        let l0 = chain.lengths.0
        let l1 = chain.lengths.1
        let l2 = chain.lengths.2
        let totalLen = l0 + l1 + l2
        let maxTotal = totalLen * 0.996
        let minTotal = chain.reachLut[64]

        let rawYaw = atan2(delta.x, max(0.004, -delta.z))
        let maxSplay = chain.isActive
            ? (Self.activeMaxSplayRad[chain.finger] ?? 0.45)
            : (Self.idleMaxSplayRad[chain.finger] ?? 0.24)
        let yawOffset = max(-maxSplay, min(maxSplay, rawYaw - chain.restYaw))
        let yaw = chain.restYaw + yawOffset

        let sinY = sin(yaw)
        let cosY = cos(yaw)
        let forwardDir = SIMD3<Float>(sinY, 0, -cosY)
        let upDir = SIMD3<Float>(0, 1, 0)

        var sFwd = simd_dot(delta, forwardDir)
        let minFwd: Float = chain.isActive ? 0.008 : 0.022
        if !chain.isThumb && sFwd < minFwd {
            sFwd = minFwd
        }
        var sUp = delta.y

        var rTotal = hypot(sFwd, sUp)
        if rTotal > maxTotal {
            let k = maxTotal / max(1e-5, rTotal)
            sFwd *= k
            sUp *= k
            rTotal = maxTotal
        } else if rTotal < minTotal {
            if rTotal < 1e-4 {
                sFwd = minTotal * 0.85
                sUp = -minTotal * 0.52
            } else {
                let k = minTotal / rTotal
                sFwd *= k
                sUp *= k
            }
            rTotal = minTotal
        }

        let gamma = chain.gamma
        let uMax = chain.uMax
        var u: Float = 0
        if rTotal < totalLen * 0.9995 {
            if rTotal <= chain.reachLut[64] {
                u = uMax
            } else {
                var loI = 0
                var hiI = 64
                while hiI - loI > 1 {
                    let midI = (loI + hiI) >> 1
                    if chain.reachLut[midI] > rTotal {
                        loI = midI
                    } else {
                        hiI = midI
                    }
                }
                var lo = (uMax * Float(loI)) / 64.0
                var hi = (uMax * Float(hiI)) / 64.0
                let rLo = chain.reachLut[loI]
                let rHi = chain.reachLut[hiI]
                let denom = rLo - rHi
                var mid = denom > 1e-7 ? lo + ((rLo - rTotal) / denom) * (hi - lo) : 0.5 * (lo + hi)
                for _ in 0..<2 {
                    let mid2 = (1.0 + gamma) * mid
                    let ax = l0 + l1 * cos(mid) + l2 * cos(mid2)
                    let ay = -(l1 * sin(mid) + l2 * sin(mid2))
                    if hypot(ax, ay) > rTotal {
                        lo = mid
                    } else {
                        hi = mid
                    }
                    mid = 0.5 * (lo + hi)
                }
                u = mid
            }
        }

        let u2 = (1.0 + gamma) * u
        let archX = l0 + l1 * cos(u) + l2 * cos(u2)
        let archY = -(l1 * sin(u) + l2 * sin(u2))

        let psi = atan2(sUp, sFwd)
        var theta0 = psi - atan2(archY, archX)
        let maxTheta0: Float = 44.0 * .pi / 180.0
        let minTheta0: Float = -72.0 * .pi / 180.0
        if !chain.isActive {
            theta0 = max(minTheta0, min(maxTheta0, theta0))
        } else if theta0 < minTheta0 {
            theta0 = minTheta0
        }
        let theta1 = theta0 - u
        let theta2 = theta0 - u2

        let j1Fwd = l0 * cos(theta0)
        let j1Up = l0 * sin(theta0)
        let j2Fwd = j1Fwd + l1 * cos(theta1)
        let j2Up = j1Up + l1 * sin(theta1)
        let tipFwd = j2Fwd + l2 * cos(theta2)
        let tipUp = j2Up + l2 * sin(theta2)

        let j1 = j0 + forwardDir * j1Fwd + upDir * j1Up
        let j2 = j0 + forwardDir * j2Fwd + upDir * j2Up
        let tip = j0 + forwardDir * tipFwd + upDir * tipUp

        let dir0 = simd_normalize(j1 - j0)
        let dir1 = simd_normalize(j2 - j1)
        let dir2 = simd_normalize(tip - j2)

        let delta0 = shortestArcQuaternion(from: chain.restDirAligned[0], to: dir0)
        let delta1 = shortestArcQuaternion(from: chain.restDirAligned[1], to: dir1)
        let delta2 = shortestArcQuaternion(from: chain.restDirAligned[2], to: dir2)

        applyBoneTransform(rig: rig, chain: chain, index: 0, posAligned: j0, deltaAligned: delta0)
        applyBoneTransform(rig: rig, chain: chain, index: 1, posAligned: j1, deltaAligned: delta1)
        applyBoneTransform(rig: rig, chain: chain, index: 2, posAligned: j2, deltaAligned: delta2)
        applyBoneTransform(rig: rig, chain: chain, index: 3, posAligned: tip, deltaAligned: delta2)
    }

    private func applyBoneTransform(
        rig: HandRigState,
        chain: FingerChain,
        index: Int,
        posAligned: SIMD3<Float>,
        deltaAligned: simd_quatf
    ) {
        let bone = chain.bones[index]
        if index != 0 {
            bone.simdPosition = rig.loaded.wristRestOrientation.act(posAligned) + rig.loaded.wristRestPosition
        }
        let worldQuat = simd_normalize(
            rig.loaded.wristRestOrientation *
            deltaAligned *
            rig.loaded.restAlignOrientation *
            chain.restQuatArm[index]
        )
        bone.simdOrientation = worldQuat
    }

    private func shortestArcQuaternion(from a: SIMD3<Float>, to b: SIMD3<Float>) -> simd_quatf {
        let dotVal = max(-1.0, min(1.0, simd_dot(a, b)))
        if dotVal > 0.99999 {
            return simd_quatf(ix: 0, iy: 0, iz: 0, r: 1)
        }
        if dotVal < -0.99999 {
            var ortho = simd_cross(SIMD3<Float>(1, 0, 0), a)
            if simd_length_squared(ortho) < 1e-5 {
                ortho = simd_cross(SIMD3<Float>(0, 1, 0), a)
            }
            return simd_quatf(angle: .pi, axis: simd_normalize(ortho))
        }
        let crossVal = simd_cross(a, b)
        let w = 1.0 + dotVal
        return simd_normalize(simd_quatf(ix: crossVal.x, iy: crossVal.y, iz: crossVal.z, r: w))
    }

    private func binarySearchStartBeat(notes: [NoteEvent], targetBeat: Double) -> Int {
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
}
