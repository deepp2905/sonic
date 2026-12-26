import { useEffect, useRef, type CSSProperties } from 'react';
import { Moon, RotateCcw, Sun, X } from 'lucide-react';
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
  type PaletteId,
} from '../theme/palettes';
import {
  MEMBRANE_VARIANT_LABELS,
  type MembraneVariant,
  type StudyDefinition,
  type StudyId,
} from '../studies/studies';
import {
  STUDY_TWEAK_SCHEMAS,
  type AllStudyTweaks,
} from '../studies/studyTweaks';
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
  studyTweaks: AllStudyTweaks;
  onUpdateStudyTweak: <K extends StudyId>(
    studyId: K,
    key: string,
    value: number | boolean
  ) => void;
  onResetStudyTweaks: (studyId: StudyId) => void;
  mode: ColorMode;
  onModeChange: (mode: ColorMode) => void;
  paletteId: PaletteId;
  onPaletteChange: (id: PaletteId) => void;
  onGenrePresetChange: (preset: GenrePreset) => void;
  onTuningChange: (partial: Partial<AudioTuning>) => void;
  reducedMotionOverride: boolean;
  osReducedMotion: boolean;
  onReducedMotionToggle: () => void;
}

const PRESET_LIST: readonly GenrePreset[] = ['house', 'techno', 'rave'];
const MEMBRANE_VARIANTS: readonly MembraneVariant[] = [
  'dot-matrix',
  'segmented-bars',
  'halftone-grid',
];

function formatNumber(value: number, decimals = 2): string {
  const fixed = value.toFixed(decimals);
  return decimals > 0 ? fixed.replace(/\.?0+$/, '') : fixed;
}

interface PillSliderProps {
  label: string;
  value: number;
  displayValue: string;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  tabIndex: number;
}

function PillSlider({
  label,
  value,
  displayValue,
  min,
  max,
  step,
  onChange,
  tabIndex,
}: PillSliderProps) {
  const pct = max > min ? Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100)) : 0;
  const trackStyle = { '--pct': `${pct.toFixed(1)}%` } as CSSProperties;

  return (
    <label className="tweak-field">
      <span className="tweak-label">{label}</span>
      <span className="tweak-slider-wrap">
        <input
          type="range"
          className="tweak-range"
          style={trackStyle}
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          tabIndex={tabIndex}
        />
        <span className="tweak-value tabular">{displayValue}</span>
      </span>
    </label>
  );
}

interface BoolToggleProps {
  label: string;
  value: boolean;
  onChange: (value: boolean) => void;
  tabIndex: number;
}

function BoolToggle({ label, value, onChange, tabIndex }: BoolToggleProps) {
  return (
    <div className="tweak-field">
      <span className="tweak-label">{label}</span>
      <div className="tweak-bool" role="group" aria-label={label}>
        <button
          type="button"
          className={`tweak-bool-btn pressable${!value ? ' is-active' : ''}`}
          aria-pressed={!value}
          onClick={() => onChange(false)}
          tabIndex={tabIndex}
        >
          Off
        </button>
        <button
          type="button"
          className={`tweak-bool-btn pressable${value ? ' is-active' : ''}`}
          aria-pressed={value}
          onClick={() => onChange(true)}
          tabIndex={tabIndex}
        >
          On
        </button>
      </div>
    </div>
  );
}

export function TuningPopover({
  open,
  onClose,
  triggerRef,
  engine,
  audioState,
  activeStudy,
  membraneVariant,
  onMembraneVariantChange,
  studyTweaks,
  onUpdateStudyTweak,
  onResetStudyTweaks,
  mode,
  onModeChange,
  paletteId,
  onPaletteChange,
  onGenrePresetChange,
  onTuningChange,
  reducedMotionOverride,
  osReducedMotion,
  onReducedMotionToggle,
}: TuningPopoverProps) {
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

  const tabIndex = open ? 0 : -1;
  const visiblePalettes = getPalettesByFamily('all');
  const activeSchema = STUDY_TWEAK_SCHEMAS[activeStudy.id];
  const activeValues = studyTweaks[activeStudy.id] as unknown as Record<
    string,
    number | boolean
  >;
  const { tuning, preset, source, demoAudible } = audioState;
  const latencySign = tuning.latencyOffsetMs > 0 ? '+' : '';
  const reducedMotionOn = reducedMotionOverride || osReducedMotion;

  return (
    <aside
      ref={panelRef}
      id="sonic-tuning-popover"
      role="dialog"
      aria-label="Study tuning, palette, and audio controls"
      aria-hidden={!open}
      className={`tuning-popover${open ? ' is-open' : ''}`}
    >
      <div className="popover-header">
        <span className="popover-title tabular">{activeStudy.title}</span>
        <div className="popover-header-actions">
          <button
            type="button"
            className="icon-btn pressable"
            onClick={() => onResetStudyTweaks(activeStudy.id)}
            aria-label="Reset study parameters"
            title="Reset"
            tabIndex={tabIndex}
          >
            <RotateCcw size={13} strokeWidth={1.5} />
          </button>
          <button
            type="button"
            className="icon-btn pressable"
            onClick={onClose}
            aria-label="Close panel"
            title="Close"
            tabIndex={tabIndex}
          >
            <X size={14} strokeWidth={1.5} />
          </button>
        </div>
      </div>

      {/* Study Visual Feel Parameters */}
      <div className="popover-section">
        {activeStudy.id === 'membrane' && (
          <div className="tweak-field">
            <span className="tweak-label">Variant</span>
            <div className="tweak-bool is-three" role="group" aria-label="Variant">
              {MEMBRANE_VARIANTS.map((v) => {
                const active = membraneVariant === v;
                return (
                  <button
                    key={v}
                    type="button"
                    className={`tweak-bool-btn pressable${active ? ' is-active' : ''}`}
                    aria-pressed={active}
                    onClick={() => onMembraneVariantChange(v)}
                    tabIndex={tabIndex}
                  >
                    {MEMBRANE_VARIANT_LABELS[v].shortLabel}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {activeSchema.map((spec) => {
          const rawVal = activeValues[spec.key];
          if (spec.kind === 'toggle') {
            return (
              <BoolToggle
                key={spec.key}
                label={spec.label}
                value={Boolean(rawVal)}
                onChange={(next) => onUpdateStudyTweak(activeStudy.id, spec.key, next)}
                tabIndex={tabIndex}
              />
            );
          }
          const numVal = typeof rawVal === 'number' ? rawVal : spec.min;
          return (
            <PillSlider
              key={spec.key}
              label={spec.label}
              value={numVal}
              displayValue={formatNumber(numVal, spec.decimals ?? 2)}
              min={spec.min}
              max={spec.max}
              step={spec.step}
              onChange={(next) => onUpdateStudyTweak(activeStudy.id, spec.key, next)}
              tabIndex={tabIndex}
            />
          );
        })}
      </div>

      {/* Mode & Palette */}
      <div className="popover-section">
        <div className="popover-row-between">
          <span className="section-label">Palette</span>
          <div className="tweak-bool compact" role="group" aria-label="Color mode">
            <button
              type="button"
              className={`tweak-bool-btn pressable${mode === 'dark' ? ' is-active' : ''}`}
              aria-pressed={mode === 'dark'}
              onClick={() => onModeChange('dark')}
              tabIndex={tabIndex}
            >
              <Moon size={11} strokeWidth={1.5} />
              <span>Dark</span>
            </button>
            <button
              type="button"
              className={`tweak-bool-btn pressable${mode === 'light' ? ' is-active' : ''}`}
              aria-pressed={mode === 'light'}
              onClick={() => onModeChange('light')}
              tabIndex={tabIndex}
            >
              <Sun size={11} strokeWidth={1.5} />
              <span>Light</span>
            </button>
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
                tabIndex={tabIndex}
              >
                <span
                  className="palette-chip"
                  style={{ background: swatchBg }}
                  aria-hidden="true"
                />
                <span className="palette-name">{palette.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Audio */}
      <div className="popover-section">
        <span className="section-label">Audio</span>

        <div className="tweak-bool is-three" role="group" aria-label="Genre feel preset">
          {PRESET_LIST.map((id) => {
            const cfg = GENRE_PRESETS[id];
            const active = preset === id;
            return (
              <button
                key={id}
                type="button"
                className={`tweak-bool-btn pressable${active ? ' is-active' : ''}`}
                aria-pressed={active}
                onClick={() => onGenrePresetChange(id)}
                tabIndex={tabIndex}
              >
                {cfg.label}
              </button>
            );
          })}
        </div>

        <div className="action-pair">
          <button
            type="button"
            className="action-pill pressable"
            onClick={() => engine.tapTempo()}
            tabIndex={tabIndex}
          >
            Tap
          </button>
          <button
            type="button"
            className="action-pill pressable"
            onClick={() => engine.resyncBeat()}
            tabIndex={tabIndex}
          >
            Resync
          </button>
        </div>

        <PillSlider
          label="Gain"
          value={tuning.sensitivity}
          displayValue={formatNumber(tuning.sensitivity, 2)}
          min={0.4}
          max={2.5}
          step={0.05}
          onChange={(v) => onTuningChange({ sensitivity: v })}
          tabIndex={tabIndex}
        />

        <PillSlider
          label="Tempo"
          value={tuning.bpm}
          displayValue={`${Math.round(tuning.bpm)}`}
          min={110}
          max={145}
          step={1}
          onChange={(v) => onTuningChange({ bpm: v })}
          tabIndex={tabIndex}
        />

        <PillSlider
          label="Latency"
          value={tuning.latencyOffsetMs}
          displayValue={`${latencySign}${Math.round(tuning.latencyOffsetMs)}`}
          min={-120}
          max={120}
          step={5}
          onChange={(v) => onTuningChange({ latencyOffsetMs: v })}
          tabIndex={tabIndex}
        />

        <PillSlider
          label="Attack"
          value={tuning.attackMs}
          displayValue={`${Math.round(tuning.attackMs)}`}
          min={4}
          max={60}
          step={1}
          onChange={(v) => onTuningChange({ attackMs: v })}
          tabIndex={tabIndex}
        />

        <PillSlider
          label="Release"
          value={tuning.releaseMs}
          displayValue={`${Math.round(tuning.releaseMs)}`}
          min={60}
          max={600}
          step={10}
          onChange={(v) => onTuningChange({ releaseMs: v })}
          tabIndex={tabIndex}
        />

        <TelemetryMeters engine={engine} />

        {source === 'demo' && (
          <BoolToggle
            label="Demo Audio"
            value={demoAudible}
            onChange={(next) => {
              if (next !== demoAudible) {
                void engine.togglePlayOrMute();
              }
            }}
            tabIndex={tabIndex}
          />
        )}

        <BoolToggle
          label="Reduced Motion"
          value={reducedMotionOn}
          onChange={(next) => {
            if (next !== reducedMotionOn || (reducedMotionOverride && !next)) {
              onReducedMotionToggle();
            }
          }}
          tabIndex={tabIndex}
        />
      </div>
    </aside>
  );
}
