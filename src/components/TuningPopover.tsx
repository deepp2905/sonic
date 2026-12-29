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
import { play, stepAt } from '../sound/engine';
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

/** Dragging a slider ticks this many times from end to end, rising in pitch */
const SLIDER_NOTCHES = 20;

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
          onChange={(e) => {
            const next = Number(e.target.value);
            const share = (next - min) / (max - min);
            const notch = (from: number) => Math.round(((from - min) / (max - min)) * SLIDER_NOTCHES);
            if (notch(next) !== notch(value)) play('tick', { at: share, gap: 40, gain: 0.7, jitter: 0.01 });
            onChange(next);
          }}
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
          onClick={() => {
            if (value) play('toggleOff');
            onChange(false);
          }}
          tabIndex={tabIndex}
        >
          Off
        </button>
        <button
          type="button"
          className={`tweak-bool-btn pressable${value ? ' is-active' : ''}`}
          aria-pressed={value}
          onClick={() => {
            if (!value) play('toggleOn');
            onChange(true);
          }}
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
          className="panel-section-toggle pressable"
          aria-expanded={open}
          aria-controls={contentId}
          onClick={() => {
            play(open ? 'toggleOff' : 'toggleOn');
            onToggle();
          }}
          tabIndex={tabIndex}
        >
          <span className="section-label">{label}</span>
          <Icon icon={ArrowDown01Icon} className="panel-section-chevron" />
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

/** One of a few choices in a row: each has its own note, and the one already picked stays quiet */
function playChoice(active: boolean, index: number, count: number) {
  if (!active) play('tick', { at: stepAt(index, count, 1.25), jitter: 0.01 });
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
      // Dock buttons and toasts make their own sound
      if (!(target instanceof Element && target.closest('.dock-anchor, .status-banner'))) play('collapse');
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
        className={`tuning-popover tabular${open ? ' is-open' : ''}`}
      >
        <div className="popover-header">
          <span className="popover-title tabular">{activeStudy.title}</span>
          <button
            type="button"
            className="dock-btn is-icon pressable"
            onClick={() => {
              play('collapse');
              onClose();
            }}
            aria-label="Close panel"
            data-tip="Close"
            data-tip-key="Esc"
            tabIndex={tabIndex}
          >
            <Icon icon={Cancel01Icon} />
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
                      {MEMBRANE_VARIANTS.map((v, index) => {
                        const active = membraneVariant === v;
                        return (
                          <button
                            key={v}
                            type="button"
                            className={`tweak-bool-btn pressable${active ? ' is-active' : ''}`}
                            aria-pressed={active}
                            onClick={() => {
                              playChoice(active, index, MEMBRANE_VARIANTS.length);
                              onMembraneVariantChange(v);
                            }}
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
                          {spec.options.map((option, index) => {
                            const active = rawVal === option.value;
                            return (
                              <button
                                key={option.value}
                                type="button"
                                className={`tweak-bool-btn pressable${active ? ' is-active' : ''}`}
                                aria-pressed={active}
                                onClick={() => {
                                  playChoice(active, index, spec.options.length);
                                  onUpdateStudyTweak(activeStudy.id, spec.key, option.value);
                                }}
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
                onClick={() => {
                  playChoice(autoGenre, 0, PRESET_LIST.length + 1);
                  onGenrePresetChange('auto');
                }}
                aria-description="Picks the feel from what the mic hears"
                data-tip="Picks the feel from what the mic hears"
                tabIndex={tabIndex}
              >
                AUTO
              </button>
              {PRESET_LIST.map((id, index) => {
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
                    onClick={() => {
                      playChoice(active, index + 1, PRESET_LIST.length + 1);
                      onGenrePresetChange(id);
                    }}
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
                onClick={() => {
                  play('slice');
                  engine.tapTempo();
                }}
                tabIndex={tabIndex}
              >
                Tap
              </button>
              <button
                type="button"
                className="action-pill pressable"
                onClick={() => {
                  play('tick');
                  engine.resyncBeat();
                }}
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
            onClick={() => {
              play('risingTriplet');
              void handleCopyValues();
            }}
            tabIndex={tabIndex}
          >
            <Icon icon={copied ? Tick02Icon : Copy01Icon} />
            <span>{copied ? 'Copied' : 'Copy Values'}</span>
          </button>
          <button
            type="button"
            className="action-pill pressable"
            onClick={() => {
              play('dusk');
              onResetStudyTweaks(activeStudy.id);
              engine.resetTuning();
            }}
            tabIndex={tabIndex}
          >
            <Icon icon={Undo02Icon} />
            <span>Reset</span>
          </button>
        </div>
      </aside>
    </>
  );
}
