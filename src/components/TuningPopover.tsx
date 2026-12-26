import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { Check, ChevronDown, Copy, RotateCcw, X } from 'lucide-react';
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
  TWEAK_GROUPS,
  getTweakGroup,
  type TweakGroup,
  type AllStudyTweaks,
} from '../studies/studyTweaks';
import { RHYTHM_MAX_BPM, RHYTHM_MIN_BPM } from '../audio/RhythmTracker';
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
  paletteId: PaletteId;
  onPaletteChange: (id: PaletteId) => void;
  onGenrePresetChange: (preset: GenrePreset) => void;
  onTuningChange: (partial: Partial<AudioTuning>) => void;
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

function clampNumber(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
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
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState(displayValue);
  // Leaving the field untouched must not write back a value that moved on meanwhile (live tempo)
  const editedRef = useRef(false);

  useEffect(() => {
    if (!focused) {
      setDraft(displayValue);
    }
  }, [displayValue, focused]);

  const pct = max > min ? Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100)) : 0;
  const trackStyle = { '--pct': `${pct.toFixed(1)}%` } as CSSProperties;

  const commitDraft = (raw: string) => {
    if (!editedRef.current) return;
    editedRef.current = false;
    const cleaned = raw.trim().replace(/^\+/, '');
    const parsed = Number(cleaned);
    if (cleaned !== '' && Number.isFinite(parsed)) {
      onChange(clampNumber(parsed, min, max));
    } else {
      setDraft(displayValue);
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitDraft(draft);
      e.currentTarget.blur();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      editedRef.current = false;
      setDraft(displayValue);
      setFocused(false);
      e.currentTarget.blur();
      return;
    }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const mult = e.shiftKey ? 10 : 1;
      const delta = (e.key === 'ArrowUp' ? 1 : -1) * step * mult;
      const next = clampNumber(Number((value + delta).toFixed(4)), min, max);
      onChange(next);
      setDraft(String(next));
    }
  };

  return (
    <div className="tweak-field">
      <span className="tweak-label">{label}</span>
      <div className="tweak-slider-wrap">
        <input
          type="range"
          className="tweak-range"
          style={trackStyle}
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          aria-label={label}
          tabIndex={tabIndex}
        />
        <input
          type="text"
          inputMode="decimal"
          className="tweak-value-input tabular"
          aria-label={`${label} value`}
          value={focused ? draft : displayValue}
          onFocus={(e) => {
            editedRef.current = false;
            setFocused(true);
            setDraft(displayValue);
            e.currentTarget.select();
          }}
          onChange={(e) => {
            const raw = e.target.value;
            editedRef.current = true;
            setDraft(raw);
            const cleaned = raw.trim().replace(/^\+/, '');
            if (cleaned !== '' && cleaned !== '-' && !cleaned.endsWith('.')) {
              const parsed = Number(cleaned);
              if (Number.isFinite(parsed)) {
                onChange(clampNumber(parsed, min, max));
              }
            }
          }}
          onBlur={() => {
            commitDraft(draft);
            setFocused(false);
          }}
          onKeyDown={handleKeyDown}
          tabIndex={tabIndex}
        />
      </div>
    </div>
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

type SectionId = TweakGroup | 'palette' | 'response' | 'sync';

const INITIALLY_OPEN: Record<SectionId, boolean> = {
  motion: true,
  shape: false,
  look: false,
  palette: false,
  response: true,
  sync: false,
};

interface PanelSectionProps {
  label: string;
  open: boolean;
  onToggle: () => void;
  tabIndex: number;
  children: ReactNode;
}

function PanelSection({ label, open, onToggle, tabIndex, children }: PanelSectionProps) {
  const contentId = useId();
  return (
    <section className={`panel-section${open ? ' is-open' : ''}`}>
      <h3 className="panel-section-heading">
        <button
          type="button"
          className="panel-section-toggle"
          aria-expanded={open}
          aria-controls={contentId}
          onClick={onToggle}
          tabIndex={tabIndex}
        >
          <span className="section-label">{label}</span>
          <ChevronDown className="panel-section-chevron" size={14} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </h3>
      <div id={contentId} className="panel-section-clip" inert={!open}>
        <div className="panel-section-inner">
          <div className="popover-section">{children}</div>
        </div>
      </div>
    </section>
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
  paletteId,
  onPaletteChange,
  onGenrePresetChange,
  onTuningChange,
}: TuningPopoverProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [copied, setCopied] = useState(false);
  const [openSections, setOpenSections] = useState(INITIALLY_OPEN);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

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
  const sectionProps = (id: SectionId) => ({
    open: openSections[id],
    onToggle: () => setOpenSections((prev) => ({ ...prev, [id]: !prev[id] })),
    tabIndex,
  });
  const visiblePalettes = getPalettesByFamily('all');
  const activeSchema = STUDY_TWEAK_SCHEMAS[activeStudy.id];
  const activeValues = studyTweaks[activeStudy.id] as unknown as Record<
    string,
    number | boolean
  >;
  const { tuning, preset } = audioState;
  // The demo has a set tempo; live input shows the tempo being heard
  const isDemo = audioState.source === 'demo';
  const tempo = Math.round(isDemo ? tuning.bpm : audioState.detectedBpm);
  const latencySign = tuning.latencyOffsetMs > 0 ? '+' : '';

  const handleCopyValues = async () => {
    const payload: Record<string, unknown> = {
      study: activeStudy.id,
      palette: paletteId,
      mode,
      ...(activeStudy.id === 'membrane' ? { variant: membraneVariant } : {}),
      tweaks: studyTweaks[activeStudy.id],
      audio: { preset, ...tuning, bpm: tempo },
    };
    const text = JSON.stringify(payload, null, 2);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
      } finally {
        document.body.removeChild(ta);
      }
    }
    setCopied(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopied(false);
      copyTimerRef.current = null;
    }, 1400);
  };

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

      <div className="popover-body">
        {TWEAK_GROUPS.map((group) => {
          const specs = activeSchema.filter((spec) => getTweakGroup(spec.key) === group.id);
          const showVariant = group.id === 'look' && activeStudy.id === 'membrane';
          if (specs.length === 0 && !showVariant) return null;
          return (
            <PanelSection key={group.id} label={group.label} {...sectionProps(group.id)}>
              {showVariant && (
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

              {specs.map((spec) => {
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
            </PanelSection>
          );
        })}

        {/* Palette */}
        <PanelSection label="Palette" {...sectionProps('palette')}>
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
        </PanelSection>

        <PanelSection label="Audio Response" {...sectionProps('response')}>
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
        </PanelSection>

        <PanelSection label="Beat Sync" {...sectionProps('sync')}>
          <PillSlider
            label="Tempo"
            value={tempo}
            displayValue={`${tempo}`}
            min={isDemo ? 110 : RHYTHM_MIN_BPM}
            max={isDemo ? 145 : RHYTHM_MAX_BPM}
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
        </PanelSection>
      </div>

      <div className="popover-footer">
        <button
          type="button"
          className="action-pill pressable"
          onClick={() => void handleCopyValues()}
          tabIndex={tabIndex}
        >
          {copied ? <Check size={12} strokeWidth={1.75} /> : <Copy size={12} strokeWidth={1.5} />}
          <span>{copied ? 'Copied' : 'Copy Values'}</span>
        </button>
        <button
          type="button"
          className="action-pill pressable"
          onClick={() => {
            onResetStudyTweaks(activeStudy.id);
            engine.resetTuning();
          }}
          tabIndex={tabIndex}
        >
          <RotateCcw size={12} strokeWidth={1.5} />
          <span>Reset</span>
        </button>
      </div>
    </aside>
  );
}
