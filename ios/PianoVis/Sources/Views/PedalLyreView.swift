import SwiftUI

struct PedalLyreView: View {
    let pedalActive: Bool
    let isEnglish: Bool
    let onManualPedalChange: (Bool) -> Void

    @State private var isPressed = false

    private var effectiveActive: Bool {
        pedalActive || isPressed
    }

    var body: some View {
        HStack(spacing: 12) {
            passivePedal(label: isEnglish ? "Una" : "弱音")
            passivePedal(label: isEnglish ? "Sost" : "选择")
            sustainPedalButton
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(
                    LinearGradient(
                        colors: [
                            Color(hex: 0x1A1610, opacity: 0.86),
                            Color(hex: 0x0C0A08, opacity: 0.92),
                        ],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                )
        )
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(
                    effectiveActive
                        ? Color(hex: 0xF5C85B, opacity: 0.65)
                        : Color(hex: 0xD4AF5A, opacity: 0.28),
                    lineWidth: effectiveActive ? 1.2 : 0.9
                )
        )
        .shadow(
            color: effectiveActive
                ? Color(hex: 0xF5C85B, opacity: 0.30)
                : Color.black.opacity(0.45),
            radius: effectiveActive ? 14 : 8,
            x: 0,
            y: 4
        )
        .accessibilityElement(children: .contain)
    }

    private func passivePedal(label: String) -> some View {
        VStack(spacing: 4) {
            brassLever(depressed: false, glowing: false, width: 12, height: 26)
            Text(label)
                .font(.system(size: 8.5, weight: .semibold))
                .foregroundColor(Color(hex: 0x9E8F6B, opacity: 0.72))
                .lineLimit(1)
        }
        .frame(width: 28)
        .opacity(0.75)
    }

    private var sustainPedalButton: some View {
        VStack(spacing: 4) {
            brassLever(depressed: effectiveActive, glowing: effectiveActive, width: 14, height: 26)
            Text(isEnglish ? "Ped" : "延音")
                .font(.system(size: 8.5, weight: .bold))
                .foregroundColor(effectiveActive ? Color(hex: 0xFCD34D) : Color(hex: 0xD4AF5A))
                .lineLimit(1)
        }
        .frame(width: 34)
        .contentShape(Rectangle().inset(by: -8))
        .gesture(
            DragGesture(minimumDistance: 0)
                .onChanged { _ in
                    if !isPressed {
                        isPressed = true
                        HapticsManager.light()
                        onManualPedalChange(true)
                    }
                }
                .onEnded { _ in
                    if isPressed {
                        isPressed = false
                        onManualPedalChange(false)
                    }
                }
        )
        .onDisappear {
            if isPressed {
                isPressed = false
                onManualPedalChange(false)
            }
        }
        .accessibilityLabel(isEnglish ? "Sustain Pedal" : "延音踏板")
        .accessibilityAddTraits(.isButton)
    }

    private func brassLever(depressed: Bool, glowing: Bool, width: CGFloat, height: CGFloat) -> some View {
        ZStack(alignment: .bottom) {
            Capsule(style: .continuous)
                .fill(Color.black.opacity(0.55))
                .frame(width: width + 4, height: height + 3)

            Capsule(style: .continuous)
                .fill(
                    LinearGradient(
                        colors: glowing
                            ? [Color(hex: 0xFEF08A), Color(hex: 0xEAB308), Color(hex: 0xA16207)]
                            : [Color(hex: 0xE6C875), Color(hex: 0xB88E2F), Color(hex: 0x735617)],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )
                )
                .frame(width: width, height: depressed ? height * 0.78 : height)
                .overlay(
                    Capsule(style: .continuous)
                        .strokeBorder(
                            Color.white.opacity(glowing ? 0.55 : 0.25),
                            lineWidth: 0.7
                        )
                )
                .offset(y: depressed ? 1.5 : 0)
                .shadow(
                    color: glowing ? Color(hex: 0xFCD34D, opacity: 0.65) : .clear,
                    radius: glowing ? 6 : 0
                )
                .animation(.spring(response: 0.14, dampingFraction: 0.75), value: depressed)
        }
    }
}
