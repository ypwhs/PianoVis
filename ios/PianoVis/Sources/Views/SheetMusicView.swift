import SwiftUI

struct SheetMusicView: View {
    let song: SongDefinition
    @ObservedObject var engine: PlaybackEngine
    let settings: VisualizerSettings
    let isEnglish: Bool
    let onSeekBeat: (Double) -> Void

    @State private var dragStartBeat: Double?
    @State private var isDragging = false

    private let cachedLayout: CachedScoreLayout
    private let pixelsPerBeat: CGFloat = 82
    private let headerWidth: CGFloat = 96
    private let playheadFraction: CGFloat = 0.26

    // Diatonic index helper: C4 = 28 (C0 = 0, D0 = 1, ..., B0 = 6)
    private static let pitchClassToDiatonic = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6]
    private static let sharpOrderTreble = [38, 35, 39, 36, 33, 37, 34] // F5 C5 G5 D5 A4 E5 B4
    private static let sharpOrderBass = [24, 21, 25, 22, 19, 23, 20]   // F3 C3 G3 D3 A2 E3 B2
    private static let flatOrderTreble = [34, 37, 33, 36, 32, 35, 31]  // B4 E5 A4 D5 G4 C5 F4
    private static let flatOrderBass = [20, 23, 19, 22, 18, 21, 17]    // B2 E3 A2 D3 G2 C3 F2

    private struct BeamGroup {
        let hand: Hand
        let noteIndices: [Int]
        let stemUp: Bool
        let isSixteenth: Bool
    }

    private struct CachedScoreLayout {
        let notes: [NoteEvent]
        let beams: [BeamGroup]
        let beamedIndices: Set<Int>
        let pedalEvents: [PedalEvent]
        let dynamics: [DynamicEvent]
        let totalBeats: Double
        let pickupBeats: Double
        let beatsPerBar: Double
        let usesFlats: Bool
    }

    init(
        song: SongDefinition,
        engine: PlaybackEngine,
        settings: VisualizerSettings,
        isEnglish: Bool,
        onSeekBeat: @escaping (Double) -> Void
    ) {
        self.song = song
        self.engine = engine
        self.settings = settings
        self.isEnglish = isEnglish
        self.onSeekBeat = onSeekBeat
        self.cachedLayout = Self.buildLayout(for: song)
    }

    private static func buildLayout(for song: SongDefinition) -> CachedScoreLayout {
        let notes = song.score.notes
        let usesFlats = song.meta.keySignature.sharps < 0
        let pickup = song.score.pickupBeats ?? song.meta.pickupBeats ?? 0
        let beatsPerBar = max(1.0, MusicTheory.beatsPerMeasure(song.meta.timeSignature))

        var buckets: [String: [Int]] = [:]
        for (idx, note) in notes.enumerated() {
            guard note.durationBeats <= 0.6 else { continue }
            let beatBucket = Int(floor(note.startBeat * 1.0001))
            let key = "\(note.hand.rawValue)-\(beatBucket)"
            buckets[key, default: []].append(idx)
        }

        var beams: [BeamGroup] = []
        var beamedIndices: Set<Int> = []
        for (_, indices) in buckets {
            guard indices.count >= 2 else { continue }
            let sorted = indices.sorted { notes[$0].startBeat < notes[$1].startBeat }
            var onsetRepresentatives: [Int] = []
            var lastBeat = -999.0
            for idx in sorted {
                let b = notes[idx].startBeat
                if b - lastBeat > 0.06 {
                    onsetRepresentatives.append(idx)
                    lastBeat = b
                }
            }
            guard onsetRepresentatives.count >= 2 else { continue }
            let hand = notes[onsetRepresentatives[0]].hand
            let avgStep = onsetRepresentatives.reduce(0.0) { sum, i in
                sum + Double(Self.diatonicStep(midi: notes[i].midi, accidental: notes[i].accidental, usesFlats: usesFlats))
            } / Double(onsetRepresentatives.count)
            let centerStep: Double = hand == .right ? 34.0 : 22.0
            let stemUp = avgStep < centerStep
            let isSixteenth = onsetRepresentatives.allSatisfy { notes[$0].durationBeats <= 0.3 }
            beams.append(BeamGroup(hand: hand, noteIndices: onsetRepresentatives, stemUp: stemUp, isSixteenth: isSixteenth))
            for i in onsetRepresentatives {
                beamedIndices.insert(i)
            }
        }

        return CachedScoreLayout(
            notes: notes,
            beams: beams,
            beamedIndices: beamedIndices,
            pedalEvents: song.score.pedalEvents,
            dynamics: song.score.dynamics,
            totalBeats: max(1.0, song.score.totalBeats),
            pickupBeats: pickup,
            beatsPerBar: beatsPerBar,
            usesFlats: usesFlats
        )
    }

    var body: some View {
        let cached = cachedLayout
        GeometryReader { geometry in
            let size = geometry.size
            let dynamicPixelsPerBeat: CGFloat = size.height < 190 ? 74 : pixelsPerBeat

            ZStack {
                // Archival parchment radial + linear gradient matching web .sheet-scroll-viewport
                LinearGradient(
                    colors: [
                        Color(hex: 0xFAF7F0),
                        Color(hex: 0xF4EDE0),
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
                RadialGradient(
                    colors: [
                        Color.white.opacity(0.58),
                        Color.clear,
                    ],
                    center: .center,
                    startRadius: 12,
                    endRadius: max(size.width, size.height) * 0.56
                )

                TimelineView(.animation(minimumInterval: 1.0 / 60.0, paused: false)) { _ in
                    let currentBeat = engine.liveState.currentBeat
                    let playheadX = max(headerWidth + 28, size.width * playheadFraction)
                    Canvas { ctx, canvasSize in
                        drawGrandStaff(
                            ctx: &ctx,
                            size: canvasSize,
                            cached: cached,
                            currentBeat: currentBeat,
                            playheadX: playheadX,
                            beatScale: dynamicPixelsPerBeat
                        )
                    }
                }

                // Interactive tap/drag-to-seek overlay
                Color.clear
                    .contentShape(Rectangle())
                    .gesture(
                        DragGesture(minimumDistance: 0)
                            .onChanged { value in
                                let startBeat = dragStartBeat ?? engine.liveState.currentBeat
                                if dragStartBeat == nil {
                                    dragStartBeat = startBeat
                                }
                                isDragging = true
                                let deltaX = value.translation.width
                                if abs(deltaX) > 3 {
                                    let deltaBeats = -Double(deltaX / dynamicPixelsPerBeat)
                                    let target = min(max(0, startBeat + deltaBeats), cached.totalBeats)
                                    onSeekBeat(target)
                                }
                            }
                            .onEnded { value in
                                let playheadX = max(headerWidth + 28, size.width * playheadFraction)
                                if abs(value.translation.width) <= 3 {
                                    let tapDeltaX = value.location.x - playheadX
                                    let target = min(max(0, engine.liveState.currentBeat + Double(tapDeltaX / dynamicPixelsPerBeat)), cached.totalBeats)
                                    HapticsManager.selection()
                                    onSeekBeat(target)
                                }
                                dragStartBeat = nil
                                isDragging = false
                            }
                    )

                // Subtle top/bottom archival paper vignette
                VStack {
                    LinearGradient(
                        colors: [Color.black.opacity(0.06), .clear],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                    .frame(height: 8)
                    Spacer()
                    LinearGradient(
                        colors: [.clear, Color.black.opacity(0.07)],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                    .frame(height: 10)
                }
                .allowsHitTesting(false)

                // Compact seek hint badge (top-right on split pane so it never collides with Ped. brackets)
                if size.height >= 175 {
                    VStack {
                        HStack {
                            Spacer()
                            HStack(spacing: 4) {
                                Image(systemName: "hand.draw")
                                    .font(.system(size: 9.5, weight: .semibold))
                                Text(isEnglish ? "Drag or tap to seek" : "拖动或点击跳转")
                                    .font(.system(size: 9.5, weight: .medium))
                            }
                            .foregroundColor(Color(hex: 0x5A5D68))
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(Capsule().fill(Color.white.opacity(0.76)))
                            .overlay(Capsule().strokeBorder(Color(hex: 0x1C1D22, opacity: 0.10), lineWidth: 0.7))
                            .padding(.trailing, 10)
                            .padding(.top, 7)
                        }
                        Spacer()
                    }
                    .allowsHitTesting(false)
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(Color(hex: 0xD4AF5A, opacity: 0.34), lineWidth: 1)
            )
            .shadow(color: Color.black.opacity(0.28), radius: 10, y: 4)
        }
    }

    private func drawGrandStaff(
        ctx: inout GraphicsContext,
        size: CGSize,
        cached: CachedScoreLayout,
        currentBeat: Double,
        playheadX: CGFloat,
        beatScale: CGFloat
    ) {
        let isTight = size.height < 210
        let lineSpacing = min(max(size.height * (isTight ? 0.035 : 0.037), 6.6), 12.2)
        let staffHeight = lineSpacing * 4
        let gapBetweenStaves = min(max(size.height * (isTight ? 0.135 : 0.145), lineSpacing * 3.8), lineSpacing * 6.0)
        let totalHeight = staffHeight * 2 + gapBetweenStaves
        let trebleTop = max(lineSpacing * 3.8, (size.height - totalHeight) * 0.48)
        let trebleBottom = trebleTop + staffHeight
        let bassTop = trebleBottom + gapBetweenStaves
        let bassBottom = bassTop + staffHeight

        func beatToX(_ beat: Double) -> CGFloat {
            playheadX + CGFloat(beat - currentBeat) * beatScale
        }

        func yForDiatonic(_ step: Int, hand: Hand) -> CGFloat {
            if hand == .right {
                // Bottom treble line is E4 = 30
                return trebleBottom - CGFloat(step - 30) * (lineSpacing * 0.5)
            } else {
                // Bottom bass line is G2 = 18
                return bassBottom - CGFloat(step - 18) * (lineSpacing * 0.5)
            }
        }

        // Staff horizontal lines
        let staffInk = Color(hex: 0x2B2C34, opacity: 0.72)
        var linesPath = Path()
        for i in 0..<5 {
            let ty = trebleTop + CGFloat(i) * lineSpacing
            linesPath.move(to: CGPoint(x: 15, y: ty))
            linesPath.addLine(to: CGPoint(x: size.width - 10, y: ty))
            let by = bassTop + CGFloat(i) * lineSpacing
            linesPath.move(to: CGPoint(x: 15, y: by))
            linesPath.addLine(to: CGPoint(x: size.width - 10, y: by))
        }
        ctx.stroke(linesPath, with: .color(staffInk), lineWidth: 0.95)

        // Visible beat range
        let minVisibleBeat = currentBeat - Double((playheadX - headerWidth + 60) / beatScale)
        let maxVisibleBeat = currentBeat + Double((size.width - playheadX + 80) / beatScale)

        // Measure bars and non-overlapping bar numbers (top lane cleanly above treble beams & fingerings)
        let barInk = Color(hex: 0x1C1D22, opacity: 0.34)
        let firstBar = max(0, Int(floor((minVisibleBeat - cached.pickupBeats) / cached.beatsPerBar)))
        let lastBar = Int(ceil((min(cached.totalBeats, maxVisibleBeat) - cached.pickupBeats) / cached.beatsPerBar)) + 1
        let barNumY = max(9.5, min(trebleTop - lineSpacing * 3.25, 16.0))
        if firstBar <= lastBar {
            var barsPath = Path()
            for barIdx in firstBar...lastBar {
                let beat = cached.pickupBeats + Double(barIdx) * cached.beatsPerBar
                if beat < -0.01 || beat > cached.totalBeats + 0.05 { continue }
                let x = beatToX(beat)
                if x < headerWidth - 4 || x > size.width + 10 { continue }
                barsPath.move(to: CGPoint(x: x, y: trebleTop))
                barsPath.addLine(to: CGPoint(x: x, y: bassBottom))

                let label = Text("\(barIdx + 1)")
                    .font(.system(size: isTight ? 9 : 10, weight: .semibold, design: .monospaced))
                    .foregroundColor(Color(hex: 0x7A7264))
                ctx.draw(label, at: CGPoint(x: x + 4, y: barNumY), anchor: .leading)
            }
            ctx.stroke(barsPath, with: .color(barInk), lineWidth: 0.9)
        }

        // End double barline
        let endX = beatToX(cached.totalBeats)
        if endX >= headerWidth && endX <= size.width + 12 {
            var thin = Path()
            thin.move(to: CGPoint(x: endX - 5, y: trebleTop))
            thin.addLine(to: CGPoint(x: endX - 5, y: bassBottom))
            ctx.stroke(thin, with: .color(Color(hex: 0x1C1D22, opacity: 0.65)), lineWidth: 1.0)
            var thick = Path()
            thick.move(to: CGPoint(x: endX, y: trebleTop))
            thick.addLine(to: CGPoint(x: endX, y: bassBottom))
            ctx.stroke(thick, with: .color(Color(hex: 0x1C1D22, opacity: 0.85)), lineWidth: 2.8)
        }

        // Subtle gold playhead glow & crisp cursor line
        let haloTop = max(2, trebleTop - lineSpacing * 2.2)
        let haloBottom = min(size.height - 2, bassBottom + lineSpacing * 2.4)
        let haloRect = CGRect(x: playheadX - 18, y: haloTop, width: 36, height: max(10, haloBottom - haloTop))
        ctx.fill(
            Path(haloRect),
            with: .linearGradient(
                Gradient(colors: [
                    Color(hex: 0xD4AF5A, opacity: 0.0),
                    Color(hex: 0xF5C85B, opacity: 0.25),
                    Color(hex: 0xD4AF5A, opacity: 0.0),
                ]),
                startPoint: CGPoint(x: haloRect.minX, y: haloRect.midY),
                endPoint: CGPoint(x: haloRect.maxX, y: haloRect.midY)
            )
        )
        var playheadLine = Path()
        playheadLine.move(to: CGPoint(x: playheadX, y: haloTop + 2))
        playheadLine.addLine(to: CGPoint(x: playheadX, y: haloBottom - 2))
        ctx.stroke(playheadLine, with: .color(Color(hex: 0xC9982E, opacity: 0.92)), lineWidth: 2.0)

        // Pedal brackets cleanly positioned below bass staff & fingerings
        let pedY = min(size.height - 10, max(bassBottom + lineSpacing * 3.8, size.height - 16))
        if settings.showPedal && pedY > bassBottom + lineSpacing * 1.8 {
            for pedal in cached.pedalEvents {
                if pedal.endBeat < minVisibleBeat || pedal.startBeat > maxVisibleBeat { continue }
                let x1 = max(headerWidth, beatToX(pedal.startBeat))
                let x2 = min(size.width - 6, beatToX(pedal.endBeat))
                guard x2 - x1 > 8 else { continue }
                let activeNow = currentBeat >= pedal.startBeat && currentBeat <= pedal.endBeat
                let color = activeNow ? Color(hex: 0xB88E2F) : Color(hex: 0x7A7264, opacity: 0.72)

                let pedLabel = Text("Ped.")
                    .font(.system(size: isTight ? 8.5 : 9.5, weight: activeNow ? .bold : .semibold, design: .serif))
                    .italic()
                    .foregroundColor(color)
                ctx.draw(pedLabel, at: CGPoint(x: x1 + 1, y: pedY), anchor: .leading)

                let bracketStartX = min(x2 - 4, x1 + (isTight ? 21 : 24))
                if x2 > bracketStartX + 4 {
                    var pedPath = Path()
                    pedPath.move(to: CGPoint(x: bracketStartX, y: pedY + 2))
                    pedPath.addLine(to: CGPoint(x: x2, y: pedY + 2))
                    pedPath.addLine(to: CGPoint(x: x2, y: pedY - 3))
                    ctx.stroke(pedPath, with: .color(color), lineWidth: activeNow ? 1.6 : 1.05)
                }
            }
        }

        // Dynamics markings in the clean inter-staff gutter
        if settings.showDynamics {
            let dynY = (trebleBottom + bassTop) * 0.5
            for dyn in cached.dynamics {
                if dyn.beat < minVisibleBeat || dyn.beat > maxVisibleBeat { continue }
                let x = beatToX(dyn.beat)
                if x < headerWidth || x > size.width { continue }
                let activeNow = abs(currentBeat - dyn.beat) < 2.0
                let dynText = Text(dyn.marking.rawValue)
                    .font(.system(size: max(9.5, lineSpacing * 1.25), weight: .bold, design: .serif))
                    .italic()
                    .foregroundColor(activeNow ? Color(hex: 0xB88E2F) : Color(hex: 0x2B2C34, opacity: 0.80))
                ctx.draw(dynText, at: CGPoint(x: x, y: dynY), anchor: .center)
            }
        }

        // Scrolling notes clipped neatly behind sticky clef header
        ctx.drawLayer { noteCtx in
            noteCtx.clip(to: Path(CGRect(x: headerWidth - 4, y: 0, width: max(0, size.width - headerWidth + 4), height: size.height)))

            let noteRx = lineSpacing * 0.60
            let noteRy = lineSpacing * 0.44
            let stemHeight = lineSpacing * 2.95

            var beamExtremeByNoteIdx: [Int: (extremeY: CGFloat, stemUp: Bool)] = [:]
            for beam in cached.beams {
                let noteYs = beam.noteIndices.map { idx -> CGFloat in
                    let n = cached.notes[idx]
                    let s = Self.diatonicStep(midi: n.midi, accidental: n.accidental, usesFlats: cached.usesFlats)
                    return yForDiatonic(s, hand: beam.hand)
                }
                let extY = beam.stemUp
                    ? (noteYs.min() ?? 0) - stemHeight
                    : (noteYs.max() ?? 0) + stemHeight
                for idx in beam.noteIndices {
                    beamExtremeByNoteIdx[idx] = (extY, beam.stemUp)
                }
            }

            for (idx, note) in cached.notes.enumerated() {
                let endBeat = note.startBeat + max(0.1, note.durationBeats)
                if endBeat < minVisibleBeat - 0.5 || note.startBeat > maxVisibleBeat + 0.5 {
                    continue
                }

                let handMatches = settings.handMode == .both
                    || (settings.handMode == .right && note.hand == .right)
                    || (settings.handMode == .left && note.hand == .left)
                let isActive = currentBeat >= note.startBeat && currentBeat <= endBeat
                let isPast = endBeat < currentBeat
                let x = beatToX(note.startBeat)
                let step = Self.diatonicStep(midi: note.midi, accidental: note.accidental, usesFlats: cached.usesFlats)
                let y = yForDiatonic(step, hand: note.hand)

                let baseColor = note.hand == .right ? Color(hex: 0xC86B04) : Color(hex: 0x0369A1)
                let activeColor = note.hand == .right ? Color(hex: 0xF59E0B) : Color(hex: 0x38BDF8)
                let alpha: Double = !handMatches ? 0.16 : (isActive ? 1.0 : (isPast ? 0.48 : 0.92))
                let fillColor = (isActive ? activeColor : baseColor).opacity(alpha)

                if isActive && handMatches {
                    let glowR = lineSpacing * 1.15
                    let glowRect = CGRect(x: x - glowR, y: y - glowR, width: glowR * 2, height: glowR * 2)
                    noteCtx.fill(
                        Path(ellipseIn: glowRect),
                        with: .radialGradient(
                            Gradient(colors: [activeColor.opacity(0.44), activeColor.opacity(0.0)]),
                            center: CGPoint(x: x, y: y),
                            startRadius: 0,
                            endRadius: glowR
                        )
                    )
                }

                // Ledger lines
                let bottomLineStep = note.hand == .right ? 30 : 18
                let topLineStep = bottomLineStep + 8
                var ledgerPath = Path()
                if step < bottomLineStep {
                    var l = bottomLineStep - 2
                    while l >= step {
                        let ly = yForDiatonic(l, hand: note.hand)
                        ledgerPath.move(to: CGPoint(x: x - noteRx * 1.45, y: ly))
                        ledgerPath.addLine(to: CGPoint(x: x + noteRx * 1.45, y: ly))
                        l -= 2
                    }
                } else if step > topLineStep {
                    var l = topLineStep + 2
                    while l <= step {
                        let ly = yForDiatonic(l, hand: note.hand)
                        ledgerPath.move(to: CGPoint(x: x - noteRx * 1.45, y: ly))
                        ledgerPath.addLine(to: CGPoint(x: x + noteRx * 1.45, y: ly))
                        l += 2
                    }
                }
                if !ledgerPath.isEmpty {
                    noteCtx.stroke(ledgerPath, with: .color(staffInk.opacity(alpha)), lineWidth: 0.95)
                }

                // Accidental
                if let accSymbol = accidentalSymbol(for: note) {
                    let accText = Text(accSymbol)
                        .font(.system(size: lineSpacing * 1.2, weight: .bold))
                        .foregroundColor(fillColor)
                    noteCtx.draw(accText, at: CGPoint(x: x - noteRx * 1.72, y: y), anchor: .center)
                }

                // Notehead
                let isHollow = note.durationBeats >= 1.9
                noteCtx.drawLayer { headCtx in
                    headCtx.translateBy(x: x, y: y)
                    headCtx.rotate(by: .degrees(-18))
                    let oval = Path(ellipseIn: CGRect(x: -noteRx, y: -noteRy, width: noteRx * 2, height: noteRy * 2))
                    if isHollow {
                        headCtx.fill(oval, with: .color(Color(hex: 0xFAF7F0).opacity(0.95)))
                        headCtx.stroke(oval, with: .color(fillColor), lineWidth: 1.7)
                    } else {
                        headCtx.fill(oval, with: .color(fillColor))
                    }
                }

                // Standalone stem + flag
                let isWhole = note.durationBeats >= 3.8
                if !isWhole && !cached.beamedIndices.contains(idx) {
                    let centerStep = note.hand == .right ? 34 : 22
                    let stemUp = step < centerStep
                    let stemX = stemUp ? (x + noteRx * 0.88) : (x - noteRx * 0.88)
                    let stemEndY = stemUp ? (y - stemHeight) : (y + stemHeight)
                    var stemPath = Path()
                    stemPath.move(to: CGPoint(x: stemX, y: y))
                    stemPath.addLine(to: CGPoint(x: stemX, y: stemEndY))
                    noteCtx.stroke(stemPath, with: .color(fillColor), lineWidth: 1.3)

                    if note.durationBeats <= 0.6 {
                        var flag = Path()
                        let dir: CGFloat = stemUp ? 1 : -1
                        flag.move(to: CGPoint(x: stemX, y: stemEndY))
                        flag.addQuadCurve(
                            to: CGPoint(x: stemX + noteRx * 1.15, y: stemEndY + dir * lineSpacing * 1.4),
                            control: CGPoint(x: stemX + noteRx * 1.35, y: stemEndY + dir * lineSpacing * 0.45)
                        )
                        noteCtx.stroke(flag, with: .color(fillColor), lineWidth: 1.6)
                    }
                }

                // Non-overlapping note badges (fingering, solfege, pitch, jianpu)
                if handMatches && settings.noteBadgeMode != .none {
                    let badge = MusicTheory.formatNoteBadge(
                        note: note,
                        mode: settings.noteBadgeMode,
                        keySignature: song.meta.keySignature,
                        solfegeSystem: settings.solfegeSystem
                    )
                    if !badge.isEmpty {
                        let rawBadgeY: CGFloat
                        if note.hand == .right {
                            if let beamInfo = beamExtremeByNoteIdx[idx], beamInfo.stemUp {
                                rawBadgeY = beamInfo.extremeY - lineSpacing * 1.12
                            } else if !isWhole && !cached.beamedIndices.contains(idx) && step < 34 {
                                rawBadgeY = y - stemHeight - lineSpacing * 0.95
                            } else {
                                rawBadgeY = y - lineSpacing * 1.45
                            }
                            let clampedY = max(7.5, rawBadgeY)
                            let badgeText = Text(badge)
                                .font(.system(size: max(8.0, lineSpacing * 0.78), weight: .bold))
                                .foregroundColor(fillColor)
                            noteCtx.draw(badgeText, at: CGPoint(x: x, y: clampedY), anchor: .center)
                        } else {
                            if let beamInfo = beamExtremeByNoteIdx[idx], !beamInfo.stemUp {
                                rawBadgeY = beamInfo.extremeY + lineSpacing * 1.05
                            } else if !isWhole && !cached.beamedIndices.contains(idx) && step >= 22 {
                                rawBadgeY = y + stemHeight + lineSpacing * 1.0
                            } else {
                                rawBadgeY = max(y + lineSpacing * 1.45, bassBottom + lineSpacing * 1.05)
                            }
                            let maxSafeBassY = settings.showPedal ? (pedY - 10) : (size.height - 9)
                            let clampedY = min(maxSafeBassY, rawBadgeY)
                            let badgeText = Text(badge)
                                .font(.system(size: max(8.0, lineSpacing * 0.78), weight: .bold))
                                .foregroundColor(fillColor)
                            noteCtx.draw(badgeText, at: CGPoint(x: x, y: clampedY), anchor: .center)
                        }
                    }
                }
            }

            // Beams pass
            for beam in cached.beams {
                let firstIdx = beam.noteIndices[0]
                let lastIdx = beam.noteIndices[beam.noteIndices.count - 1]
                let firstBeat = cached.notes[firstIdx].startBeat
                let lastBeat = cached.notes[lastIdx].startBeat
                if lastBeat < minVisibleBeat - 0.5 || firstBeat > maxVisibleBeat + 0.5 {
                    continue
                }
                let handMatches = settings.handMode == .both
                    || (settings.handMode == .right && beam.hand == .right)
                    || (settings.handMode == .left && beam.hand == .left)
                let color = (beam.hand == .right ? Color(hex: 0xC86B04) : Color(hex: 0x0369A1)).opacity(handMatches ? 0.88 : 0.16)

                var points: [(stemX: CGFloat, noteY: CGFloat)] = []
                for idx in beam.noteIndices {
                    let note = cached.notes[idx]
                    let step = Self.diatonicStep(midi: note.midi, accidental: note.accidental, usesFlats: cached.usesFlats)
                    let ny = yForDiatonic(step, hand: beam.hand)
                    let sx = beatToX(note.startBeat) + (beam.stemUp ? noteRx * 0.88 : -noteRx * 0.88)
                    points.append((sx, ny))
                }
                guard let first = points.first, let last = points.last else { continue }
                let beamOffset = beam.stemUp ? -stemHeight : stemHeight
                let extremeY = beam.stemUp
                    ? (points.map(\.noteY).min() ?? first.noteY) + beamOffset
                    : (points.map(\.noteY).max() ?? first.noteY) + beamOffset

                var stemsPath = Path()
                for pt in points {
                    stemsPath.move(to: CGPoint(x: pt.stemX, y: pt.noteY))
                    stemsPath.addLine(to: CGPoint(x: pt.stemX, y: extremeY))
                }
                noteCtx.stroke(stemsPath, with: .color(color), lineWidth: 1.3)

                var beamPath = Path()
                beamPath.move(to: CGPoint(x: first.stemX, y: extremeY))
                beamPath.addLine(to: CGPoint(x: last.stemX, y: extremeY))
                noteCtx.stroke(beamPath, with: .color(color), lineWidth: 3.2)

                if beam.isSixteenth {
                    let offset2: CGFloat = beam.stemUp ? 4.8 : -4.8
                    var beam2 = Path()
                    beam2.move(to: CGPoint(x: first.stemX, y: extremeY + offset2))
                    beam2.addLine(to: CGPoint(x: last.stemX, y: extremeY + offset2))
                    noteCtx.stroke(beam2, with: .color(color), lineWidth: 2.4)
                }
            }
        }

        // Fixed sticky left clef / key signature / time signature header strip
        let headerRect = CGRect(x: 0, y: 0, width: headerWidth, height: size.height)
        ctx.fill(
            Path(headerRect),
            with: .linearGradient(
                Gradient(colors: [
                    Color(hex: 0xFAF7F0),
                    Color(hex: 0xF5EFE2, opacity: 0.96),
                    Color(hex: 0xF5EFE2, opacity: 0.0),
                ]),
                startPoint: CGPoint(x: 0, y: 0),
                endPoint: CGPoint(x: headerWidth, y: 0)
            )
        )

        var headerLines = Path()
        for i in 0..<5 {
            let ty = trebleTop + CGFloat(i) * lineSpacing
            headerLines.move(to: CGPoint(x: 15, y: ty))
            headerLines.addLine(to: CGPoint(x: headerWidth - 8, y: ty))
            let by = bassTop + CGFloat(i) * lineSpacing
            headerLines.move(to: CGPoint(x: 15, y: by))
            headerLines.addLine(to: CGPoint(x: headerWidth - 8, y: by))
        }
        ctx.stroke(headerLines, with: .color(staffInk), lineWidth: 0.95)

        // Left grand-staff bar + brace
        var leftBar = Path()
        leftBar.move(to: CGPoint(x: 15, y: trebleTop))
        leftBar.addLine(to: CGPoint(x: 15, y: bassBottom))
        ctx.stroke(leftBar, with: .color(Color(hex: 0x1C1D22, opacity: 0.78)), lineWidth: 1.5)

        let midY = (trebleTop + bassBottom) * 0.5
        var brace = Path()
        brace.move(to: CGPoint(x: 12, y: trebleTop + 1))
        brace.addCurve(
            to: CGPoint(x: 6.5, y: midY),
            control1: CGPoint(x: 5.5, y: trebleTop + totalHeight * 0.20),
            control2: CGPoint(x: 12, y: midY - totalHeight * 0.08)
        )
        brace.addCurve(
            to: CGPoint(x: 12, y: bassBottom - 1),
            control1: CGPoint(x: 12, y: midY + totalHeight * 0.08),
            control2: CGPoint(x: 5.5, y: bassBottom - totalHeight * 0.20)
        )
        ctx.stroke(brace, with: .color(Color(hex: 0x1C1D22, opacity: 0.85)), lineWidth: 1.9)

        let trebleClef = Text("𝄞")
            .font(.system(size: lineSpacing * 5.0))
            .foregroundColor(Color(hex: 0x1C1D22, opacity: 0.90))
        ctx.draw(trebleClef, at: CGPoint(x: 29, y: trebleTop + staffHeight * 0.55), anchor: .center)

        let bassClef = Text("𝄢")
            .font(.system(size: lineSpacing * 3.7))
            .foregroundColor(Color(hex: 0x1C1D22, opacity: 0.90))
        ctx.draw(bassClef, at: CGPoint(x: 29, y: bassTop + staffHeight * 0.44), anchor: .center)

        // Key signature sharps / flats
        let sharps = song.meta.keySignature.sharps
        var nextX: CGFloat = 46
        if sharps != 0 {
            let count = min(abs(sharps), 7)
            let symbol = sharps > 0 ? "♯" : "♭"
            let tSteps = sharps > 0 ? Self.sharpOrderTreble : Self.flatOrderTreble
            let bSteps = sharps > 0 ? Self.sharpOrderBass : Self.flatOrderBass
            let stepSpacing = min(6.5, max(4.2, (headerWidth - 70) / CGFloat(max(1, count))))
            for i in 0..<count {
                let tx = nextX + CGFloat(i) * stepSpacing
                let ty = yForDiatonic(tSteps[i], hand: .right)
                let by = yForDiatonic(bSteps[i], hand: .left)
                let tGlyph = Text(symbol).font(.system(size: lineSpacing * 1.15, weight: .bold)).foregroundColor(Color(hex: 0x1C1D22, opacity: 0.84))
                ctx.draw(tGlyph, at: CGPoint(x: tx, y: ty), anchor: .center)
                ctx.draw(tGlyph, at: CGPoint(x: tx, y: by), anchor: .center)
            }
            nextX += CGFloat(count) * stepSpacing + 5
        }

        // Time signature
        let numText = Text("\(song.meta.timeSignature.numerator)")
            .font(.system(size: lineSpacing * 1.85, weight: .bold, design: .serif))
            .foregroundColor(Color(hex: 0x1C1D22, opacity: 0.88))
        let denText = Text("\(song.meta.timeSignature.denominator)")
            .font(.system(size: lineSpacing * 1.85, weight: .bold, design: .serif))
            .foregroundColor(Color(hex: 0x1C1D22, opacity: 0.88))
        let tsX = min(headerWidth - 16, max(54, nextX))
        ctx.draw(numText, at: CGPoint(x: tsX, y: trebleTop + lineSpacing * 1.0), anchor: .center)
        ctx.draw(denText, at: CGPoint(x: tsX, y: trebleTop + lineSpacing * 3.0), anchor: .center)
        ctx.draw(numText, at: CGPoint(x: tsX, y: bassTop + lineSpacing * 1.0), anchor: .center)
        ctx.draw(denText, at: CGPoint(x: tsX, y: bassTop + lineSpacing * 3.0), anchor: .center)
    }

    private static func diatonicStep(midi: Int, accidental: String?, usesFlats: Bool) -> Int {
        let octave = (midi / 12) - 1
        let pc = ((midi % 12) + 12) % 12
        var base = Self.pitchClassToDiatonic[pc]
        if accidental == "flat" || (accidental == nil && usesFlats && MusicTheory.isBlackKey(midi)) {
            if MusicTheory.isBlackKey(midi) {
                base += 1
            }
        }
        return octave * 7 + base
    }

    private func accidentalSymbol(for note: NoteEvent) -> String? {
        switch note.accidental {
        case "sharp": return "♯"
        case "flat": return "♭"
        case "natural": return "♮"
        default: return nil
        }
    }
}
