import Foundation
import SceneKit
import UIKit
import simd

/// Shared 3D piano keyboard geometry constants matching PianoVis web coordinates 1:1
/// so `PianoKeyboard3DNode`, `WaterfallNotes3DNode`, and `TranslucentHands3DNode` align precisely.
enum PianoStageMetrics {
    static let minMidi: Int = 21  // A0
    static let maxMidi: Int = 108 // C8
    static let totalKeys: Int = 88
    static let totalWhiteKeys: Int = 52

    static let whiteKeyWidth: Float = 0.23
    static let whiteKeyGap: Float = 0.012
    static let whiteKeyPitch: Float = whiteKeyWidth + whiteKeyGap // 0.242
    static let whiteKeyDepth: Float = 1.48
    static let whiteKeyHeight: Float = 0.22

    static let blackKeyWidth: Float = 0.142
    static let blackKeyDepth: Float = 0.94
    static let blackKeyHeight: Float = 0.20

    static let keyboardTotalWidth: Float = Float(totalWhiteKeys) * whiteKeyPitch - whiteKeyGap // 12.572
    static let keyBackZ: Float = -whiteKeyDepth * 0.5 // -0.74
    static let keyFrontZ: Float = whiteKeyDepth * 0.5 // +0.74
    static let blackKeyCenterZ: Float = keyBackZ + blackKeyDepth * 0.5 // -0.27
    static let whiteKeyTopY: Float = whiteKeyHeight // 0.22

    /// Hit-test category bitmask exclusively assigned to interactive piano key nodes.
    static let keyHitCategoryBitMask: Int = 1 << 2

    struct KeyGeometrySpec {
        let midi: Int
        let isBlack: Bool
        let x: Float
        let width: Float
        let depth: Float
        let height: Float
        let whiteIndex: Int
    }

    private static let blackKeyOpticalOffsets: [Int: Float] = [
        1: -0.07, // C#
        3: 0.07,  // D#
        6: -0.08, // F#
        8: 0.0,   // G#
        10: 0.08, // A#
    ]

    private static let blackPitchClasses: Set<Int> = [1, 3, 6, 8, 10]

    static func isBlackPitch(_ midi: Int) -> Bool {
        let pc = ((midi % 12) + 12) % 12
        return blackPitchClasses.contains(pc)
    }

    static let allKeySpecs: [KeyGeometrySpec] = {
        var whiteIndices = [Int](repeating: 0, count: 128)
        var whiteCursor = 0
        for m in minMidi...maxMidi {
            if isBlackPitch(m) {
                whiteIndices[m] = whiteCursor - 1
            } else {
                whiteIndices[m] = whiteCursor
                whiteCursor += 1
            }
        }

        func whiteX(_ index: Int) -> Float {
            (Float(index) - Float(totalWhiteKeys - 1) * 0.5) * whiteKeyPitch
        }

        var specs: [KeyGeometrySpec] = []
        specs.reserveCapacity(totalKeys)
        for m in minMidi...maxMidi {
            let black = isBlackPitch(m)
            let wIdx = whiteIndices[m]
            if !black {
                specs.append(KeyGeometrySpec(
                    midi: m,
                    isBlack: false,
                    x: whiteX(wIdx),
                    width: whiteKeyWidth,
                    depth: whiteKeyDepth,
                    height: whiteKeyHeight,
                    whiteIndex: wIdx
                ))
            } else {
                let pc = ((m % 12) + 12) % 12
                let prevX = whiteX(wIdx)
                let nextX = whiteX(wIdx + 1)
                let offset = (blackKeyOpticalOffsets[pc] ?? 0.0) * whiteKeyPitch
                specs.append(KeyGeometrySpec(
                    midi: m,
                    isBlack: true,
                    x: (prevX + nextX) * 0.5 + offset,
                    width: blackKeyWidth,
                    depth: blackKeyDepth,
                    height: blackKeyHeight,
                    whiteIndex: wIdx
                ))
            }
        }
        return specs
    }()

    static func keySpec(for midi: Int) -> KeyGeometrySpec {
        let clamped = max(minMidi, min(maxMidi, midi))
        return allKeySpecs[clamped - minMidi]
    }

    static func songPitchBounds(notes: [NoteEvent]) -> (minMidi: Int, maxMidi: Int, centerX: Float, width: Float) {
        guard !notes.isEmpty else {
            let lo = keySpec(for: 48)
            let hi = keySpec(for: 72)
            let leftEdge = lo.x - lo.width * 0.5
            let rightEdge = hi.x + hi.width * 0.5
            return (48, 72, (leftEdge + rightEdge) * 0.5, rightEdge - leftEdge)
        }
        var loMidi = notes[0].midi
        var hiMidi = notes[0].midi
        for note in notes {
            if note.midi < loMidi { loMidi = note.midi }
            if note.midi > hiMidi { hiMidi = note.midi }
        }
        loMidi = max(minMidi, min(maxMidi, loMidi))
        hiMidi = max(minMidi, min(maxMidi, hiMidi))
        let lo = keySpec(for: loMidi)
        let hi = keySpec(for: hiMidi)
        let leftEdge = lo.x - lo.width * 0.5
        let rightEdge = hi.x + hi.width * 0.5
        return (loMidi, hiMidi, (leftEdge + rightEdge) * 0.5, max(2.2, rightEdge - leftEdge))
    }

    static func normalizeVelocity(_ velocity: Double) -> Float {
        guard velocity.isFinite else { return 0.65 }
        let normalized = velocity > 1.0 ? velocity / 127.0 : velocity
        return Float(max(0.05, min(1.0, normalized)))
    }

    static func noteLabel(_ midi: Int, preferFlats: Bool = false) -> String {
        let sharps = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"]
        let flats = ["C", "D♭", "D", "E♭", "E", "F", "G♭", "G", "A♭", "A", "B♭", "B"]
        let pc = ((midi % 12) + 12) % 12
        let octave = (midi / 12) - 1
        return "\(preferFlats ? flats[pc] : sharps[pc])\(octave)"
    }

    static func solfegeLabel(_ midi: Int, preferFlats: Bool = false, rootPc: Int = 0) -> String {
        let sharps = ["Do", "Do♯", "Re", "Re♯", "Mi", "Fa", "Fa♯", "Sol", "Sol♯", "La", "La♯", "Si"]
        let flats = ["Do", "Re♭", "Re", "Mi♭", "Mi", "Fa", "Sol♭", "Sol", "La♭", "La", "Si♭", "Si"]
        let pc = (((midi - rootPc) % 12) + 12) % 12
        return preferFlats ? flats[pc] : sharps[pc]
    }

    static func jianpuLabel(_ midi: Int, preferFlats: Bool = false, rootPc: Int = 0) -> String {
        let sharps = ["1", "♯1", "2", "♯2", "3", "4", "♯4", "5", "♯5", "6", "♯6", "7"]
        let flats = ["1", "♭2", "2", "♭3", "3", "4", "♭5", "5", "♭6", "6", "♭7", "7"]
        let shifted = midi - rootPc
        let pc = ((shifted % 12) + 12) % 12
        let octave = (shifted / 12) - 1
        let base = preferFlats ? flats[pc] : sharps[pc]
        let diff = octave - 4
        if diff > 0 {
            return base + String(repeating: "⁺", count: min(diff, 3))
        }
        if diff < 0 {
            return base + String(repeating: "₋", count: min(-diff, 3))
        }
        return base
    }

    static func movableRootPc(for keySignature: KeySignature) -> Int {
        let map: [String: Int] = [
            "C": 0, "B#": 0, "B♯": 0,
            "C#": 1, "C♯": 1, "Db": 1, "D♭": 1,
            "D": 2,
            "D#": 3, "D♯": 3, "Eb": 3, "E♭": 3,
            "E": 4, "Fb": 4, "F♭": 4,
            "F": 5, "E#": 5, "E♯": 5,
            "F#": 6, "F♯": 6, "Gb": 6, "G♭": 6,
            "G": 7,
            "G#": 8, "G♯": 8, "Ab": 8, "A♭": 8,
            "A": 9,
            "A#": 10, "A♯": 10, "Bb": 10, "B♭": 10,
            "B": 11, "Cb": 11, "C♭": 11,
        ]
        let trimmed = keySignature.tonic.trimmingCharacters(in: .whitespacesAndNewlines)
        let tonicPc = map[trimmed] ?? 0
        return keySignature.mode.lowercased() == "minor" ? (tonicPc + 3) % 12 : tonicPc
    }
}

/// High-craft 88-key 3D concert grand piano node with ebony lacquered chassis, sculpted
/// cheek blocks, burgundy velvet felt strip, champagne-gold PIANOVIS nameplate, animated
/// brass sustain damper rail, realistic pivoted key depression, and O(1) hit-test lookup.
final class PianoKeyboard3DNode: SCNNode {
    private enum KeyVisualOwner: Equatable {
        case none
        case left
        case right
        case manual
    }

    private final class KeyEntry {
        let midi: Int
        let spec: PianoStageMetrics.KeyGeometrySpec
        let pivotNode: SCNNode
        let meshNode: SCNNode
        let material: SCNMaterial
        let accentStripNode: SCNNode
        let accentMaterial: SCNMaterial
        let labelNode: SCNNode?
        let noteLabelImage: UIImage?
        let solfegeLabelImage: UIImage?
        let maxDipAngle: Float
        let leverArm: Float

        var currentPress: Float = 0
        var targetPress: Float = 0
        var currentGlow: Float = 0
        var targetGlow: Float = 0
        var targetOwner: KeyVisualOwner = .none
        var activeOwner: KeyVisualOwner = .none
        var lastAppliedAngle: Float = -1
        var lastAppliedGlow: Float = -1
        var lastAppliedOwner: KeyVisualOwner = .none

        init(
            midi: Int,
            spec: PianoStageMetrics.KeyGeometrySpec,
            pivotNode: SCNNode,
            meshNode: SCNNode,
            material: SCNMaterial,
            accentStripNode: SCNNode,
            accentMaterial: SCNMaterial,
            labelNode: SCNNode?,
            noteLabelImage: UIImage?,
            solfegeLabelImage: UIImage?
        ) {
            self.midi = midi
            self.spec = spec
            self.pivotNode = pivotNode
            self.meshNode = meshNode
            self.material = material
            self.accentStripNode = accentStripNode
            self.accentMaterial = accentMaterial
            self.labelNode = labelNode
            self.noteLabelImage = noteLabelImage
            self.solfegeLabelImage = solfegeLabelImage
            self.maxDipAngle = spec.isBlack ? 0.076 : 0.082
            self.leverArm = spec.isBlack ? (spec.depth * 0.72) : (spec.depth * 0.80)
        }
    }

    // Visual palette matching PianoVis web grand piano (balanced ivory so key seams & labels stay razor-sharp)
    private static let whiteKeyBase = SIMD3<Float>(0.910, 0.892, 0.855)   // #e8e3da refined ivory
    private static let blackKeyBase = SIMD3<Float>(0.102, 0.122, 0.169)   // #1a1f2b obsidian

    private static let rhWhiteTint = SIMD3<Float>(0.918, 0.596, 0.039)    // #ea980a amber gold
    private static let rhBlackTint = SIMD3<Float>(0.961, 0.620, 0.043)    // #f59e0b
    private static let rhBright = SIMD3<Float>(0.988, 0.827, 0.302)       // #fcd34d

    private static let lhWhiteTint = SIMD3<Float>(0.055, 0.647, 0.914)    // #0ea5e9 sky blue
    private static let lhBlackTint = SIMD3<Float>(0.220, 0.741, 0.973)    // #38bdf8
    private static let lhBright = SIMD3<Float>(0.490, 0.827, 0.988)       // #7dd3fc

    private static let manualWhiteTint = SIMD3<Float>(0.063, 0.725, 0.506) // #10b981 emerald
    private static let manualBlackTint = SIMD3<Float>(0.204, 0.827, 0.600) // #34d399
    private static let manualBright = SIMD3<Float>(0.431, 0.906, 0.718)    // #6ee7b7

    private var keyEntries: [KeyEntry] = []
    private var keyByMidi: [KeyEntry?] = Array(repeating: nil, count: 128)
    private var keyDipByMidi: [Float] = Array(repeating: 0, count: 128)

    private let damperBarNode = SCNNode()
    private let damperBrassMaterial = SCNMaterial()
    private let damperGlowNode = SCNNode()
    private let damperGlowMaterial = SCNMaterial()
    private var damperLift: Float = 0
    private var lastAppliedDamperLift: Float = -1

    private var appliedLabelMode: KeyLabelMode = .none

    override init() {
        super.init()
        name = "PianoKeyboard3D"
        buildPianoBody()
        buildKeys()
        applyKeyLabelMode(.note)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    // MARK: - Public Queries

    /// Resolves a MIDI pitch (21...108) from a SceneKit hit-test result in O(1).
    static func midiPitch(from hitResult: SCNHitTestResult) -> Int? {
        var cursor: SCNNode? = hitResult.node
        while let current = cursor {
            if let nodeName = current.name, nodeName.hasPrefix("key_") {
                if let midi = Int(nodeName.dropFirst(4)),
                   midi >= PianoStageMetrics.minMidi,
                   midi <= PianoStageMetrics.maxMidi {
                    return midi
                }
            }
            cursor = current.parent
        }
        return nil
    }

    /// Returns the current vertical depression offset (negative downward) at the strike zone.
    func keyDipOffsetY(for midi: Int) -> Float {
        guard midi >= 0, midi < keyDipByMidi.count else { return 0 }
        return keyDipByMidi[midi]
    }

    /// Returns the world-space Y coordinate of the top playing surface for a key (including active dip).
    func keyTopSurfaceY(for midi: Int) -> Float {
        let spec = PianoStageMetrics.keySpec(for: midi)
        let restTop = spec.isBlack
            ? (PianoStageMetrics.whiteKeyTopY + PianoStageMetrics.blackKeyHeight)
            : PianoStageMetrics.whiteKeyTopY
        return restTop + keyDipOffsetY(for: midi)
    }

    // MARK: - Frame Update (60/120fps, Zero Node Allocations)

    func update(
        dt: Float,
        activeNotes: [NoteEvent],
        manualActiveNotes: Set<Int>,
        pedalActive: Bool,
        settings: VisualizerSettings
    ) {
        if settings.keyLabelMode != appliedLabelMode {
            applyKeyLabelMode(settings.keyLabelMode)
        }

        // 1. Reset targets
        for entry in keyEntries {
            entry.targetPress = 0
            entry.targetGlow = 0
            entry.targetOwner = .none
        }

        // 2. Apply score active notes (respecting handMode)
        for note in activeNotes {
            if settings.handMode == .left && note.hand != .left { continue }
            if settings.handMode == .right && note.hand != .right { continue }
            guard note.midi >= PianoStageMetrics.minMidi, note.midi <= PianoStageMetrics.maxMidi,
                  let entry = keyByMidi[note.midi] else { continue }
            let vel = PianoStageMetrics.normalizeVelocity(note.velocity)
            entry.targetPress = max(entry.targetPress, 0.72 + vel * 0.28)
            entry.targetGlow = max(entry.targetGlow, 0.78 + vel * 0.22)
            entry.targetOwner = note.hand == .right ? .right : .left
        }

        // 3. Apply live manual multi-touch notes (takes priority with emerald-gold glow)
        for midi in manualActiveNotes {
            guard midi >= PianoStageMetrics.minMidi, midi <= PianoStageMetrics.maxMidi,
                  let entry = keyByMidi[midi] else { continue }
            entry.targetPress = 1.0
            entry.targetGlow = 1.0
            entry.targetOwner = .manual
        }

        // 4. Animate key pivot depression, spring release, and luminous glow
        let attackRate = 1.0 - exp(-dt / 0.024)
        let releaseRate = 1.0 - exp(-dt / 0.085)
        let glowUpRate = 1.0 - exp(-dt / 0.028)
        let glowDownRate = 1.0 - exp(-dt / 0.140)

        for entry in keyEntries {
            let pressRate = entry.targetPress > entry.currentPress ? attackRate : releaseRate
            entry.currentPress += (entry.targetPress - entry.currentPress) * pressRate
            if entry.currentPress < 0.002 && entry.targetPress == 0 {
                entry.currentPress = 0
            }

            let glowRate = entry.targetGlow > entry.currentGlow ? glowUpRate : glowDownRate
            entry.currentGlow += (entry.targetGlow - entry.currentGlow) * glowRate
            if entry.currentGlow < 0.003 && entry.targetGlow == 0 {
                entry.currentGlow = 0
            }

            if entry.targetOwner != .none {
                entry.activeOwner = entry.targetOwner
            } else if entry.currentGlow == 0 {
                entry.activeOwner = .none
            }

            // Pivot angle (positive X rotation depresses front lip toward -Y)
            let angle = entry.currentPress * entry.maxDipAngle
            if abs(angle - entry.lastAppliedAngle) > 0.0004 {
                entry.pivotNode.eulerAngles.x = angle
                entry.lastAppliedAngle = angle
                keyDipByMidi[entry.midi] = -sin(angle) * entry.leverArm
            }

            // Update key diffuse/emission & front LED accent strip only when changed meaningfully
            let glowDelta = abs(entry.currentGlow - entry.lastAppliedGlow)
            let ownerChanged = entry.activeOwner != entry.lastAppliedOwner
            if glowDelta > 0.012 || ownerChanged || (entry.currentGlow == 0 && entry.lastAppliedGlow != 0) {
                applyKeyLighting(entry: entry)
                entry.lastAppliedGlow = entry.currentGlow
                entry.lastAppliedOwner = entry.activeOwner
            }
        }

        // 5. Animate brass sustain damper rail
        damperBarNode.isHidden = !settings.showPedal
        if settings.showPedal {
            let targetLift: Float = pedalActive ? 1.0 : 0.0
            let damperRate = 1.0 - exp(-dt / (pedalActive ? 0.055 : 0.090))
            damperLift += (targetLift - damperLift) * damperRate
            if abs(damperLift - targetLift) < 0.002 {
                damperLift = targetLift
            }
            if abs(damperLift - lastAppliedDamperLift) > 0.003 {
                damperBarNode.simdPosition.y = damperLift * 0.072
                damperBrassMaterial.emission.intensity = CGFloat(0.22 + damperLift * 0.65)
                damperGlowNode.isHidden = damperLift < 0.02
                damperGlowMaterial.transparency = CGFloat(damperLift * 0.72)
                lastAppliedDamperLift = damperLift
            }
        }
    }

    private func applyKeyLighting(entry: KeyEntry) {
        let g = entry.currentGlow
        let isBlack = entry.spec.isBlack
        let baseRgb = isBlack ? Self.blackKeyBase : Self.whiteKeyBase

        if g <= 0.003 || entry.activeOwner == .none {
            entry.material.diffuse.contents = colorFromSIMD(baseRgb)
            entry.material.emission.contents = UIColor.black
            entry.accentStripNode.isHidden = true
            return
        }

        let tintRgb: SIMD3<Float>
        let brightRgb: SIMD3<Float>
        switch entry.activeOwner {
        case .right:
            tintRgb = isBlack ? Self.rhBlackTint : Self.rhWhiteTint
            brightRgb = Self.rhBright
        case .left:
            tintRgb = isBlack ? Self.lhBlackTint : Self.lhWhiteTint
            brightRgb = Self.lhBright
        case .manual:
            tintRgb = isBlack ? Self.manualBlackTint : Self.manualWhiteTint
            brightRgb = Self.manualBright
        case .none:
            tintRgb = baseRgb
            brightRgb = baseRgb
        }

        let mixWeight: Float = isBlack ? min(1.0, g * 0.92) : min(1.0, g * 0.82)
        let diffused = simd_mix(baseRgb, tintRgb, SIMD3<Float>(repeating: mixWeight))
        let emissionScale: Float = isBlack ? (g * 0.78) : (g * 0.42)
        let emitted = simd_mix(tintRgb, brightRgb, SIMD3<Float>(repeating: g * 0.55)) * emissionScale

        entry.material.diffuse.contents = colorFromSIMD(diffused)
        entry.material.emission.contents = colorFromSIMD(emitted)

        entry.accentStripNode.isHidden = false
        entry.accentMaterial.diffuse.contents = colorFromSIMD(brightRgb)
        entry.accentMaterial.emission.contents = colorFromSIMD(brightRgb * (0.85 + g * 0.35))
        entry.accentMaterial.transparency = CGFloat(min(1.0, g * 0.95))
    }

    private func applyKeyLabelMode(_ mode: KeyLabelMode) {
        appliedLabelMode = mode
        for entry in keyEntries {
            guard let labelNode = entry.labelNode else { continue }
            switch mode {
            case .none:
                labelNode.isHidden = true
            case .note:
                labelNode.isHidden = false
                labelNode.geometry?.firstMaterial?.diffuse.contents = entry.noteLabelImage
            case .solfege:
                labelNode.isHidden = false
                labelNode.geometry?.firstMaterial?.diffuse.contents = entry.solfegeLabelImage
            }
        }
    }

    // MARK: - Piano Chassis & Stage Construction

    private func buildPianoBody() {
        let totalW = CGFloat(PianoStageMetrics.keyboardTotalWidth)
        let cheekW: CGFloat = 0.56
        let fullBodyW = totalW + cheekW * 2.0 + 0.08
        let keyBackZ = PianoStageMetrics.keyBackZ
        let keyFrontZ = PianoStageMetrics.keyFrontZ

        // Satin lacquered charcoal-ebony chassis
        let ebonyMat = SCNMaterial()
        ebonyMat.lightingModel = .phong
        ebonyMat.diffuse.contents = UIColor(red: 0.145, green: 0.180, blue: 0.247, alpha: 1.0) // #252e3f
        ebonyMat.specular.contents = UIColor(red: 0.533, green: 0.600, blue: 0.722, alpha: 1.0) // #8899b8
        ebonyMat.shininess = 48.0
        ebonyMat.emission.contents = UIColor(red: 0.055, green: 0.078, blue: 0.130, alpha: 1.0)
        ebonyMat.emission.intensity = 0.40

        let matteInnerMat = SCNMaterial()
        matteInnerMat.lightingModel = .lambert
        matteInnerMat.diffuse.contents = UIColor(red: 0.086, green: 0.114, blue: 0.169, alpha: 1.0) // #161d2b

        let feltMat = SCNMaterial()
        feltMat.lightingModel = .lambert
        feltMat.diffuse.contents = UIColor(red: 0.561, green: 0.094, blue: 0.141, alpha: 1.0) // #8f1824 burgundy felt
        feltMat.emission.contents = UIColor(red: 0.231, green: 0.031, blue: 0.055, alpha: 1.0)
        feltMat.emission.intensity = 0.48

        let goldMat = SCNMaterial()
        goldMat.lightingModel = .phong
        goldMat.diffuse.contents = UIColor(red: 0.898, green: 0.757, blue: 0.408, alpha: 1.0) // #e5c168
        goldMat.specular.contents = UIColor(red: 1.0, green: 0.961, blue: 0.800, alpha: 1.0)
        goldMat.shininess = 112.0
        goldMat.emission.contents = UIColor(red: 0.361, green: 0.259, blue: 0.071, alpha: 1.0)
        goldMat.emission.intensity = 0.44

        // 1. Keybed base underneath keys
        let bedGeo = SCNBox(
            width: fullBodyW,
            height: 0.26,
            length: CGFloat(PianoStageMetrics.whiteKeyDepth) + 0.62,
            chamferRadius: 0.01
        )
        bedGeo.materials = [matteInnerMat]
        let bedNode = SCNNode(geometry: bedGeo)
        bedNode.simdPosition = SIMD3<Float>(0, -0.14, 0.04)
        addChildNode(bedNode)

        // 2. Ebony apron underneath keybed
        let apronGeo = SCNBox(
            width: fullBodyW + 0.08,
            height: 0.34,
            length: CGFloat(PianoStageMetrics.whiteKeyDepth) + 0.72,
            chamferRadius: 0.02
        )
        apronGeo.materials = [ebonyMat]
        let apronNode = SCNNode(geometry: apronGeo)
        apronNode.simdPosition = SIMD3<Float>(0, -0.42, 0.06)
        addChildNode(apronNode)

        // 3. Front keyslip rail
        let slipGeo = SCNBox(width: totalW + 0.08, height: 0.22, length: 0.14, chamferRadius: 0.015)
        slipGeo.materials = [ebonyMat]
        let slipNode = SCNNode(geometry: slipGeo)
        slipNode.simdPosition = SIMD3<Float>(0, 0.005, keyFrontZ + 0.08)
        addChildNode(slipNode)

        // 4. Sculpted curved grand-piano cheek blocks (left & right)
        let cheekGeo = buildCheekBlockGeometry(cheekWidth: cheekW, material: ebonyMat)
        let cheekOffsetX = Float(totalW * 0.5 + cheekW * 0.5 + 0.04)
        let leftCheek = SCNNode(geometry: cheekGeo)
        leftCheek.simdPosition = SIMD3<Float>(-cheekOffsetX, 0, 0)
        leftCheek.eulerAngles = SCNVector3(0, -Float.pi * 0.5, 0)
        addChildNode(leftCheek)

        let rightCheek = SCNNode(geometry: cheekGeo)
        rightCheek.simdPosition = SIMD3<Float>(cheekOffsetX, 0, 0)
        rightCheek.eulerAngles = SCNVector3(0, -Float.pi * 0.5, 0)
        addChildNode(rightCheek)

        // 5. Rear lacquered fallboard
        let fallboardGeo = SCNBox(width: totalW + 0.10, height: 0.22, length: 0.16, chamferRadius: 0.018)
        fallboardGeo.materials = [ebonyMat]
        let fallboardNode = SCNNode(geometry: fallboardGeo)
        fallboardNode.simdPosition = SIMD3<Float>(0, 0.31, keyBackZ - 0.10)
        addChildNode(fallboardNode)

        // 6. Champagne-gold front & rear trim inlays
        let frontGoldGeo = SCNBox(width: totalW + 0.08, height: 0.016, length: 0.018, chamferRadius: 0.003)
        frontGoldGeo.materials = [goldMat]
        let frontGoldNode = SCNNode(geometry: frontGoldGeo)
        frontGoldNode.simdPosition = SIMD3<Float>(0, 0.115, keyFrontZ + 0.145)
        addChildNode(frontGoldNode)

        let backGoldGeo = SCNBox(width: totalW + 0.08, height: 0.012, length: 0.016, chamferRadius: 0.003)
        backGoldGeo.materials = [goldMat]
        let backGoldNode = SCNNode(geometry: backGoldGeo)
        backGoldNode.simdPosition = SIMD3<Float>(0, 0.414, keyBackZ - 0.016)
        addChildNode(backGoldNode)

        // 7. Embossed champagne-gold PIANOVIS nameplate centered on fallboard
        let plateMat = SCNMaterial()
        plateMat.lightingModel = .constant
        plateMat.diffuse.contents = createNameplateImage()
        plateMat.writesToDepthBuffer = false
        plateMat.transparency = 0.92
        let plateGeo = SCNPlane(width: 0.86, height: 0.16)
        plateGeo.materials = [plateMat]
        let plateNode = SCNNode(geometry: plateGeo)
        plateNode.simdPosition = SIMD3<Float>(0, 0.345, keyBackZ - 0.015)
        addChildNode(plateNode)

        // 8. Burgundy velvet felt strip right along keyBackZ
        let feltGeo = SCNBox(width: totalW + 0.04, height: 0.056, length: 0.068, chamferRadius: 0.010)
        feltGeo.materials = [feltMat]
        let feltNode = SCNNode(geometry: feltGeo)
        feltNode.simdPosition = SIMD3<Float>(0, PianoStageMetrics.whiteKeyTopY + 0.026, keyBackZ - 0.012)
        addChildNode(feltNode)

        // 9. Animated polished brass sustain damper rail + 9 lift brackets
        damperBarNode.name = "SustainDamperBar"
        damperBrassMaterial.lightingModel = .phong
        damperBrassMaterial.diffuse.contents = UIColor(red: 0.902, green: 0.745, blue: 0.388, alpha: 1.0) // #e6be63
        damperBrassMaterial.specular.contents = UIColor(red: 1.0, green: 0.953, blue: 0.769, alpha: 1.0)
        damperBrassMaterial.shininess = 130.0
        damperBrassMaterial.emission.contents = UIColor(red: 0.706, green: 0.482, blue: 0.094, alpha: 1.0)
        damperBrassMaterial.emission.intensity = 0.22

        let damperRailGeo = SCNBox(width: totalW + 0.04, height: 0.028, length: 0.024, chamferRadius: 0.005)
        damperRailGeo.materials = [damperBrassMaterial]
        let damperRailNode = SCNNode(geometry: damperRailGeo)
        damperRailNode.simdPosition = SIMD3<Float>(0, PianoStageMetrics.whiteKeyTopY + 0.046, keyBackZ - 0.010)
        damperBarNode.addChildNode(damperRailNode)

        let bracketGeo = SCNBox(width: 0.048, height: 0.050, length: 0.028, chamferRadius: 0.005)
        bracketGeo.materials = [damperBrassMaterial]
        let bracketCount = 9
        for i in 0..<bracketCount {
            let t = Float(i) / Float(bracketCount - 1) - 0.5
            let bracket = SCNNode(geometry: bracketGeo)
            bracket.simdPosition = SIMD3<Float>(
                t * PianoStageMetrics.keyboardTotalWidth * 0.94,
                PianoStageMetrics.whiteKeyTopY + 0.044,
                keyBackZ - 0.012
            )
            damperBarNode.addChildNode(bracket)
        }

        damperGlowMaterial.lightingModel = .constant
        damperGlowMaterial.diffuse.contents = UIColor(red: 0.992, green: 0.902, blue: 0.541, alpha: 1.0)
        damperGlowMaterial.blendMode = .add
        damperGlowMaterial.writesToDepthBuffer = false
        damperGlowMaterial.transparency = 0.0

        let damperLipGeo = SCNBox(width: totalW + 0.04, height: 0.012, length: 0.014, chamferRadius: 0.003)
        damperLipGeo.materials = [damperGlowMaterial]
        damperGlowNode.geometry = damperLipGeo
        damperGlowNode.simdPosition = SIMD3<Float>(0, PianoStageMetrics.whiteKeyTopY + 0.058, keyBackZ + 0.002)
        damperGlowNode.isHidden = true
        damperBarNode.addChildNode(damperGlowNode)
        addChildNode(damperBarNode)

        // 10. Concert-hall obsidian stage floor
        let floorMat = SCNMaterial()
        floorMat.lightingModel = .phong
        floorMat.diffuse.contents = UIColor(red: 0.028, green: 0.039, blue: 0.070, alpha: 1.0) // #070a12
        floorMat.specular.contents = UIColor(red: 0.141, green: 0.188, blue: 0.271, alpha: 1.0)
        floorMat.shininess = 42.0
        let floorGeo = SCNPlane(width: 64.0, height: 42.0)
        floorGeo.materials = [floorMat]
        let floorNode = SCNNode(geometry: floorGeo)
        floorNode.name = "ConcertHallFloor"
        floorNode.eulerAngles = SCNVector3(-Float.pi * 0.5, 0, 0)
        floorNode.simdPosition = SIMD3<Float>(0, -0.59, -3.5)
        addChildNode(floorNode)
    }

    private func buildCheekBlockGeometry(cheekWidth: CGFloat, material: SCNMaterial) -> SCNShape {
        let czBack = CGFloat(PianoStageMetrics.keyBackZ) - 0.32
        let czFront = CGFloat(PianoStageMetrics.keyFrontZ) + 0.16

        let path = UIBezierPath()
        path.move(to: CGPoint(x: czBack, y: -0.26))
        path.addLine(to: CGPoint(x: czFront, y: -0.26))
        path.addLine(to: CGPoint(x: czFront, y: 0.28))
        path.addQuadCurve(to: CGPoint(x: czFront - 0.38, y: 0.42), controlPoint: CGPoint(x: czFront - 0.08, y: 0.40))
        path.addLine(to: CGPoint(x: czBack + 0.65, y: 0.56))
        path.addQuadCurve(to: CGPoint(x: czBack, y: 0.64), controlPoint: CGPoint(x: czBack + 0.30, y: 0.64))
        path.close()

        let shape = SCNShape(path: path, extrusionDepth: cheekWidth)
        shape.chamferRadius = 0.022
        shape.materials = [material]
        return shape
    }

    // MARK: - 88 Keys Construction

    private func buildKeys() {
        let whiteBoxTemplate = SCNBox(
            width: CGFloat(PianoStageMetrics.whiteKeyWidth),
            height: CGFloat(PianoStageMetrics.whiteKeyHeight),
            length: CGFloat(PianoStageMetrics.whiteKeyDepth),
            chamferRadius: 0.012
        )

        let blackBoxTemplate = SCNBox(
            width: CGFloat(PianoStageMetrics.blackKeyWidth),
            height: CGFloat(PianoStageMetrics.blackKeyHeight + 0.04),
            length: CGFloat(PianoStageMetrics.blackKeyDepth),
            chamferRadius: 0.014
        )

        let whiteStripGeoTemplate = SCNBox(
            width: CGFloat(PianoStageMetrics.whiteKeyWidth - 0.026),
            height: 0.026,
            length: 0.018,
            chamferRadius: 0.004
        )

        let blackStripGeoTemplate = SCNBox(
            width: CGFloat(PianoStageMetrics.blackKeyWidth - 0.028),
            height: 0.020,
            length: 0.020,
            chamferRadius: 0.004
        )

        let labelSize = CGFloat(PianoStageMetrics.whiteKeyWidth * 0.86)
        let labelPlaneTemplate = SCNPlane(width: labelSize, height: labelSize)

        keyEntries.reserveCapacity(PianoStageMetrics.totalKeys)

        for spec in PianoStageMetrics.allKeySpecs {
            let pivotNode = SCNNode()
            pivotNode.name = "key_\(spec.midi)"
            let pivotY: Float = spec.isBlack
                ? (PianoStageMetrics.whiteKeyTopY + PianoStageMetrics.blackKeyHeight)
                : PianoStageMetrics.whiteKeyTopY
            pivotNode.simdPosition = SIMD3<Float>(spec.x, pivotY, PianoStageMetrics.keyBackZ)

            let keyGeo = (spec.isBlack ? blackBoxTemplate.copy() : whiteBoxTemplate.copy()) as! SCNBox
            let mat = SCNMaterial()
            mat.lightingModel = .phong
            if spec.isBlack {
                mat.diffuse.contents = colorFromSIMD(Self.blackKeyBase)
                mat.specular.contents = UIColor(red: 0.36, green: 0.42, blue: 0.52, alpha: 1.0)
                mat.shininess = 92.0
            } else {
                mat.diffuse.contents = colorFromSIMD(Self.whiteKeyBase)
                mat.specular.contents = UIColor(red: 0.36, green: 0.35, blue: 0.32, alpha: 1.0)
                mat.shininess = 28.0
            }
            mat.emission.contents = UIColor.black
            keyGeo.materials = [mat]

            let meshNode = SCNNode(geometry: keyGeo)
            meshNode.name = "key_\(spec.midi)"
            meshNode.categoryBitMask = PianoStageMetrics.keyHitCategoryBitMask
            if spec.isBlack {
                meshNode.simdPosition = SIMD3<Float>(
                    0,
                    -(PianoStageMetrics.blackKeyHeight + 0.04) * 0.5,
                    PianoStageMetrics.blackKeyDepth * 0.5
                )
            } else {
                meshNode.simdPosition = SIMD3<Float>(
                    0,
                    -PianoStageMetrics.whiteKeyHeight * 0.5,
                    PianoStageMetrics.whiteKeyDepth * 0.5
                )
            }
            pivotNode.addChildNode(meshNode)

            // Front glowing accent strip attached to key pivot
            let stripGeo = (spec.isBlack ? blackStripGeoTemplate.copy() : whiteStripGeoTemplate.copy()) as! SCNBox
            let stripMat = SCNMaterial()
            stripMat.lightingModel = .constant
            stripMat.blendMode = .add
            stripMat.writesToDepthBuffer = false
            stripGeo.materials = [stripMat]
            let stripNode = SCNNode(geometry: stripGeo)
            if spec.isBlack {
                stripNode.simdPosition = SIMD3<Float>(0, -0.010, PianoStageMetrics.blackKeyDepth - 0.04)
            } else {
                stripNode.simdPosition = SIMD3<Float>(0, -0.014, PianoStageMetrics.whiteKeyDepth + 0.002)
            }
            stripNode.isHidden = true
            pivotNode.addChildNode(stripNode)

            // Crisp key label plane on white keys (moves with key press!)
            var labelNode: SCNNode?
            var noteImage: UIImage?
            var solfegeImage: UIImage?
            if !spec.isBlack {
                let plane = labelPlaneTemplate.copy() as! SCNPlane
                let labelMat = SCNMaterial()
                labelMat.lightingModel = .constant
                labelMat.writesToDepthBuffer = false
                plane.materials = [labelMat]

                let node = SCNNode(geometry: plane)
                node.eulerAngles = SCNVector3(-Float.pi * 0.5, 0, 0)
                node.simdPosition = SIMD3<Float>(0, 0.004, PianoStageMetrics.whiteKeyDepth - 0.175)
                node.renderingOrder = 2
                pivotNode.addChildNode(node)
                labelNode = node

                noteImage = createKeyLabelImage(
                    text: PianoStageMetrics.noteLabel(spec.midi),
                    isMiddleC: spec.midi == 60
                )
                solfegeImage = createKeyLabelImage(
                    text: PianoStageMetrics.solfegeLabel(spec.midi),
                    isMiddleC: spec.midi == 60
                )
            }

            addChildNode(pivotNode)
            let entry = KeyEntry(
                midi: spec.midi,
                spec: spec,
                pivotNode: pivotNode,
                meshNode: meshNode,
                material: mat,
                accentStripNode: stripNode,
                accentMaterial: stripMat,
                labelNode: labelNode,
                noteLabelImage: noteImage,
                solfegeLabelImage: solfegeImage
            )
            keyEntries.append(entry)
            keyByMidi[spec.midi] = entry
        }
    }

    // MARK: - Procedural Textures

    private func createNameplateImage() -> UIImage {
        let size = CGSize(width: 1024, height: 192)
        let renderer = UIGraphicsImageRenderer(size: size)
        return renderer.image { ctx in
            let cg = ctx.cgContext
            cg.clear(CGRect(origin: .zero, size: size))

            let text = "P I A N O V I S"
            let font = UIFont(name: "Georgia-Bold", size: 78) ?? UIFont.systemFont(ofSize: 78, weight: .semibold)
            let paragraph = NSMutableParagraphStyle()
            paragraph.alignment = .center

            let attributes: [NSAttributedString.Key: Any] = [
                .font: font,
                .foregroundColor: UIColor(red: 0.922, green: 0.816, blue: 0.541, alpha: 1.0),
                .paragraphStyle: paragraph,
                .kern: 6.0,
            ]
            let attributed = NSAttributedString(string: text, attributes: attributes)
            let textBounds = attributed.size()
            let drawRect = CGRect(
                x: (size.width - textBounds.width) * 0.5,
                y: (size.height - textBounds.height) * 0.5,
                width: textBounds.width,
                height: textBounds.height
            )
            attributed.draw(in: drawRect)
        }
    }

    private func createKeyLabelImage(text: String, isMiddleC: Bool) -> UIImage {
        let size = CGSize(width: 128, height: 128)
        let renderer = UIGraphicsImageRenderer(size: size)
        return renderer.image { ctx in
            let cg = ctx.cgContext
            cg.clear(CGRect(origin: .zero, size: size))

            if isMiddleC {
                cg.setFillColor(UIColor(red: 0.784, green: 0.592, blue: 0.196, alpha: 1.0).cgColor)
                cg.fillEllipse(in: CGRect(x: 54, y: 18, width: 20, height: 20))
            }

            let fontSize: CGFloat = text.count > 2 ? 44 : 54
            let font = UIFont.systemFont(ofSize: fontSize, weight: .heavy)
            let color = isMiddleC
                ? UIColor(red: 0.520, green: 0.300, blue: 0.015, alpha: 1.0)
                : UIColor(red: 0.065, green: 0.080, blue: 0.115, alpha: 1.0)

            let paragraph = NSMutableParagraphStyle()
            paragraph.alignment = .center
            let attrs: [NSAttributedString.Key: Any] = [
                .font: font,
                .foregroundColor: color,
                .paragraphStyle: paragraph,
            ]
            let attrStr = NSAttributedString(string: text, attributes: attrs)
            let strSize = attrStr.size()
            let yOffset: CGFloat = isMiddleC ? 54 : (size.height - strSize.height) * 0.5
            attrStr.draw(in: CGRect(x: 0, y: yOffset, width: size.width, height: strSize.height))
        }
    }

    private func colorFromSIMD(_ rgb: SIMD3<Float>) -> UIColor {
        UIColor(
            red: CGFloat(max(0, min(1, rgb.x))),
            green: CGFloat(max(0, min(1, rgb.y))),
            blue: CGFloat(max(0, min(1, rgb.z))),
            alpha: 1.0
        )
    }
}
