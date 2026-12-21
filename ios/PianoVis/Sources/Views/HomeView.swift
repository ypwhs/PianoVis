import SwiftUI

struct HomeView: View {
    @Environment(\.pianoTheme) private var theme
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @ObservedObject var appVM: AppViewModel

    private var isEnglish: Bool { appVM.isEnglish }

    var body: some View {
        GeometryReader { geometry in
            let metrics = AdaptiveLayoutMetrics(
                size: geometry.size,
                horizontalSizeClass: horizontalSizeClass,
                verticalSizeClass: verticalSizeClass
            )
            let columns = Array(
                repeating: GridItem(.flexible(), spacing: metrics.homeGridSpacing),
                count: metrics.homeColumnCount
            )

            ZStack {
                theme.pageGradient.ignoresSafeArea()
                ambientGlows.ignoresSafeArea()

                ScrollView {
                    LazyVStack(alignment: .leading, spacing: metrics.isCompactHeight ? 14 : 18) {
                        headerSection(metrics: metrics)
                        searchBar
                        categoryPills
                        filterControlsBar

                        if let error = appVM.loadError {
                            errorBanner(error)
                        }

                        if appVM.groupedSections.isEmpty {
                            emptyState
                        } else {
                            ForEach(appVM.groupedSections) { section in
                                sectionView(section, columns: columns, metrics: metrics)
                            }
                        }
                    }
                    .frame(maxWidth: metrics.homeMaxContentWidth ?? .infinity, alignment: .leading)
                    .padding(.horizontal, metrics.homeHorizontalPadding)
                    .padding(.top, metrics.isCompactHeight ? 8 : 12)
                    .padding(.bottom, 32)
                    .frame(maxWidth: .infinity)
                }
                .scrollDismissesKeyboard(.interactively)
            }
        }
    }

    private var ambientGlows: some View {
        ZStack {
            RadialGradient(
                colors: [theme.gold.opacity(theme.isDark ? 0.14 : 0.08), .clear],
                center: .top,
                startRadius: 10,
                endRadius: 420
            )
            RadialGradient(
                colors: [theme.leftHand.opacity(theme.isDark ? 0.07 : 0.05), .clear],
                center: UnitPoint(x: 0.9, y: 0.22),
                startRadius: 0,
                endRadius: 320
            )
        }
        .allowsHitTesting(false)
    }

    private func headerSection(metrics: AdaptiveLayoutMetrics) -> some View {
        HStack(alignment: .center, spacing: 12) {
            HStack(spacing: 11) {
                Image("LaunchLogo")
                    .resizable()
                    .scaledToFit()
                    .frame(width: metrics.isCompactHeight ? 34 : 40, height: metrics.isCompactHeight ? 34 : 40)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .shadow(color: theme.gold.opacity(0.28), radius: 8, y: 2)

                VStack(alignment: .leading, spacing: 2) {
                    Text("PianoVis")
                        .font(PianoFont.display(metrics.isCompactHeight ? 21 : 24, weight: .bold))
                        .foregroundColor(theme.gold)
                    Text(isEnglish
                         ? "\(appVM.catalogEntries.count) scores · Offline 3D Grand Piano"
                         : "\(appVM.catalogEntries.count) 首精选 · 原生离线 3D 钢琴")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundColor(theme.textMuted)
                        .lineLimit(1)
                }
            }

            Spacer(minLength: 8)

            HStack(spacing: 8) {
                Button {
                    appVM.toggleLanguage()
                } label: {
                    Text(isEnglish ? "中文" : "EN")
                        .font(.system(size: 12, weight: .bold))
                        .foregroundColor(theme.textSecondary)
                        .padding(.horizontal, 11)
                        .frame(height: 34)
                        .glassCapsule(theme: theme)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(isEnglish ? "Switch to Chinese" : "切换为英文")

                Button {
                    appVM.toggleTheme()
                } label: {
                    Image(systemName: appVM.isDarkTheme ? "sun.max.fill" : "moon.stars.fill")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundColor(theme.goldBright)
                        .frame(width: 34, height: 34)
                        .glassCapsule(theme: theme)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(isEnglish ? "Toggle Theme" : "切换深浅主题")
            }
        }
    }

    private var searchBar: some View {
        HStack(spacing: 10) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 14, weight: .medium))
                .foregroundColor(theme.gold)

            TextField(
                isEnglish ? "Search title, composer, opus, key…" : "搜索曲名、作曲家、编号、调号…",
                text: $appVM.searchQuery
            )
            .font(.system(size: 14.5))
            .foregroundColor(theme.textPrimary)
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)

            if !appVM.searchQuery.isEmpty {
                Button {
                    appVM.searchQuery = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 15))
                        .foregroundColor(theme.textMuted)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 13)
        .padding(.vertical, 10)
        .glassCard(theme: theme, cornerRadius: 14)
    }

    private var categoryPills: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                categoryPill(
                    title: isEnglish ? "All" : "全部",
                    count: appVM.categoryCount(nil),
                    selected: appVM.selectedCategory == nil
                ) {
                    HapticsManager.selection()
                    appVM.selectedCategory = nil
                }

                ForEach(SongCategory.allCases, id: \.self) { category in
                    categoryPill(
                        title: shortCategoryLabel(category),
                        count: appVM.categoryCount(category),
                        selected: appVM.selectedCategory == category
                    ) {
                        HapticsManager.selection()
                        appVM.selectedCategory = category
                    }
                }
            }
            .padding(.vertical, 2)
        }
    }

    private func categoryPill(title: String, count: Int, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Text(title)
                    .font(.system(size: 13, weight: selected ? .bold : .medium))
                Text("\(count)")
                    .font(PianoFont.mono(11, weight: .semibold))
                    .opacity(selected ? 0.92 : 0.65)
            }
            .foregroundColor(selected ? Color(hex: 0x0A0C12) : theme.textSecondary)
            .padding(.horizontal, 13)
            .padding(.vertical, 8)
            .background(
                Capsule()
                    .fill(
                        selected
                            ? AnyShapeStyle(LinearGradient(colors: [theme.goldBright, theme.gold], startPoint: .topLeading, endPoint: .bottomTrailing))
                            : AnyShapeStyle(theme.surface)
                    )
            )
            .overlay(
                Capsule()
                    .strokeBorder(selected ? Color.clear : theme.borderHairline, lineWidth: 1)
            )
        }
        .buttonStyle(.plain)
    }

    private var filterControlsBar: some View {
        VStack(alignment: .leading, spacing: 10) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    Menu {
                        ForEach(HomeGroupBy.allCases) { mode in
                            Button {
                                HapticsManager.selection()
                                appVM.groupBy = mode
                            } label: {
                                if appVM.groupBy == mode {
                                    Label(mode.label(isEnglish: isEnglish), systemImage: "checkmark")
                                } else {
                                    Text(mode.label(isEnglish: isEnglish))
                                }
                            }
                        }
                    } label: {
                        filterMenuChip(icon: "rectangle.grid.2x2", text: appVM.groupBy.label(isEnglish: isEnglish))
                    }

                    Menu {
                        ForEach(HomeSortBy.allCases) { mode in
                            Button {
                                HapticsManager.selection()
                                appVM.sortBy = mode
                            } label: {
                                if appVM.sortBy == mode {
                                    Label(mode.label(isEnglish: isEnglish), systemImage: "checkmark")
                                } else {
                                    Text(mode.label(isEnglish: isEnglish))
                                }
                            }
                        }
                    } label: {
                        filterMenuChip(icon: "arrow.up.arrow.down", text: appVM.sortBy.label(isEnglish: isEnglish))
                    }

                    Menu {
                        ForEach(HomeKeyFilter.allCases) { kf in
                            Button {
                                HapticsManager.selection()
                                appVM.keyFilter = kf
                            } label: {
                                if appVM.keyFilter == kf {
                                    Label(kf.label(isEnglish: isEnglish), systemImage: "checkmark")
                                } else {
                                    Text(kf.label(isEnglish: isEnglish))
                                }
                            }
                        }
                    } label: {
                        filterMenuChip(icon: "music.note", text: appVM.keyFilter.label(isEnglish: isEnglish))
                    }

                    if appVM.hasActiveFilters {
                        Button {
                            appVM.resetFilters()
                        } label: {
                            Image(systemName: "arrow.counterclockwise")
                                .font(.system(size: 12, weight: .bold))
                                .foregroundColor(theme.goldBright)
                                .frame(width: 30, height: 30)
                                .background(Circle().fill(theme.goldSoft))
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(isEnglish ? "Reset filters" : "重置筛选")
                    }
                }
                .padding(.vertical, 1)
            }

            // 1–10 Grade quick chips
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    gradeChip(label: isEnglish ? "All Grades" : "全等级", selected: appVM.selectedDifficulty == nil) {
                        HapticsManager.selection()
                        appVM.selectedDifficulty = nil
                    }
                    ForEach(1...10, id: \.self) { grade in
                        gradeChip(
                            label: isEnglish ? "Lv.\(grade)" : "\(grade)级",
                            selected: appVM.selectedDifficulty == grade
                        ) {
                            HapticsManager.selection()
                            appVM.selectedDifficulty = (appVM.selectedDifficulty == grade) ? nil : grade
                        }
                    }
                }
            }
        }
    }

    private func filterMenuChip(icon: String, text: String) -> some View {
        HStack(spacing: 5) {
            Image(systemName: icon)
                .font(.system(size: 10.5, weight: .semibold))
                .foregroundColor(theme.gold)
            Text(text)
                .font(.system(size: 12, weight: .semibold))
                .foregroundColor(theme.textPrimary)
                .lineLimit(1)
                .fixedSize(horizontal: true, vertical: false)
            Image(systemName: "chevron.down")
                .font(.system(size: 9, weight: .semibold))
                .foregroundColor(theme.textMuted)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .glassCapsule(theme: theme)
    }

    private func gradeChip(label: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(label)
                .font(.system(size: 11, weight: selected ? .bold : .medium))
                .foregroundColor(selected ? theme.goldBright : theme.textMuted)
                .padding(.horizontal, 9)
                .padding(.vertical, 4.5)
                .background(Capsule().fill(selected ? theme.goldSoft : theme.surfaceHover.opacity(0.6)))
                .overlay(Capsule().strokeBorder(selected ? theme.borderGold : theme.borderSubtle, lineWidth: 0.8))
        }
        .buttonStyle(.plain)
    }

    private func sectionView(
        _ section: HomeSectionGroup,
        columns: [GridItem],
        metrics: AdaptiveLayoutMetrics
    ) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(section.title)
                    .font(PianoFont.display(19, weight: .bold))
                    .foregroundColor(theme.textPrimary)
                Text("\(section.entries.count)")
                    .font(PianoFont.mono(12, weight: .semibold))
                    .foregroundColor(theme.gold)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(Capsule().fill(theme.goldSoft))
                Spacer()
                if let subtitle = section.subtitle {
                    Text(subtitle)
                        .font(.system(size: 11.5))
                        .foregroundColor(theme.textMuted)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
            }
            .padding(.top, 6)

            LazyVGrid(columns: columns, spacing: metrics.homeGridSpacing) {
                ForEach(section.entries) { entry in
                    SongCardView(
                        entry: entry,
                        isEnglish: isEnglish,
                        isLoading: appVM.loadingSongId == entry.id,
                        playCount: appVM.playCount(for: entry.id),
                        coverHeight: metrics.homeCoverHeight
                    ) {
                        appVM.selectSong(entry)
                    }
                }
            }
        }
    }

    private func errorBanner(_ message: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundColor(theme.rose)
            Text(message)
                .font(.system(size: 13, weight: .medium))
                .foregroundColor(theme.textPrimary)
            Spacer()
            Button {
                appVM.loadError = nil
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 12, weight: .bold))
                    .foregroundColor(theme.textMuted)
            }
        }
        .padding(12)
        .glassCard(theme: theme, cornerRadius: 12)
    }

    private var emptyState: some View {
        VStack(spacing: 12) {
            Image(systemName: "music.note.list")
                .font(.system(size: 36))
                .foregroundColor(theme.textMuted)
            Text(isEnglish ? "No matching scores found" : "未找到匹配的曲目")
                .font(.system(size: 16, weight: .semibold))
                .foregroundColor(theme.textPrimary)
            Button {
                appVM.resetFilters()
            } label: {
                Text(isEnglish ? "Clear Filters" : "清空筛选条件")
                    .font(.system(size: 13, weight: .bold))
                    .foregroundColor(theme.goldBright)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 8)
                    .background(Capsule().fill(theme.goldSoft))
            }
            .buttonStyle(.plain)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 60)
    }

    private func shortCategoryLabel(_ category: SongCategory) -> String {
        switch category {
        case .beginner: return isEnglish ? "Beginner" : "启蒙"
        case .etude: return isEnglish ? "Etude" : "练习曲"
        case .classical: return isEnglish ? "Classical" : "古典"
        case .modern: return isEnglish ? "Modern" : "现代"
        case .ost: return isEnglish ? "OST" : "影视"
        case .pop: return isEnglish ? "Pop" : "流行"
        }
    }
}
