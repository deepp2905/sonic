import { useEffect, useRef, useState } from 'react';
import { EyeOff, Moon, Sun, Volume2, VolumeX, X } from 'lucide-react';
import {
  GENRE_PRESETS,
  type AudioEngine,
  type AudioEngineState,
  type AudioTuning,
  type GenrePreset,
} from '../audio/AudioEngine';
import {
  buildPaletteGradient,
  getPalettesByFamily,
  type ColorMode,
  type PaletteFamily,
  type PaletteId,
} from '../theme/palettes';
import {
  CORRIDOR_SHAPE_LABELS,
  MEMBRANE_VARIANT_LABELS,
  type CorridorShape,
  type MembraneVariant,
  type StudyDefinition,
} from '../studies/studies';
import { TelemetryMeters } from './TelemetryMeters';

interface TuningPopoverProps {
  open: boolean;
  onClose: () => void;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  engine: AudioEngine;
  audioState: AudioEngineState;
  activeStudy: StudyDefinition;
  membraneVariant: MembraneVariant;
  onMembraneVariantChange: (variant: MembraneVariant) => void;
  corridorShape: CorridorShape;
  onCorridorShapeChange: (shape: CorridorShape) => void;
  mode: ColorMode;
  onModeChange: (mode: ColorMode) => void;
  paletteId: PaletteId;
  onPaletteChange: (id: PaletteId) => void;
  onGenrePresetChange: (preset: GenrePreset) => void;
  onTuningChange: (partial: Partial<AudioTuning>) => void;
  reducedMotion: boolean;
  reducedMotionOverride: boolean;
  osReducedMotion: boolean;
  onReducedMotionToggle: () => void;
  onHideDock: () => void;
}

const PRESET_LIST: readonly GenrePreset[] = ['house', 'techno', 'rave'];
const MEMBRANE_VARIANTS: readonly MembraneVariant[] = [
  'dot-matrix',
  'sine-ribbon',
  'segmented-bars',
  'halftone-grid',
];
const CORRIDOR_SHAPES: readonly CorridorShape[] = ['cube', 'cylinder'];

export function TuningPopover({
  open,
  onClose,
  triggerRef,
  engine,
  audioState,
  activeStudy,
  membraneVariant,
  onMembraneVariantChange,
  corridorShape,
  onCorridorShapeChange,
  mode,
  onModeChange,
  paletteId,
  onPaletteChange,
  onGenrePresetChange,
  onTuningChange,
  reducedMotion,
  reducedMotionOverride,
  osReducedMotion,
  onReducedMotionToggle,
  onHideDock,
}: TuningPopoverProps) {
  const [familyFilter, setFamilyFilter] = useState<'all' | PaletteFamily>('all');
  const panelRef = useRef<HTMLDivElement | null>(null);

  // Dismiss on outside click (excluding trigger button)
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      onClose();
    };
    window.addEventListener('pointerdown', handlePointerDown);
    return () => window.removeEventListener('pointerdown', handlePointerDown);
  }, [open, onClose, triggerRef]);

  const visiblePalettes = getPalettesByFamily(familyFilter);
  const { tuning, preset, source, playing, demoAudible, detectedBpm, beatConfidence, holdingTempo, ambiguousTempo, musicalState } = audioState;
  const clockLabel = ambiguousTempo
    ? 'BLEND'
    : holdingTempo
      ? 'HOLD'
      : beatConfidence >= 0.55
        ? 'LOCKED'
        : 'IDLE';
  const structureBadge =
    musicalState === 'breakdown'
      ? 'BREAK'
      : musicalState === 'build'
        ? 'BUILD'
        : musicalState === 'drop'
          ? 'DROP'
          : 'GROOVE';
  const displayClockBpm = Math.round(source === 'demo' && !demoAudible ? tuning.bpm : detectedBpm);
  const latencySign = tuning.latencyOffsetMs > 0 ? '+' : '';

  return (
    <div
      ref={panelRef}
      id="sonic-tuning-popover"
      role="dialog"
      aria-label="Tuning, genre feel, palette, and telemetry controls"
      aria-hidden={!open}
      className={`tuning-popover${open ? ' is-open' : ''}`}
    >
      <div className="popover-header">
        <div className="popover-heading">
          <span className="popover-title tabular">{activeStudy.title}</span>
          <span className="popover-phase tabular">{activeStudy.phaseTag}</span>
        </div>
        <button
          type="button"
          className="icon-btn pressable"
          onClick={onClose}
          aria-label="Close tuning popover"
          tabIndex={open ? 0 : -1}
        >
          <X size={13} strokeWidth={1.75} />
        </button>
      </div>

      {/* Live Compact Telemetry */}
      <div className="popover-section">
        <div className="popover-row-between">
          <span className="section-label">STRUCTURE</span>
          <span className={`structure-badge tabular is-${musicalState}`}>{structureBadge}</span>
        </div>
        <TelemetryMeters
          engine={engine}
          bpm={tuning.bpm}
          playing={playing}
          reducedMotion={reducedMotion}
        />
      </div>

      {/* Study 02 Topology Variant Switcher */}
      {activeStudy.id === 'membrane' && (
        <div className="popover-section">
          <div className="popover-row-between">
            <span className="section-label">TOPOLOGY</span>
            <span className="section-hint tabular">
              {MEMBRANE_VARIANT_LABELS[membraneVariant].label}
            </span>
          </div>
          <div className="variant-grid" role="group" aria-label="Membrane display topology">
            {MEMBRANE_VARIANTS.map((v) => {
              const active = membraneVariant === v;
              return (
                <button
                  key={v}
                  type="button"
                  className={`preset-btn pressable tabular${active ? ' is-active' : ''}`}
                  onClick={() => onMembraneVariantChange(v)}
                  tabIndex={open ? 0 : -1}
                >
                  <span>{MEMBRANE_VARIANT_LABELS[v].label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Study 05 Geometry Switcher */}
      {activeStudy.id === 'corridor' && (
        <div className="popover-section">
          <div className="popover-row-between">
            <span className="section-label">GEOMETRY</span>
            <span className="section-hint tabular">
              {CORRIDOR_SHAPE_LABELS[corridorShape].label}
            </span>
          </div>
          <div className="variant-grid" role="group" aria-label="Corridor tunnel geometry">
            {CORRIDOR_SHAPES.map((shape) => {
              const active = corridorShape === shape;
              return (
                <button
                  key={shape}
                  type="button"
                  className={`preset-btn pressable tabular${active ? ' is-active' : ''}`}
                  onClick={() => onCorridorShapeChange(shape)}
                  tabIndex={open ? 0 : -1}
                >
                  <span>{CORRIDOR_SHAPE_LABELS[shape].label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Genre Motion Envelope Preset */}
      <div className="popover-section">
        <div className="popover-row-between">
          <span className="section-label">FEEL PRESET</span>
          <span className="section-hint tabular">
            {GENRE_PRESETS[preset].caption.toUpperCase()}
          </span>
        </div>

        <div className="preset-grid" role="group" aria-label="Genre motion envelope preset">
          {PRESET_LIST.map((id) => {
            const cfg = GENRE_PRESETS[id];
            const active = preset === id;
            return (
              <button
                key={id}
                type="button"
                className={`preset-btn pressable tabular${active ? ' is-active' : ''}`}
                onClick={() => onGenrePresetChange(id)}
                tabIndex={open ? 0 : -1}
              >
                <span>{cfg.label}</span>
                <span className="preset-bpm">{cfg.tuning.bpm}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Mode + Palette */}
      <div className="popover-section">
        <div className="popover-row-between">
          <span className="section-label">SURFACE &amp; PALETTE</span>
          <div className="segmented-control" role="group" aria-label="Color mode">
            <button
              type="button"
              className={`seg-btn pressable${mode === 'dark' ? ' is-active' : ''}`}
              onClick={() => onModeChange('dark')}
              tabIndex={open ? 0 : -1}
            >
              <Moon size={11} strokeWidth={1.75} />
              <span>DARK</span>
            </button>
            <button
              type="button"
              className={`seg-btn pressable${mode === 'light' ? ' is-active' : ''}`}
              onClick={() => onModeChange('light')}
              tabIndex={open ? 0 : -1}
            >
              <Sun size={11} strokeWidth={1.75} />
              <span>LIGHT</span>
            </button>
          </div>
        </div>

        <div className="popover-row-between">
          <span className="section-hint tabular">FAMILY</span>
          <div className="segmented-control" role="group" aria-label="Palette family filter">
            {(['all', 'mono', 'oklch'] as const).map((fam) => (
              <button
                key={fam}
                type="button"
                className={`seg-btn pressable${familyFilter === fam ? ' is-active' : ''}`}
                onClick={() => setFamilyFilter(fam)}
                tabIndex={open ? 0 : -1}
              >
                {fam.toUpperCase()}
              </button>
            ))}
          </div>
        </div>

        <div className="palette-grid" role="listbox" aria-label="Color palettes">
          {visiblePalettes.map((palette) => {
            const active = palette.id === paletteId;
            const tokens = palette.modes[mode];
            const swatchBg =
              palette.family === 'oklch'
                ? buildPaletteGradient(tokens, 135)
                : `linear-gradient(135deg, ${tokens.bg} 0%, ${tokens.bg} 55%, ${tokens.accent} 55%, ${tokens.accent} 100%)`;

            return (
              <button
                key={palette.id}
                type="button"
                role="option"
                aria-selected={active}
                className={`palette-swatch pressable${active ? ' is-active' : ''}`}
                onClick={() => onPaletteChange(palette.id)}
                tabIndex={open ? 0 : -1}
              >
                <span
                  className="palette-chip"
                  style={{ background: swatchBg }}
                  aria-hidden="true"
                />
                <span className="palette-meta">
                  <span className="palette-name">{palette.label}</span>
                  <span className="palette-sub tabular">
                    {palette.reference ?? palette.family.toUpperCase()}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Beat Clock: Tap Tempo, Resync, Latency Offset */}
      <div className="popover-section">
        <div className="popover-row-between">
          <span className="section-label">BEAT CLOCK</span>
          <span className="section-hint tabular">
            {String(displayClockBpm).padStart(3, '0')} BPM · {clockLabel}
          </span>
        </div>

        <div className="beat-clock-actions">
          <button
            type="button"
            className="preset-btn pressable tabular"
            onClick={() => engine.tapTempo()}
            title="Tap Tempo (T)"
            tabIndex={open ? 0 : -1}
          >
            <span>TAP</span>
            <kbd className="kbd-tag">T</kbd>
          </button>
          <button
            type="button"
            className="preset-btn pressable tabular"
            onClick={() => engine.resyncBeat()}
            title="Resync downbeat to 0.0 (R)"
            tabIndex={open ? 0 : -1}
          >
            <span>RESYNC</span>
            <kbd className="kbd-tag">R</kbd>
          </button>
        </div>

        <label className="slider-row">
          <span className="slider-head">
            <span>LATENCY OFFSET</span>
            <span className="tabular">{latencySign}{Math.round(tuning.latencyOffsetMs)}ms</span>
          </span>
          <input
            type="range"
            min={-120}
            max={120}
            step={5}
            value={tuning.latencyOffsetMs}
            onChange={(e) => onTuningChange({ latencyOffsetMs: Number(e.target.value) })}
            tabIndex={open ? 0 : -1}
          />
        </label>
      </div>

      {/* Signal Envelope Fine Tuning */}
      <div className="popover-section">
        <span className="section-label">ENVELOPE TUNING</span>

        <div className="slider-split">
          <label className="slider-row">
            <span className="slider-head">
              <span>TEMPO</span>
              <span className="tabular">{tuning.bpm}</span>
            </span>
            <input
              type="range"
              min={110}
              max={145}
              step={1}
              value={tuning.bpm}
              onChange={(e) => onTuningChange({ bpm: Number(e.target.value) })}
              tabIndex={open ? 0 : -1}
            />
          </label>

          <label className="slider-row">
            <span className="slider-head">
              <span>GAIN</span>
              <span className="tabular">{tuning.sensitivity.toFixed(2)}×</span>
            </span>
            <input
              type="range"
              min={0.4}
              max={2.0}
              step={0.05}
              value={tuning.sensitivity}
              onChange={(e) => onTuningChange({ sensitivity: Number(e.target.value) })}
              tabIndex={open ? 0 : -1}
            />
          </label>
        </div>

        <div className="slider-split">
          <label className="slider-row">
            <span className="slider-head">
              <span>ATTACK</span>
              <span className="tabular">{Math.round(tuning.attackMs)}ms</span>
            </span>
            <input
              type="range"
              min={4}
              max={60}
              step={1}
              value={tuning.attackMs}
              onChange={(e) => onTuningChange({ attackMs: Number(e.target.value) })}
              tabIndex={open ? 0 : -1}
            />
          </label>

          <label className="slider-row">
            <span className="slider-head">
              <span>RELEASE</span>
              <span className="tabular">{Math.round(tuning.releaseMs)}ms</span>
            </span>
            <input
              type="range"
              min={60}
              max={600}
              step={10}
              value={tuning.releaseMs}
              onChange={(e) => onTuningChange({ releaseMs: Number(e.target.value) })}
              tabIndex={open ? 0 : -1}
            />
          </label>
        </div>
      </div>

      {/* Footer Controls */}
      <div className="popover-section popover-footer">
        {source === 'demo' && (
          <button
            type="button"
            className={`toggle-row pressable${demoAudible ? ' is-on' : ''}`}
            onClick={() => void engine.togglePlayOrMute()}
            tabIndex={open ? 0 : -1}
          >
            <span className="toggle-with-icon">
              {demoAudible ? (
                <Volume2 size={11} strokeWidth={1.75} />
              ) : (
                <VolumeX size={11} strokeWidth={1.75} />
              )}
              <span>DEMO SYNTH AUDIO</span>
            </span>
            <span className="tabular">{demoAudible ? 'LIVE' : 'SILENT'}</span>
          </button>
        )}

        <button
          type="button"
          className={`toggle-row pressable${reducedMotionOverride || osReducedMotion ? ' is-on' : ''}`}
          onClick={onReducedMotionToggle}
          tabIndex={open ? 0 : -1}
        >
          <span>REDUCED MOTION</span>
          <span className="tabular">
            {reducedMotionOverride ? 'ON' : osReducedMotion ? 'OS' : 'OFF'}
          </span>
        </button>

        <button
          type="button"
          className="hide-hud-btn pressable"
          onClick={() => {
            onClose();
            onHideDock();
          }}
          tabIndex={open ? 0 : -1}
        >
          <EyeOff size={12} strokeWidth={1.75} />
          <span>HIDE DOCK</span>
          <kbd className="kbd-tag tabular">H</kbd>
        </button>
      </div>
    </div>
  );
}
