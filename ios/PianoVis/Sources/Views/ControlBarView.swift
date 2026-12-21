import SwiftUI

struct ControlBarView: View {
    @Environment(\.pianoTheme) private var theme
    let snapshot: PlaybackSnapshot
    let settings: VisualizerSettings
    let isEnglish: Bool
    let isCompactHeight: Bool
    let onTogglePlay: () -> Void
    let onRestart: () -> Void
    let onSeekBeat: (Double) -> Void
    let onUpdateSettings: ((inout VisualizerSettings) -> Void) -> Void

    @State private var isScrubbing = false
    @State private var scrubBeat: Double = 0

    private var displayedBeat: Double {
        isScrubbing ? scrubBeat : snapshot.currentBeat
    }

    private var safeTotalBeats: Double {
        max(1, snapshot.totalBeats)
    }

    private var progressBinding: Binding<Double> {
        Binding(
            get: { min(max(displayedBeat, 0), safeTotalBeats) },
            set: { newValue in
                isScrubbing = true
                scrubBeat = newValue
            }
        )
    }

    private var tempoBinding: Binding<Double> {
        Binding(
            get: { settings.tempoScale },
            set: { next in
                let snapped = (next * 20).rounded() / 20
                onUpdateSettings { $0.tempoScale = min(1.5, max(0.25, snapped)) }
            }
        )
    }

    var body: some View {
        VStack(spacing: isCompactHeight ? 6 : 9) {
            if isCompactHeight {
                compactLandscapeContent
            } else {
                regularPortraitContent
            }
        }
        .padding(.horizontal, isCompactHeight ? 12 : 14)
        .padding(.vertical, isCompactHeight ? 7 : 10)
        .glassCard(theme: theme, cornerRadius: isCompactHeight ? 14 : 18)
    }

    private var compactLandscapeContent: some View {
        VStack(spacing: 5) {
            HStack(spacing: 10) {
                transportButtons(buttonSize: 30, playSize: 34)
                scrubberRow
                tempoInlineControl
            }
            HStack(spacing: 8) {
                handModeSegmented
                Spacer(minLength: 4)
                noteBadgePicker
                metronomeButton
            }
        }
    }

    private var regularPortraitContent: some View {
        VStack(spacing: 8) {
            HStack(spacing: 10) {
                transportButtons(buttonSize: 36, playSize: 42)
                scrubberRow
            }
            HStack(spacing: 8) {
                handModeSegmented
                Spacer(minLength: 4)
                noteBadgePicker
                metronomeButton
            }
            HStack(spacing: 8) {
                Image(systemName: "speedometer")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundColor(theme.gold)
                Slider(value: tempoBinding, in: 0.25...1.5, step: 0.05)
                    .tint(theme.gold)
                Text("\(Int((settings.tempoScale * 100).rounded()))%")
                    .font(PianoFont.mono(11, weight: .semibold))
                    .foregroundColor(theme.textPrimary)
                    .frame(width: 38, alignment: .trailing)
                Button {
                    HapticsManager.selection()
                    onUpdateSettings { $0.tempoScale = 1.0 }
                } label: {
                    Text(isEnglish ? "1x" : "原速")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundColor(abs(settings.tempoScale - 1.0) < 0.01 ? theme.textMuted : theme.goldBright)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(
                            Capsule()
                                .fill(abs(settings.tempoScale - 1.0) < 0.01 ? theme.surfaceHover : theme.goldSoft)
                        )
                }
                .buttonStyle(.plain)
            }
        }
    }

    private func transportButtons(buttonSize: CGFloat, playSize: CGFloat) -> some View {
        HStack(spacing: 8) {
            Button {
                HapticsManager.light()
                onRestart()
            } label: {
                Image(systemName: "backward.end.fill")
                    .font(.system(size: buttonSize * 0.40, weight: .semibold))
                    .foregroundColor(theme.textSecondary)
                    .frame(width: buttonSize, height: buttonSize)
                    .background(Circle().fill(theme.surfaceHover))
            }
            .buttonStyle(.plain)
            .accessibilityLabel(isEnglish ? "Restart" : "重新开始")

            Button {
                HapticsManager.light()
                onTogglePlay()
            } label: {
                Image(systemName: snapshot.isPlaying ? "pause.fill" : "play.fill")
                    .font(.system(size: playSize * 0.42, weight: .bold))
                    .foregroundColor(Color(hex: 0x0B0D14))
                    .offset(x: snapshot.isPlaying ? 0 : 1.5)
                    .frame(width: playSize, height: playSize)
                    .background(
                        Circle()
                            .fill(
                                LinearGradient(
                                    colors: [theme.goldBright, theme.gold],
                                    startPoint: .topLeading,
                                    endPoint: .bottomTrailing
                                )
                            )
                    )
                    .shadow(color: theme.gold.opacity(0.35), radius: 8, y: 2)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(snapshot.isPlaying ? (isEnglish ? "Pause" : "暂停") : (isEnglish ? "Play" : "播放"))
        }
    }

    private var scrubberRow: some View {
        VStack(spacing: 2) {
            Slider(
                value: progressBinding,
                in: 0...safeTotalBeats,
                onEditingChanged: { editing in
                    if !editing {
                        let target = scrubBeat
                        isScrubbing = false
                        onSeekBeat(target)
                    }
                }
            )
            .tint(theme.gold)

            HStack {
                Text(formatDuration(snapshot.currentTimeSec))
                    .font(PianoFont.mono(10))
                    .foregroundColor(theme.textSecondary)
                Text("·")
                    .font(.system(size: 10))
                    .foregroundColor(theme.textMuted)
                Text(isEnglish ? "Bar \(snapshot.currentMeasure)" : "第 \(snapshot.currentMeasure) 小节")
                    .font(PianoFont.mono(10))
                    .foregroundColor(theme.textMuted)
                Spacer()
                Text("\(Int(snapshot.effectiveBpm.rounded())) BPM")
                    .font(PianoFont.mono(10))
                    .foregroundColor(theme.gold)
                Text("·")
                    .font(.system(size: 10))
                    .foregroundColor(theme.textMuted)
                Text(formatDuration(snapshot.totalTimeSec))
                    .font(PianoFont.mono(10))
                    .foregroundColor(theme.textMuted)
            }
        }
    }

    private var tempoInlineControl: some View {
        HStack(spacing: 5) {
            Button {
                HapticsManager.selection()
                onUpdateSettings { $0.tempoScale = max(0.25, (($0.tempoScale - 0.1) * 20).rounded() / 20) }
            } label: {
                Image(systemName: "minus")
                    .font(.system(size: 10, weight: .bold))
                    .foregroundColor(theme.textSecondary)
                    .frame(width: 22, height: 22)
                    .background(Circle().fill(theme.surfaceHover))
            }
            .buttonStyle(.plain)

            Button {
                HapticsManager.selection()
                onUpdateSettings { $0.tempoScale = 1.0 }
            } label: {
                Text(String(format: "%.2gx", settings.tempoScale))
                    .font(PianoFont.mono(10.5, weight: .semibold))
                    .foregroundColor(abs(settings.tempoScale - 1.0) < 0.01 ? theme.textPrimary : theme.goldBright)
                    .frame(minWidth: 38)
            }
            .buttonStyle(.plain)

            Button {
                HapticsManager.selection()
                onUpdateSettings { $0.tempoScale = min(1.5, (($0.tempoScale + 0.1) * 20).rounded() / 20) }
            } label: {
                Image(systemName: "plus")
                    .font(.system(size: 10, weight: .bold))
                    .foregroundColor(theme.textSecondary)
                    .frame(width: 22, height: 22)
                    .background(Circle().fill(theme.surfaceHover))
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 5)
        .padding(.vertical, 3)
        .background(Capsule().fill(theme.surfaceHover.opacity(0.6)))
    }

    private var handModeSegmented: some View {
        HStack(spacing: 2) {
            ForEach(HandPracticeMode.allCases, id: \.self) { mode in
                let selected = settings.handMode == mode
                Button {
                    HapticsManager.selection()
                    onUpdateSettings { $0.handMode = mode }
                } label: {
                    Text(handModeLabel(mode))
                        .font(.system(size: isCompactHeight ? 10.5 : 11.5, weight: selected ? .bold : .medium))
                        .foregroundColor(selected ? handModeActiveColor(mode) : theme.textSecondary)
                        .padding(.horizontal, isCompactHeight ? 8 : 10)
                        .padding(.vertical, isCompactHeight ? 4 : 5)
                        .background(
                            Capsule()
                                .fill(selected ? handModeBgColor(mode) : Color.clear)
                        )
                }
                .buttonStyle(.plain)
            }
        }
        .padding(2)
        .background(Capsule().fill(theme.surfaceHover))
    }

    private var noteBadgePicker: some View {
        Menu {
            ForEach(NoteBadgeMode.allCases, id: \.self) { mode in
                Button {
                    HapticsManager.selection()
                    onUpdateSettings {
                        $0.noteBadgeMode = mode
                        $0.showFingering = (mode != .none)
                    }
                } label: {
                    if settings.noteBadgeMode == mode {
                        Label(noteBadgeLabel(mode), systemImage: "checkmark")
                    } else {
                        Text(noteBadgeLabel(mode))
                    }
                }
            }
        } label: {
            HStack(spacing: 4) {
                Image(systemName: "tag.fill")
                    .font(.system(size: 10))
                    .foregroundColor(theme.gold)
                Text(noteBadgeLabel(settings.noteBadgeMode))
                    .font(.system(size: isCompactHeight ? 10.5 : 11.5, weight: .semibold))
                    .foregroundColor(theme.textPrimary)
                Image(systemName: "chevron.down")
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundColor(theme.textMuted)
            }
            .padding(.horizontal, 9)
            .padding(.vertical, isCompactHeight ? 4 : 5)
            .background(Capsule().fill(theme.surfaceHover))
            .overlay(Capsule().strokeBorder(theme.borderHairline, lineWidth: 0.8))
        }
    }

    private var metronomeButton: some View {
        Button {
            HapticsManager.selection()
            onUpdateSettings { $0.metronomeEnabled.toggle() }
        } label: {
            HStack(spacing: 4) {
                Image(systemName: "metronome")
                    .font(.system(size: isCompactHeight ? 11 : 12, weight: .semibold))
                if !isCompactHeight {
                    Text(isEnglish ? "Click" : "节拍")
                        .font(.system(size: 11, weight: .semibold))
                }
            }
            .foregroundColor(settings.metronomeEnabled ? theme.goldBright : theme.textSecondary)
            .padding(.horizontal, isCompactHeight ? 8 : 10)
            .padding(.vertical, isCompactHeight ? 4 : 5)
            .background(
                Capsule()
                    .fill(settings.metronomeEnabled ? theme.goldSoft : theme.surfaceHover)
            )
            .overlay(
                Capsule()
                    .strokeBorder(settings.metronomeEnabled ? theme.borderGold : theme.borderHairline, lineWidth: 0.8)
            )
        }
        .buttonStyle(.plain)
        .accessibilityLabel(isEnglish ? "Metronome" : "节拍器")
    }

    private func handModeLabel(_ mode: HandPracticeMode) -> String {
        switch mode {
        case .both: return isEnglish ? "Both" : "双手"
        case .right: return isEnglish ? "RH" : "右手"
        case .left: return isEnglish ? "LH" : "左手"
        }
    }

    private func handModeActiveColor(_ mode: HandPracticeMode) -> Color {
        switch mode {
        case .both: return theme.goldBright
        case .right: return theme.rightHandBright
        case .left: return theme.leftHandBright
        }
    }

    private func handModeBgColor(_ mode: HandPracticeMode) -> Color {
        switch mode {
        case .both: return theme.goldSoft
        case .right: return theme.rightHandSoft
        case .left: return theme.leftHandSoft
        }
    }

    private func noteBadgeLabel(_ mode: NoteBadgeMode) -> String {
        switch mode {
        case .finger: return isEnglish ? "Finger" : "指法"
        case .solfege: return isEnglish ? "Solfege" : "唱名"
        case .note: return isEnglish ? "Note" : "音名"
        case .jianpu: return isEnglish ? "Jianpu" : "简谱"
        case .none: return isEnglish ? "Off" : "关"
        }
    }

    private func formatDuration(_ sec: Double) -> String {
        let clamped = max(0, Int(sec.rounded()))
        let mins = clamped / 60
        let rem = clamped % 60
        return String(format: "%d:%02d", mins, rem)
    }
}
