import Foundation

public enum ScoreLoaderError: Error, LocalizedError {
    case nativeDataMissing
    case scoreFileMissing(String)
    case songNotFound(String)

    public var errorDescription: String? {
        switch self {
        case .nativeDataMissing:
            return "NativeData directory is missing from app bundle."
        case .scoreFileMissing(let path):
            return "Score file not found: \(path)"
        case .songNotFound(let songId):
            return "Song not found in catalog: \(songId)"
        }
    }
}

public actor ScoreLoader {
    public static let shared = ScoreLoader()

    private let maxCacheEntries = 24
    private var cache: [String: SongScore] = [:]
    private var cacheOrder: [String] = []

    public init() {}

    public func clearCache() {
        cache.removeAll()
        cacheOrder.removeAll()
    }

    public func loadScore(for entry: SongCatalogEntry) async throws -> SongScore {
        if let cached = cache[entry.id] {
            touchCacheKey(entry.id)
            return cached
        }

        guard let rootURL = CatalogStore.nativeDataRootURL() else {
            throw ScoreLoaderError.nativeDataMissing
        }
        let scoreURL = rootURL.appendingPathComponent(entry.scoreFile)
        guard FileManager.default.fileExists(atPath: scoreURL.path) else {
            throw ScoreLoaderError.scoreFileMissing(entry.scoreFile)
        }

        let fallbackTotalBeats = entry.totalBeats
        let fallbackPickup = entry.pickupBeats

        let normalizedScore: SongScore = try await Task.detached(priority: .userInitiated) {
            let data = try Data(contentsOf: scoreURL, options: .mappedIfSafe)
            let rawScore = try JSONDecoder().decode(SongScore.self, from: data)
            return Self.normalizeScore(
                rawScore,
                fallbackTotalBeats: fallbackTotalBeats,
                fallbackPickup: fallbackPickup
            )
        }.value

        storeInCache(normalizedScore, forKey: entry.id)
        return normalizedScore
    }

    public func loadSong(for entry: SongCatalogEntry) async throws -> SongDefinition {
        let score = try await loadScore(for: entry)
        return SongDefinition(meta: entry, score: score)
    }

    public func loadSong(id: String) async throws -> SongDefinition {
        guard let entry = CatalogStore.shared.entry(for: id) else {
            throw ScoreLoaderError.songNotFound(id)
        }
        return try await loadSong(for: entry)
    }

    private func touchCacheKey(_ key: String) {
        if let idx = cacheOrder.firstIndex(of: key) {
            cacheOrder.remove(at: idx)
        }
        cacheOrder.append(key)
    }

    private func storeInCache(_ score: SongScore, forKey key: String) {
        cache[key] = score
        touchCacheKey(key)
        while cacheOrder.count > maxCacheEntries {
            let evicted = cacheOrder.removeFirst()
            cache.removeValue(forKey: evicted)
        }
    }

    // MARK: - Score Normalization & Rolled Voice Restoration

    private static func normalizeScore(
        _ score: SongScore,
        fallbackTotalBeats: Double,
        fallbackPickup: Double?
    ) -> SongScore {
        let sortedNotes = score.notes.sorted { lhs, rhs in
            if lhs.startBeat != rhs.startBeat {
                return lhs.startBeat < rhs.startBeat
            }
            return lhs.midi < rhs.midi
        }
        let assignedNotes = assignRolledVoices(sortedNotes)
        let sortedPedals = score.pedalEvents.sorted { $0.startBeat < $1.startBeat }
        let sortedDynamics = score.dynamics.sorted { $0.beat < $1.beat }
        let total = score.totalBeats > 0 ? score.totalBeats : max(1.0, fallbackTotalBeats)

        return SongScore(
            notes: assignedNotes,
            pedalEvents: sortedPedals,
            dynamics: sortedDynamics,
            totalBeats: total,
            pickupBeats: score.pickupBeats ?? fallbackPickup,
            timeSignatureChanges: score.timeSignatureChanges
        )
    }

    /// Faithfully ports `assignRolledVoices` from `src/utils/handReach.ts` so ascending
    /// rolled accompaniment chords split across the pitch hand boundary are assigned to LH.
    private static func assignRolledVoices(_ notes: [NoteEvent]) -> [NoteEvent] {
        guard notes.count >= 4 else { return notes }

        let beatEps = 1e-6
        let anchorWindow = 0.06
        let maxStep = 0.14
        let maxSpread = 0.30
        let maxEndDiff = 0.25
        let minOverlap = 0.20
        let maxPolyphony = 5
        let maxLeftRescueMidi = 72
        let maxCrossBeatSpan = 10

        var result = notes
        var heldUntil = -Double.infinity

        for idx in 0..<(notes.count - 1) {
            let first = notes[idx]
            let second = notes[idx + 1]
            let reversed = second.startBeat == first.startBeat && first.hand == .right
            let bass = reversed ? second : first
            let top = reversed ? first : second

            let hasSustain = heldUntil > bass.startBeat + beatEps
            heldUntil = max(heldUntil, first.endBeat)

            if hasSustain
                || bass.hand != .left
                || top.hand != .right
                || (bass.isCrossover ?? false)
                || (top.isCrossover ?? false)
                || top.startBeat - bass.startBeat > anchorWindow
                || top.velocity - bass.velocity < 0.10 {
                continue
            }

            var last = bass
            var minEnd = bass.endBeat
            var maxEnd = minEnd
            var endIdx = idx + 2

            while endIdx < notes.count && endIdx - idx <= maxPolyphony {
                let candidate = notes[endIdx]
                let gap = candidate.startBeat - last.startBeat
                if gap <= beatEps
                    || gap > maxStep + beatEps
                    || candidate.startBeat - bass.startBeat > maxSpread + beatEps
                    || (candidate.isCrossover ?? false)
                    || candidate.midi <= last.midi
                    || candidate.midi >= top.midi
                    || candidate.midi > maxLeftRescueMidi
                    || candidate.midi - bass.midi > maxCrossBeatSpan
                    || abs(candidate.velocity - bass.velocity) > 0.06 {
                    break
                }
                minEnd = min(minEnd, candidate.endBeat)
                maxEnd = max(maxEnd, candidate.endBeat)
                last = candidate
                endIdx += 1
            }

            if endIdx - idx < 4
                || last.hand != .right
                || top.endBeat <= last.startBeat
                || maxEnd - minEnd > maxEndDiff + beatEps
                || minEnd - last.startBeat < minOverlap {
                continue
            }
            if endIdx < notes.count && notes[endIdx].startBeat <= bass.startBeat + maxSpread {
                continue
            }

            var checkIdx = endIdx
            while checkIdx < notes.count
                && notes[checkIdx].startBeat < maxEnd - beatEps
                && notes[checkIdx].hand == .right {
                checkIdx += 1
            }
            if checkIdx < notes.count && notes[checkIdx].startBeat < maxEnd - beatEps {
                continue
            }

            for replaceIdx in (idx + 2)..<endIdx where notes[replaceIdx].hand == .right {
                result[replaceIdx] = notes[replaceIdx].withHand(.left)
            }
        }

        return result
    }
}
