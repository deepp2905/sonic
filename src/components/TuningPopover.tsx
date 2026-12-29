import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import ArrowDown01Icon from '@hugeicons/core-free-icons/ArrowDown01Icon';
import Cancel01Icon from '@hugeicons/core-free-icons/Cancel01Icon';
import Copy01Icon from '@hugeicons/core-free-icons/Copy01Icon';
import Tick02Icon from '@hugeicons/core-free-icons/Tick02Icon';
import Undo02Icon from '@hugeicons/core-free-icons/Undo02Icon';
import { Icon } from './Icon';
import {
  GENRE_PRESETS,
  type AudioEngine,
  type AudioEngineState,
  type AudioTuning,
  type GenrePreset,
} from '../audio/AudioEngine';
import type { PaletteId } from '../theme/palettes';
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
  type AllStudyTweaks, type TweakValue,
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
    value: TweakValue
  ) => void;
  onResetStudyTweaks: (studyId: StudyId) => void;
  paletteId: PaletteId;
  onGenrePresetChange: (preset: GenrePreset | 'auto') => void;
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

type SectionId = TweakGroup | 'response' | 'sync';

const INITIALLY_OPEN: Record<SectionId, boolean> = {
  motion: true,
  shape: false,
  look: false,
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
          <Icon icon={ArrowDown01Icon} size={14} className="panel-section-chevron" />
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
  paletteId,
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
  const activeSchema = STUDY_TWEAK_SCHEMAS[activeStudy.id];
  const activeValues = studyTweaks[activeStudy.id] as unknown as Record<
    string,
    TweakValue
  >;
  const { tuning, preset, autoGenre } = audioState;
  // The demo has a set tempo; live input shows the tempo being heard
  const isDemo = audioState.source === 'demo';
  const tempo = Math.round(isDemo ? tuning.bpm : audioState.detectedBpm);
  const latencySign = tuning.latencyOffsetMs > 0 ? '+' : '';

  const handleCopyValues = async () => {
    const payload: Record<string, unknown> = {
      study: activeStudy.id,
      palette: paletteId,
      ...(activeStudy.id === 'membrane' ? { variant: membraneVariant } : {}),
      tweaks: studyTweaks[activeStudy.id],
      audio: { preset, autoGenre, ...tuning, bpm: tempo },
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
    <>
      {/* Phones: catches taps beside the panel. Safari needs a real clickable element for this. */}
      <div
        className={`panel-backdrop${open ? ' is-open' : ''}`}
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        ref={panelRef}
        id="sonic-tuning-popover"
        role="dialog"
        aria-label="Study tuning and audio controls"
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
            <Icon icon={Cancel01Icon} size={14} />
          </button>
        </div>

        <div className="popover-body">
          {TWEAK_GROUPS.map((group) => {
            const specs = activeSchema.filter(
              (spec) =>
                getTweakGroup(spec.key) === group.id &&
                (!spec.showWhen || spec.showWhen.is.includes(activeValues[spec.showWhen.key]))
            );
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
                  if (spec.kind === 'choice') {
                    return (
                      <div key={spec.key} className="tweak-field">
                        <span className="tweak-label">{spec.label}</span>
                        <div className="tweak-bool is-three" role="group" aria-label={spec.label}>
                          {spec.options.map((option) => {
                            const active = rawVal === option.value;
                            return (
                              <button
                                key={option.value}
                                type="button"
                                className={`tweak-bool-btn pressable${active ? ' is-active' : ''}`}
                                aria-pressed={active}
                                onClick={() => onUpdateStudyTweak(activeStudy.id, spec.key, option.value)}
                                tabIndex={tabIndex}
                              >
                                {option.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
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

          <PanelSection label="Audio Response" {...sectionProps('response')}>
            <div className="tweak-bool is-genre" role="group" aria-label="Genre feel">
              <button
                type="button"
                className={`tweak-bool-btn pressable${autoGenre ? ' is-active' : ''}`}
                aria-pressed={autoGenre}
                onClick={() => onGenrePresetChange('auto')}
                title="Pick the feel from the music on Device or Mic"
                tabIndex={tabIndex}
              >
                AUTO
              </button>
              {PRESET_LIST.map((id) => {
                const cfg = GENRE_PRESETS[id];
                const active = !autoGenre && preset === id;
                const heard = autoGenre && preset === id;
                return (
                  <button
                    key={id}
                    type="button"
                    className={`tweak-bool-btn pressable${active ? ' is-active' : ''}${heard ? ' is-heard' : ''}`}
                    aria-pressed={active}
                    aria-label={heard ? `${cfg.label}, chosen by Auto` : undefined}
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
            <Icon icon={copied ? Tick02Icon : Copy01Icon} size={12} />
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
            <Icon icon={Undo02Icon} size={12} />
            <span>Reset</span>
          </button>
        </div>
      </aside>
    </>
  );
}
