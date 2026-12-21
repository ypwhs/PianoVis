import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { collectSongPreviews, packSongPreviews } from '../../scripts/pack_song_previews.mjs';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '../..');
const outDir = path.join(repoRoot, 'ios', 'PianoVis', 'Resources', 'NativeData');

function ensureDir(dirPath) {
  mkdirSync(dirPath, { recursive: true });
}

function copyDirectoryFiles(srcDir, dstDir, filterFn) {
  ensureDir(dstDir);
  const files = readdirSync(srcDir)
    .filter((name) => (filterFn ? filterFn(name) : true))
    .sort();
  let copied = 0;
  for (const name of files) {
    const srcPath = path.join(srcDir, name);
    if (!statSync(srcPath).isFile()) continue;
    copyFileSync(srcPath, path.join(dstDir, name));
    copied += 1;
  }
  return copied;
}

async function loadTypeScriptDataModules() {
  const entrySource = `
    export { SONG_CATALOG } from './src/data/songCatalog.ts';
    export { SONGS } from './src/data/songs/index.ts';
    export { SONG_META_EN } from './src/data/songMetaEn.ts';
    export { getSongPopularity, extractDisplayArtist } from './src/data/songPopularity.ts';
    export { formatComposerForLang, translateOriginalLangToEn } from './src/data/songMetaEnLoader.ts';
  `;

  const result = await esbuild.build({
    stdin: {
      contents: entrySource,
      resolveDir: repoRoot,
      sourcefile: 'export_entry.ts',
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    write: false,
    plugins: [
      {
        name: 'stub-react',
        setup(build) {
          build.onResolve({ filter: /^react$/ }, () => ({
            path: 'react',
            namespace: 'stub-react',
          }));
          build.onLoad({ filter: /.*/, namespace: 'stub-react' }, () => ({
            contents: 'export function useEffect() {} export function useState(v) { return [v, () => {}]; }',
            loader: 'js',
          }));
        },
      },
    ],
    define: {
      'import.meta.env': '{}',
    },
    logLevel: 'silent',
  });

  const code = result.outputFiles[0].text;
  const tmpBase = process.env.TMPDIR || os.tmpdir();
  ensureDir(tmpBase);
  const bundlePath = path.join(
    tmpBase,
    `pianovis-export-${process.pid}-${Date.now()}.mjs`,
  );
  writeFileSync(bundlePath, code, 'utf8');
  try {
    return await import(pathToFileURL(bundlePath).href);
  } finally {
    rmSync(bundlePath, { force: true });
  }
}

function normalizeScoreFile(entry) {
  if (entry.scoreUrl && typeof entry.scoreUrl === 'string') {
    const clean = entry.scoreUrl.split(/[?#]/, 1)[0].replace(/^\/+/, '');
    if (clean.startsWith('scores/')) {
      return clean;
    }
    return `scores/${path.basename(clean)}`;
  }
  return `scores/${entry.id}.json`;
}

async function main() {
  const startedAt = Date.now();
  const {
    SONG_CATALOG,
    SONGS,
    SONG_META_EN,
    getSongPopularity,
    extractDisplayArtist,
    formatComposerForLang,
    translateOriginalLangToEn,
  } = await loadTypeScriptDataModules();

  ensureDir(outDir);
  const scoresOutDir = path.join(outDir, 'scores');
  const salamanderOutDir = path.join(outDir, 'audio', 'salamander');
  const solfegeOutDir = path.join(outDir, 'audio', 'solfege');
  const handsOutDir = path.join(outDir, 'models', 'hands');

  ensureDir(scoresOutDir);
  ensureDir(salamanderOutDir);
  ensureDir(solfegeOutDir);
  ensureDir(handsOutDir);

  // 1. Copy all public/scores/*.json
  const copiedScores = copyDirectoryFiles(
    path.join(repoRoot, 'public', 'scores'),
    scoresOutDir,
    (name) => name.endsWith('.json'),
  );

  // 2. Emit JSON score files for built-in songs that do not have a scoreUrl on disk
  const builtinById = new Map(SONGS.map((song) => [song.id, song]));
  let emittedBuiltins = 0;
  for (const entry of SONG_CATALOG) {
    const relScoreFile = normalizeScoreFile(entry);
    const dstScorePath = path.join(outDir, relScoreFile);
    if (!existsSync(dstScorePath)) {
      const builtin = builtinById.get(entry.id);
      if (!builtin) {
        throw new Error(`Missing score file and built-in definition for song: ${entry.id}`);
      }
      const payload = {
        notes: builtin.notes,
        pedalEvents: builtin.pedalEvents ?? [],
        dynamics: builtin.dynamics ?? [],
        totalBeats: builtin.totalBeats,
        pickupBeats: builtin.pickupBeats ?? 0,
      };
      if (builtin.timeSignatureChanges && builtin.timeSignatureChanges.length > 0) {
        payload.timeSignatureChanges = builtin.timeSignatureChanges;
      }
      writeFileSync(dstScorePath, JSON.stringify(payload), 'utf8');
      emittedBuiltins += 1;
    }
  }

  // 3. Compute deterministic 1-based popularityRank (1 = most popular)
  const scoredEntries = SONG_CATALOG.map((entry, idx) => ({
    id: entry.id,
    idx,
    score: getSongPopularity(entry),
  }));
  scoredEntries.sort((a, b) => b.score - a.score || a.idx - b.idx);
  const rankById = new Map();
  const scoreById = new Map();
  scoredEntries.forEach((item, rankIdx) => {
    rankById.set(item.id, rankIdx + 1);
    scoreById.set(item.id, item.score);
  });

  // 4. Build catalog.json
  const catalogEntries = SONG_CATALOG.map((entry) => {
    const enMeta = SONG_META_EN[entry.id];
    const scoreFile = normalizeScoreFile(entry);
    const fullScorePath = path.join(outDir, scoreFile);
    if (!existsSync(fullScorePath)) {
      throw new Error(`Expected exported score file missing: ${fullScorePath}`);
    }

    const composerEn = formatComposerForLang(entry.composer, 'en');
    const artistZh = extractDisplayArtist(entry.composer);

    let names = null;
    if (entry.names) {
      names = {
        popular: entry.names.popular ?? null,
        officialZh: entry.names.officialZh ?? null,
        officialEn: entry.names.officialEn ?? null,
        original: entry.names.original ?? null,
        originalLang: entry.names.originalLang ?? null,
        originalLangEn:
          enMeta?.originalLang ?? translateOriginalLangToEn(entry.names.originalLang) ?? null,
        catalogOpus: entry.names.catalogOpus ?? enMeta?.catalogOpus ?? null,
      };
    }

    return {
      id: entry.id,
      slug: entry.slug ?? entry.id,
      titleZh: entry.titleZh,
      titleEn: entry.titleEn,
      composer: entry.composer,
      composerEn,
      artistZh,
      category: entry.category,
      difficulty: entry.difficulty,
      difficultyLabel: entry.difficultyLabel,
      bpm: entry.bpm,
      tempoMarking: entry.tempoMarking,
      timeSignature: entry.timeSignature,
      timeSignatureChanges:
        entry.timeSignatureChanges && entry.timeSignatureChanges.length > 0
          ? entry.timeSignatureChanges
          : null,
      keySignature: entry.keySignature,
      pickupBeats: entry.pickupBeats ?? 0,
      totalBeats: entry.totalBeats,
      noteCount: entry.noteCount,
      description: entry.description,
      descriptionEn: enMeta?.description ?? entry.description,
      techniqueFocus: entry.techniqueFocus ?? [],
      techniqueFocusEn: enMeta?.techniqueFocus ?? entry.techniqueFocus ?? [],
      accentColor: entry.accentColor,
      scoreFile,
      popularityRank: rankById.get(entry.id) ?? SONG_CATALOG.length,
      popularityScore: scoreById.get(entry.id) ?? 50,
      names,
      year: entry.year ?? enMeta?.year ?? null,
      eraOrStyle: entry.eraOrStyle ?? null,
      eraOrStyleEn: enMeta?.eraOrStyle ?? entry.eraOrStyle ?? null,
      detailedIntro: entry.detailedIntro ?? entry.description,
      detailedIntroEn:
        enMeta?.detailedIntro ??
        enMeta?.description ??
        entry.detailedIntro ??
        entry.description,
      practiceTips: entry.practiceTips ?? [],
      practiceTipsEn: enMeta?.practiceTips ?? entry.practiceTips ?? [],
    };
  });

  const catalogJsonPath = path.join(outDir, 'catalog.json');
  writeFileSync(catalogJsonPath, JSON.stringify(catalogEntries), 'utf8');

  // 5. Pack PVSP v1 previews
  const previewCollection = collectSongPreviews();
  const previewPack = packSongPreviews(previewCollection.entries);
  const previewBinPath = path.join(outDir, 'song-previews.v1.bin');
  writeFileSync(previewBinPath, previewPack);

  // 6. Copy Salamander MP3s, Solfege voice-bank.json, and 3D hand GLBs
  const copiedAudio = copyDirectoryFiles(
    path.join(repoRoot, 'public', 'audio', 'salamander'),
    salamanderOutDir,
    (name) => name.endsWith('.mp3'),
  );
  copyFileSync(
    path.join(repoRoot, 'public', 'audio', 'solfege', 'voice-bank.json'),
    path.join(solfegeOutDir, 'voice-bank.json'),
  );
  copyFileSync(
    path.join(repoRoot, 'public', 'models', 'hands', 'left.glb'),
    path.join(handsOutDir, 'left.glb'),
  );
  copyFileSync(
    path.join(repoRoot, 'public', 'models', 'hands', 'right.glb'),
    path.join(handsOutDir, 'right.glb'),
  );

  // 7. Verify category counts & integrity
  const categoryCounts = {};
  for (const item of catalogEntries) {
    categoryCounts[item.category] = (categoryCounts[item.category] ?? 0) + 1;
  }

  const elapsedMs = Date.now() - startedAt;
  console.log(
    `Exported NativeData in ${elapsedMs}ms:\n` +
      `  catalog.json: ${catalogEntries.length} songs (${JSON.stringify(categoryCounts)})\n` +
      `  song-previews.v1.bin: ${previewCollection.entries.length} previews (${previewPack.length} bytes)\n` +
      `  scores/*.json: ${copiedScores} copied + ${emittedBuiltins} built-in emitted = ${copiedScores + emittedBuiltins}\n` +
      `  audio/salamander/*.mp3: ${copiedAudio} files\n` +
      `  audio/solfege/voice-bank.json + models/hands/{left,right}.glb: OK`,
  );
}

main().catch((err) => {
  console.error('export_native_resources failed:', err);
  process.exit(1);
});
