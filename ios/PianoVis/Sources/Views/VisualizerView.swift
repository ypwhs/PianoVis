import SwiftUI

struct VisualizerView: View {
    @Environment(\.pianoTheme) private var theme
    @Environment(\.scenePhase) private var scenePhase

    let song: SongDefinition
    @ObservedObject var appVM: AppViewModel
    let initialSeekBeat: Double?
    let onBack: () -> Void

    @StateObject private var engine = PlaybackEngine()
    @ObservedObject private var audioEngine = PianoAudioEngine.shared
    @ObservedObject private var orientationManager = OrientationManager.shared

    @State private var manualActiveNotes: Set<Int> = []
    @State private var manualPedal = false
    @State private var showSettings = false
    @State private var showSongInfo = false
    @State private var currentFps: Int = 60
    @State private var didBootstrap = false

    private var isEnglish: Bool { appVM.isEnglish }
    private var settings: VisualizerSettings { appVM.settings }

    var body: some View {
        GeometryReader { geometry in
            let isCompactHeight = geometry.size.height < 520

            ZStack {
                Color(hex: 0x080A0F).ignoresSafeArea()

                // Main edge-to-edge stage
                let showingRibbon = settings.showLyricsBar && !engine.leadMelodyNotes.isEmpty
                stageContent
                    .ignoresSafeArea(edges: settings.mode == .waterfall ? .all : [])
                    .padding(.top, settings.mode == .sheet ? (isCompactHeight ? (showingRibbon ? 78 : 48) : (showingRibbon ? 96 : 56)) : 0)
                    .padding(.bottom, settings.mode == .sheet ? (isCompactHeight ? 84 : 156) : 0)
                    .padding(.horizontal, settings.mode == .sheet ? 10 : 0)

                // Overlaid HUD & Controls
                VStack(spacing: isCompactHeight ? 5 : 7) {
                    topHUD(isCompactHeight: isCompactHeight)

                    if showingRibbon || settings.mode == .waterfall {
                        HStack(spacing: 8) {
                            Spacer(minLength: 0)
                            if showingRibbon {
                                solfegeRibbon(isCompactHeight: isCompactHeight)
                            }
                            Spacer(minLength: 0)
                        }
                        .overlay(alignment: .trailing) {
                            if settings.mode == .waterfall {
                                fpsBadge(isCompactHeight: isCompactHeight)
                            }
                        }
                    }

                    Spacer(minLength: 0)

                    if settings.showPedal && settings.mode == .waterfall {
                        PedalLyreView(
                            pedalActive: engine.snapshot.pedalActive || manualPedal,
                            isEnglish: isEnglish
                        ) { pressed in
                            manualPedal = pressed
                            engine.setManualPedal(pressed)
                        }
                        .scaleEffect(isCompactHeight ? 0.86 : 0.96)
                    }

                    ControlBarView(
                        snapshot: engine.snapshot,
                        settings: settings,
                        isEnglish: isEnglish,
                        isCompactHeight: isCompactHeight,
                        onTogglePlay: {
                            audioEngine.startIfNeeded()
                            engine.togglePlay()
                        },
                        onRestart: {
                            audioEngine.startIfNeeded()
                            engine.restart()
                        },
                        onSeekBeat: { beat in
                            engine.seek(toBeat: beat)
                        },
                        onUpdateSettings: { patch in
                            appVM.updateSettings(patch)
                        }
                    )
                }
                .padding(.horizontal, isCompactHeight ? 12 : 12)
                .padding(.top, isCompactHeight ? 4 : 6)
                .padding(.bottom, isCompactHeight ? 4 : 6)
            }
        }
        .statusBarHidden(false)
        .onAppear(perform: bootstrap)
        .onDisappear(perform: teardown)
        .onChange(of: appVM.settings) { next in
            engine.applySettings(next)
            audioEngine.setVolume(next.volume)
            audioEngine.setVocalSolfege(mode: next.vocalSolfegeMode, volume: next.vocalSolfegeVolume)
        }
        .onChange(of: engine.snapshot.isPlaying) { playing in
            UIApplication.shared.isIdleTimerDisabled = playing
        }
        .onChange(of: scenePhase) { phase in
            if phase == .background || phase == .inactive {
                if engine.snapshot.isPlaying {
                    engine.pause()
                }
                releaseAllManualNotes()
            }
        }
        .sheet(isPresented: $showSettings) {
            SettingsSheet(appVM: appVM, audioEngine: audioEngine)
                .environment(\.pianoTheme, theme)
        }
        .sheet(isPresented: $showSongInfo) {
            SongInfoSheet(song: song, isEnglish: isEnglish)
                .environment(\.pianoTheme, theme)
        }
    }

    @ViewBuilder
    private var stageContent: some View {
        switch settings.mode {
        case .waterfall:
            PianoStage3DView(
                song: song,
                engine: engine,
                settings: settings,
                manualActiveNotes: manualActiveNotes,
                manualPedal: manualPedal,
                onManualNoteOn: { midi, velocity in
                    audioEngine.startIfNeeded()
                    manualActiveNotes.insert(midi)
                    HapticsManager.softKey(velocity: velocity)
                    audioEngine.noteOn(midi: midi, velocity: velocity)
                },
                onManualNoteOff: { midi in
                    manualActiveNotes.remove(midi)
                    audioEngine.noteOff(midi: midi)
                },
                onFpsUpdate: { fps in
                    if abs(fps - currentFps) >= 2 {
                        currentFps = fps
                    }
                }
            )
        case .sheet:
            SheetMusicView(
                song: song,
                engine: engine,
                settings: settings,
                isEnglish: isEnglish
            ) { beat in
                engine.seek(toBeat: beat)
            }
        }
    }

    private func topHUD(isCompactHeight: Bool) -> some View {
        HStack(spacing: 8) {
            // Back button
            Button {
                HapticsManager.light()
                teardown()
                onBack()
            } label: {
                Image(systemName: "chevron.left")
                    .font(.system(size: isCompactHeight ? 13 : 15, weight: .bold))
                    .foregroundColor(theme.textPrimary)
                    .frame(width: isCompactHeight ? 30 : 34, height: isCompactHeight ? 30 : 34)
                    .glassCapsule(theme: theme)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(isEnglish ? "Back to Catalog" : "返回曲库")

            // Title + Info button
            Button {
                HapticsManager.selection()
                showSongInfo = true
            } label: {
                HStack(spacing: 6) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(song.meta.displayTitle(isEnglish: isEnglish))
                            .font(.system(size: isCompactHeight ? 12.5 : 14, weight: .bold))
                            .foregroundColor(theme.textPrimary)
                            .lineLimit(1)
                        if !isCompactHeight {
                            Text(song.meta.displayComposer(isEnglish: isEnglish))
                                .font(.system(size: 10.5, weight: .medium))
                                .foregroundColor(theme.gold)
                                .lineLimit(1)
                        }
                    }
                    Image(systemName: "info.circle")
                        .font(.system(size: isCompactHeight ? 12 : 13.5))
                        .foregroundColor(theme.gold)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, isCompactHeight ? 5 : 6)
                .glassCapsule(theme: theme)
            }
            .buttonStyle(.plain)

            Spacer(minLength: 4)

            // Visual Mode Toggle (Waterfall / Sheet)
            HStack(spacing: 2) {
                modeButton(mode: .waterfall, icon: "cube.fill", label: isEnglish ? "3D" : "瀑布流", compact: isCompactHeight)
                modeButton(mode: .sheet, icon: "music.note.list", label: isEnglish ? "Sheet" : "乐谱", compact: isCompactHeight)
            }
            .padding(2)
            .glassCapsule(theme: theme)
            .layoutPriority(2)

            // Orientation Lock button
            Button {
                HapticsManager.selection()
                orientationManager.toggleLandscapeLock()
            } label: {
                Image(systemName: orientationManager.mode == .landscape ? "lock.rotation" : "rectangle.landscape.rotate")
                    .font(.system(size: isCompactHeight ? 12 : 13.5, weight: .semibold))
                    .foregroundColor(orientationManager.mode == .landscape ? theme.goldBright : theme.textSecondary)
                    .frame(width: isCompactHeight ? 30 : 34, height: isCompactHeight ? 30 : 34)
                    .glassCapsule(theme: theme, active: orientationManager.mode == .landscape)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(isEnglish ? "Toggle Landscape Lock" : "横屏锁定切换")

            // Settings button
            Button {
                HapticsManager.selection()
                showSettings = true
            } label: {
                Image(systemName: "slider.horizontal.3")
                    .font(.system(size: isCompactHeight ? 12 : 13.5, weight: .semibold))
                    .foregroundColor(theme.textPrimary)
                    .frame(width: isCompactHeight ? 30 : 34, height: isCompactHeight ? 30 : 34)
                    .glassCapsule(theme: theme)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(isEnglish ? "Settings" : "设置")
        }
    }

    private func fpsBadge(isCompactHeight: Bool) -> some View {
        Text("\(currentFps) FPS")
            .font(PianoFont.mono(9.5, weight: .bold))
            .foregroundColor(currentFps >= 50 ? theme.emerald : theme.goldBright)
            .padding(.horizontal, 7)
            .padding(.vertical, isCompactHeight ? 3 : 4)
            .lineLimit(1)
            .fixedSize(horizontal: true, vertical: false)
            .glassCapsule(theme: theme)
    }

    private func modeButton(mode: VisualMode, icon: String, label: String, compact: Bool) -> some View {
        let selected = settings.mode == mode
        return Button {
            HapticsManager.selection()
            withAnimation(.easeInOut(duration: 0.2)) {
                appVM.updateSettings { $0.mode = mode }
            }
        } label: {
            HStack(spacing: 4) {
                Image(systemName: icon)
                    .font(.system(size: compact ? 10 : 11, weight: .semibold))
                if !compact {
                    Text(label)
                        .font(.system(size: 11, weight: .semibold))
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                }
            }
            .foregroundColor(selected ? Color(hex: 0x0A0C12) : theme.textSecondary)
            .padding(.horizontal, compact ? 8 : 9)
            .padding(.vertical, compact ? 5 : 6)
            .fixedSize(horizontal: true, vertical: false)
            .background(
                Capsule()
                    .fill(selected ? theme.goldBright : Color.clear)
            )
        }
        .buttonStyle(.plain)
    }

    private func solfegeRibbon(isCompactHeight: Bool) -> some View {
        TimelineView(.animation(minimumInterval: 1.0 / 20.0, paused: false)) { _ in
            let currentBeat = engine.liveState.currentBeat
            let window = phraseWindow(around: currentBeat)
            if !window.isEmpty {
                HStack(spacing: 6) {
                    Button {
                        HapticsManager.selection()
                        appVM.updateSettings {
                            $0.solfegeSystem = ($0.solfegeSystem == .fixed) ? .movable : .fixed
                        }
                    } label: {
                        Text(settings.solfegeSystem == .fixed ? (isEnglish ? "Fixed" : "固定") : (isEnglish ? "Mov" : "首调"))
                            .font(.system(size: 9.5, weight: .bold))
                            .foregroundColor(theme.goldBright)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 3)
                            .background(Capsule().fill(theme.goldSoft))
                    }
                    .buttonStyle(.plain)

                    HStack(spacing: isCompactHeight ? 6 : 8) {
                        ForEach(window, id: \.id) { note in
                            let syllable = note.displayLabel(system: settings.solfegeSystem)
                            let isActive = currentBeat >= note.startBeat && currentBeat <= note.startBeat + max(0.2, note.durationBeats)
                            let isPast = note.startBeat + note.durationBeats < currentBeat
                            Text(syllable)
                                .font(.system(size: isCompactHeight ? 11.5 : 13, weight: isActive ? .heavy : .semibold))
                                .foregroundColor(
                                    isActive ? theme.goldBright : (isPast ? theme.textMuted.opacity(0.6) : theme.textSecondary)
                                )
                                .scaleEffect(isActive ? 1.12 : 1.0)
                                .animation(.easeOut(duration: 0.1), value: isActive)
                        }
                    }

                    Button {
                        HapticsManager.selection()
                        appVM.updateSettings { $0.showLyricsBar = false }
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 9, weight: .bold))
                            .foregroundColor(theme.textMuted)
                            .padding(4)
                    }
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, isCompactHeight ? 3 : 5)
                .glassCapsule(theme: theme)
            }
        }
    }

    private func phraseWindow(around beat: Double) -> [LeadMelodyNote] {
        let notes = engine.leadMelodyNotes
        guard !notes.isEmpty else { return [] }
        var anchor = 0
        for (i, n) in notes.enumerated() {
            if n.startBeat <= beat + 0.05 {
                anchor = i
            } else {
                break
            }
        }
        let phraseSize = 8
        let start = (anchor / phraseSize) * phraseSize
        let end = min(notes.count, start + phraseSize)
        return Array(notes[start..<end])
    }

    private func bootstrap() {
        guard !didBootstrap else { return }
        didBootstrap = true

        audioEngine.startIfNeeded()
        audioEngine.setVolume(settings.volume)
        audioEngine.setVocalSolfege(mode: settings.vocalSolfegeMode, volume: settings.vocalSolfegeVolume)
        audioEngine.onAudioInterruption = { interrupted in
            Task { @MainActor in
                if interrupted {
                    engine.pause()
                    releaseAllManualNotes()
                }
            }
        }

        engine.loadSong(song)
        engine.applySettings(settings)

        if let seekBeat = initialSeekBeat {
            engine.seek(toBeat: max(0, min(seekBeat, song.score.totalBeats)))
            engine.pause()
        }
    }

    private func teardown() {
        UIApplication.shared.isIdleTimerDisabled = false
        releaseAllManualNotes()
        engine.stop()
        audioEngine.onAudioInterruption = nil
    }

    private func releaseAllManualNotes() {
        for midi in manualActiveNotes {
            audioEngine.noteOff(midi: midi)
        }
        manualActiveNotes.removeAll()
        if manualPedal {
            manualPedal = false
            engine.setManualPedal(false)
        }
    }
}
