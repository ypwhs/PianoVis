import React, { useEffect, useState } from 'react';
import { Keyboard, RotateCcw, X } from 'lucide-react';
import { AudioEngineMode, VisualizerSettings } from '../types/piano';
import { pianoAudio, SALAMANDER_SAMPLE_NOTES } from '../audio/pianoAudio';
import { getUiText, useAppPreferences } from '../i18n';
import { getPedalLabel } from '../utils/musicTheory';

export interface SettingsDrawerProps {
  open: boolean;
  settings: VisualizerSettings;
  cameraAdjusted?: boolean;
  onClose: () => void;
  onResetCamera?: () => void;
  onUpdateSettings: (patch: Partial<VisualizerSettings>) => void;
}

const WHITE_KEYS_GUIDE = [
  { key: 'A', note: 'C4' },
  { key: 'S', note: 'D4' },
  { key: 'D', note: 'E4' },
  { key: 'F', note: 'F4' },
  { key: 'G', note: 'G4' },
  { key: 'H', note: 'A4' },
  { key: 'J', note: 'B4' },
  { key: 'K', note: 'C5' },
  { key: 'L', note: 'D5' },
  { key: ';', note: 'E5' },
];

const BLACK_KEYS_GUIDE = [
  { key: 'W', leftPct: 10 },
  { key: 'E', leftPct: 20 },
  { key: 'T', leftPct: 40 },
  { key: 'Y', leftPct: 50 },
  { key: 'U', leftPct: 60 },
  { key: 'O', leftPct: 80 },
  { key: 'P', leftPct: 90 },
];

interface ToggleRowProps {
  label: string;
  desc: string;
  checked: boolean;
  onToggle: () => void;
}

const ToggleRow: React.FC<ToggleRowProps> = ({ label, desc, checked, onToggle }) => (
  <button
    type="button"
    className="toggle-row"
    role="switch"
    aria-checked={checked}
    onClick={onToggle}
  >
    <span className="toggle-info">
      <span className="toggle-label">{label}</span>
      <span className="toggle-desc">{desc}</span>
    </span>
    <span className={`switch ${checked ? 'on' : ''}`} aria-hidden="true" />
  </button>
);

interface EngineStatus {
  mode: AudioEngineMode;
  loadedCount: number;
  totalCount: number;
}

export const SettingsDrawer: React.FC<SettingsDrawerProps> = ({
  open,
  settings,
  cameraAdjusted = false,
  onClose,
  onResetCamera,
  onUpdateSettings,
}) => {
  const { lang } = useAppPreferences();
  const text = getUiText(lang).settingsDrawer;
  const [engineStatus, setEngineStatus] = useState<EngineStatus>(() => ({
    mode: pianoAudio.getEngineMode(),
    loadedCount: pianoAudio.getLoadedSampleCount(),
    totalCount: SALAMANDER_SAMPLE_NOTES.length,
  }));

  useEffect(() => {
    if (!open) return;
    setEngineStatus({
      mode: pianoAudio.getEngineMode(),
      loadedCount: pianoAudio.getLoadedSampleCount(),
      totalCount: SALAMANDER_SAMPLE_NOTES.length,
    });
    return pianoAudio.onStatusChange((mode, loadedCount, totalCount) => {
      setEngineStatus({ mode, loadedCount, totalCount });
    });
  }, [open]);

  const engineBadgeText =
    engineStatus.mode === 'salamander'
      ? text.engineSalamander
      : engineStatus.mode === 'loading'
        ? text.engineLoading(engineStatus.loadedCount, engineStatus.totalCount)
        : text.engineSynth;

  return (
    <>
      <div
        className={`drawer-backdrop ${open ? 'open' : ''}`}
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        className={`settings-drawer ${open ? 'open' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={text.title}
      >
        <div className="drawer-header">
          <h2 className="drawer-title">{text.title}</h2>
          <button
            type="button"
            className="btn-icon"
            onClick={onClose}
            aria-label={text.closeAria}
          >
            <X size={18} />
          </button>
        </div>

        <div className="drawer-body">
          {/* 1. 3D Stage & Camera */}
          <section className="drawer-section">
            <h3 className="drawer-section-title">{text.sectionStage}</h3>
            <div className="drawer-card">
              <div className="drawer-block">
                <div className="drawer-row-head">
                  <span className="drawer-row-label">{text.cameraLabel}</span>
                  {onResetCamera && (
                    <button
                      type="button"
                      className={`drawer-reset-cam-btn ${cameraAdjusted ? 'is-adjusted' : ''}`}
                      onClick={onResetCamera}
                    >
                      <RotateCcw size={12} aria-hidden="true" />
                      <span>{text.cameraResetBtn}</span>
                    </button>
                  )}
                </div>
                <div className="drawer-segmented" role="group" aria-label={text.cameraLabel}>
                  {text.cameraChoices.map((cam) => {
                    const active = settings.cameraPreset === cam.value;
                    return (
                      <button
                        key={cam.value}
                        type="button"
                        className={`drawer-choice ${active ? 'active' : ''}`}
                        aria-pressed={active}
                        onClick={() => {
                          onUpdateSettings({ cameraPreset: cam.value });
                          onResetCamera?.();
                        }}
                      >
                        {cam.label}
                      </button>
                    );
                  })}
                </div>
                <span className="toggle-desc">{text.cameraResetHint}</span>
              </div>

              <div className="drawer-divider" aria-hidden="true" />

              <ToggleRow
                label={text.handsLabel}
                desc={text.handsDesc}
                checked={settings.showHands}
                onToggle={() => onUpdateSettings({ showHands: !settings.showHands })}
              />

              <div className="drawer-divider" aria-hidden="true" />

              <div className="drawer-slider-row">
                <div className="drawer-slider-top">
                  <span className="drawer-row-label">{text.fallRate}</span>
                  <span className="drawer-value-readout">
                    {settings.waterfallSpeed.toFixed(1)}x
                  </span>
                </div>
                <input
                  type="range"
                  className="pv-slider"
                  min={0.6}
                  max={1.8}
                  step={0.1}
                  value={settings.waterfallSpeed}
                  onChange={(e) =>
                    onUpdateSettings({ waterfallSpeed: Number(e.target.value) })
                  }
                  aria-label={text.fallRate}
                />
              </div>
            </div>
          </section>

          {/* 2. Keyboard & Notation */}
          <section className="drawer-section">
            <h3 className="drawer-section-title">{text.sectionNotation}</h3>
            <div className="drawer-card">
              <div className="drawer-block">
                <span className="drawer-row-label">{text.sectionKeyLabels}</span>
                <div className="drawer-segmented" role="group" aria-label={text.sectionKeyLabels}>
                  {text.keyLabelChoices.map((opt) => {
                    const active = settings.keyLabelMode === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        className={`drawer-choice ${active ? 'active' : ''}`}
                        aria-pressed={active}
                        onClick={() => onUpdateSettings({ keyLabelMode: opt.value })}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="drawer-divider" aria-hidden="true" />

              <div className="drawer-block">
                <span className="drawer-row-label">{text.sectionBadge}</span>
                <div
                  className="drawer-segmented drawer-segmented-wrap"
                  role="group"
                  aria-label={text.sectionBadge}
                >
                  {text.badgeChoices.map((opt) => {
                    const active = settings.noteBadgeMode === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        className={`drawer-choice ${active ? 'active' : ''}`}
                        aria-pressed={active}
                        onClick={() =>
                          onUpdateSettings({
                            noteBadgeMode: opt.value,
                            showFingering: opt.value !== 'none',
                          })
                        }
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
                <span className="toggle-desc">{text.badgeHint}</span>
              </div>

              <div className="drawer-divider" aria-hidden="true" />

              <ToggleRow
                label={text.dynamicsLabel}
                desc={text.dynamicsDesc}
                checked={settings.showDynamics}
                onToggle={() => onUpdateSettings({ showDynamics: !settings.showDynamics })}
              />

              <div className="drawer-divider" aria-hidden="true" />

              <ToggleRow
                label={getPedalLabel('sustain', lang, true)}
                desc={text.pedalDesc}
                checked={settings.showPedal}
                onToggle={() => onUpdateSettings({ showPedal: !settings.showPedal })}
              />

              <div className="drawer-divider" aria-hidden="true" />

              <ToggleRow
                label={text.showLyricsBarLabel}
                desc={text.showLyricsBarDesc}
                checked={settings.showLyricsBar}
                onToggle={() => onUpdateSettings({ showLyricsBar: !settings.showLyricsBar })}
              />
            </div>
          </section>

          {/* 3. Solfege & Vocal Guide */}
          <section className="drawer-section">
            <h3 className="drawer-section-title">{text.sectionVocalLyrics}</h3>
            <div className="drawer-card">
              <div className="drawer-block">
                <span className="drawer-row-label">{text.solfegeSystemLabel}</span>
                <div
                  className="drawer-segmented drawer-segmented-2"
                  role="group"
                  aria-label={text.solfegeSystemLabel}
                >
                  <button
                    type="button"
                    className={`drawer-choice ${settings.solfegeSystem === 'fixed' ? 'active' : ''}`}
                    aria-pressed={settings.solfegeSystem === 'fixed'}
                    onClick={() => onUpdateSettings({ solfegeSystem: 'fixed' })}
                  >
                    {text.fixedDoOption}
                  </button>
                  <button
                    type="button"
                    className={`drawer-choice ${settings.solfegeSystem === 'movable' ? 'active' : ''}`}
                    aria-pressed={settings.solfegeSystem === 'movable'}
                    onClick={() => onUpdateSettings({ solfegeSystem: 'movable' })}
                  >
                    {text.movableDoOption}
                  </button>
                </div>
              </div>

              <div className="drawer-divider" aria-hidden="true" />

              <div className="drawer-block">
                <span className="drawer-row-label">{text.vocalModeLabel}</span>
                <div className="drawer-segmented" role="group" aria-label={text.vocalModeLabel}>
                  {text.vocalChoices.map((opt) => {
                    const active = settings.vocalSolfegeMode === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        className={`drawer-choice ${active ? 'active' : ''}`}
                        aria-pressed={active}
                        onClick={() => onUpdateSettings({ vocalSolfegeMode: opt.value })}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
                <span className="toggle-desc">{text.vocalModeHint}</span>
              </div>

              {settings.vocalSolfegeMode !== 'off' && (
                <>
                  <div className="drawer-divider" aria-hidden="true" />
                  <div className="drawer-slider-row">
                    <div className="drawer-slider-top">
                      <span className="drawer-row-label drawer-row-label-muted">
                        {text.vocalVolumeLabel}
                      </span>
                      <span className="drawer-value-readout">
                        {Math.round(settings.vocalSolfegeVolume * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      className="pv-slider"
                      min={0}
                      max={1}
                      step={0.01}
                      value={settings.vocalSolfegeVolume}
                      onChange={(e) =>
                        onUpdateSettings({ vocalSolfegeVolume: Number(e.target.value) })
                      }
                      aria-label={text.vocalVolumeLabel}
                    />
                  </div>
                </>
              )}
            </div>
          </section>

          {/* 4. Audio Engine */}
          <section className="drawer-section">
            <h3 className="drawer-section-title">{text.sectionAudio}</h3>
            <div className="drawer-card">
              <div className="drawer-slider-row">
                <div className="drawer-slider-top">
                  <span className="drawer-row-label">{text.masterVolumeLabel}</span>
                  <span className="drawer-value-readout">
                    {Math.round(settings.volume * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  className="pv-slider"
                  min={0}
                  max={1}
                  step={0.01}
                  value={settings.volume}
                  onChange={(e) => onUpdateSettings({ volume: Number(e.target.value) })}
                  aria-label={text.masterVolumeLabel}
                />
              </div>

              <div className="drawer-divider" aria-hidden="true" />

              <ToggleRow
                label={text.metronomeLabel}
                desc={text.metronomeDesc}
                checked={settings.metronomeEnabled}
                onToggle={() =>
                  onUpdateSettings({ metronomeEnabled: !settings.metronomeEnabled })
                }
              />

              <div className="drawer-divider" aria-hidden="true" />

              <div className="drawer-engine-row">
                <span className="drawer-row-label drawer-row-label-muted">
                  {text.engineModeLabel}
                </span>
                <span className="drawer-engine-badge">
                  <span className={`audio-dot ${engineStatus.mode}`} aria-hidden="true" />
                  <span>{engineBadgeText}</span>
                </span>
              </div>
            </div>
          </section>

          {/* 5. Keyboard Free Play */}
          <section className="drawer-section">
            <h3 className="drawer-section-title drawer-section-title-icon">
              <Keyboard size={14} aria-hidden="true" />
              <span>{text.sectionKeyboardGuide}</span>
            </h3>
            <div className="drawer-card">
              <div className="drawer-block">
                <div className="mini-keyboard-guide" aria-label={text.keyboardGuideAria}>
                  <div className="mini-keyboard-keys">
                    {WHITE_KEYS_GUIDE.map((wk) => (
                      <div key={wk.key} className="mini-white-key">
                        <span>{wk.key}</span>
                        <span className="note">{wk.note}</span>
                      </div>
                    ))}
                    {BLACK_KEYS_GUIDE.map((bk) => (
                      <div
                        key={bk.key}
                        className="mini-black-key"
                        style={{ left: `${bk.leftPct}%` }}
                      >
                        {bk.key}
                      </div>
                    ))}
                  </div>
                </div>

                <div className="toggle-desc" style={{ lineHeight: 1.55 }}>
                  {text.keyboardGuideNote}
                </div>

                <div className="shortcut-list">
                  <div className="shortcut-item">
                    <span>{text.shortcutPlayPause}</span>
                    <span className="kbd">Space</span>
                  </div>
                  <div className="shortcut-item">
                    <span>{text.shortcutRestart}</span>
                    <span className="kbd">R</span>
                  </div>
                  <div className="shortcut-item">
                    <span>{text.shortcutPedal}</span>
                    <span className="kbd">Shift</span>
                  </div>
                  <div className="shortcut-item">
                    <span>{text.shortcutClose}</span>
                    <span className="kbd">Esc</span>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </div>
      </aside>
    </>
  );
};
