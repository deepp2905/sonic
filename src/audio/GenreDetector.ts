/**
 * Pure-TS genre detector for the AUTO feel (Zero DOM / Web Audio globals).
 *
 * Scores House, Techno and Rave from three slow measures, taken only while drums are playing:
 * - Tempo, the steadiest clue.
 * - Busyness: how much the mids jump relative to their own level, so it holds at any volume or EQ.
 * - Brightness: share of mids and highs.
 * Laptop mics blur the last two, so tempo leads on `mic`.
 *
 * A change needs several seconds of clear evidence, so the feel never flips mid-phrase.
 */

import type { SignalFeatures, SignalSourceType } from './SignalAnalyzer';
import type { BeatClockState } from './BeatClock';
import type { SongStructureState } from './SongStructure';
import type { GenrePreset } from './TechnoSynth';
import { expAlpha } from '../motion/SpringPrimitives';

const GENRES: readonly GenrePreset[] = ['house', 'techno', 'rave'];

/** How long each measure looks back */
const AVERAGE_MS = 6000;
/** Tempo arrives already steadied, so it can follow a new lock sooner */
const TEMPO_AVERAGE_MS = 1500;
/** Drums needed before the first decision */
const MIN_EVIDENCE_MS = 5000;
/** A different genre must stay ahead this long, by this much, to take over */
const SWITCH_HOLD_MS = 3000;
const SWITCH_LEAD = 0.5;
/** Below this the tempo is a guess, so leave it out */
const MIN_TEMPO_CONFIDENCE = 0.15;
/** Without a definite beat on average, keep the current genre: talk and quiet passages prove nothing */
const MIN_BEAT_TO_DECIDE = 0.35;
/** Tempo counts in full from this confidence up */
const FULL_TEMPO_CONFIDENCE = 0.4;

/** Typical values per genre: house, techno, rave */
const TEMPO_CENTER = [123, 133, 143];
const TEMPO_SPREAD = 6;
const BUSY_CENTER = [0.1, 0.17, 0.17];
const BUSY_SPREAD = 0.05;
const BUSY_WEIGHT = 0.5;
const BRIGHT_CENTER = [0.25, 0.31, 0.42];
const BRIGHT_SPREAD = 0.06;
/** Through a quiet laptop mic every genre sounds alike in tone, so tempo leads there */
const MIC_TONE_WEIGHT = 0.25;
/** No single measure can outvote the others by more than this */
const MAX_PENALTY = 3;

function penalty(value: number, center: number, spread: number): number {
  const z = (value - center) / spread;
  return Math.min(MAX_PENALTY, 0.5 * z * z);
}

export class GenreDetector {
  private evidenceMs = 0;
  private aheadMs = 0;
  private candidate = -1;
  private tempo = 0;
  private confidence = 0;
  private midFlux = 0;
  private low = 0;
  private mid = 0;
  private high = 0;
  /** Reused scores, higher is likelier */
  public readonly scores = new Float32Array(GENRES.length);
  public busyness = 0;
  public brightness = 0;

  /** Forget what was heard (new source). A new track needs no reset: the averages roll over to it. */
  public reset(): void {
    this.evidenceMs = 0;
    this.aheadMs = 0;
    this.candidate = -1;
    this.tempo = 0;
    this.confidence = 0;
    this.midFlux = 0;
    this.low = 0;
    this.mid = 0;
    this.high = 0;
  }

  /** Returns the genre to use: `current` until another is clearly and steadily ahead */
  public update(
    dtMs: number,
    features: Readonly<SignalFeatures>,
    beat: Readonly<BeatClockState>,
    structure: Readonly<SongStructureState>,
    source: SignalSourceType,
    current: GenrePreset
  ): GenrePreset {
    const drumsPlaying =
      !structure.isSilence &&
      (structure.state === 'groove' || structure.state === 'drop');
    if (!drumsPlaying) return current;

    this.evidenceMs += dtMs;
    // A plain average at first, then a rolling one
    const a = dtMs / Math.min(AVERAGE_MS, Math.max(dtMs, this.evidenceMs));
    // Fast music is often tracked at half time
    const bpm = beat.bpm < 95 ? beat.bpm * 2 : beat.bpm;
    if (beat.confidence >= MIN_TEMPO_CONFIDENCE) {
      this.tempo = this.tempo === 0 ? bpm : this.tempo + (bpm - this.tempo) * expAlpha(dtMs, TEMPO_AVERAGE_MS);
    }
    this.confidence += (beat.confidence - this.confidence) * a;
    this.midFlux += (features.snareFlux - this.midFlux) * a;
    this.low += (features.preAgcLow - this.low) * a;
    this.mid += (features.preAgcMid - this.mid) * a;
    this.high += (features.preAgcHigh - this.high) * a;
    this.busyness = this.midFlux / Math.max(0.01, this.mid);
    this.brightness = (this.mid + this.high) / Math.max(0.01, this.low + this.mid + this.high);
    if (this.evidenceMs < MIN_EVIDENCE_MS || this.confidence < MIN_BEAT_TO_DECIDE) {
      this.aheadMs = 0;
      return current;
    }

    const toneWeight = source === 'mic' ? MIC_TONE_WEIGHT : 1;
    const tempoWeight = Math.min(1, this.confidence / FULL_TEMPO_CONFIDENCE);
    const last = GENRES.length - 1;
    let best = 0;
    for (let i = 0; i < GENRES.length; i++) {
      // The ends are open: slower than house is still house, faster or brighter than rave still rave
      const tempo = Math.min(Math.max(this.tempo, TEMPO_CENTER[0]), TEMPO_CENTER[last]);
      const bright = Math.min(Math.max(this.brightness, BRIGHT_CENTER[0]), BRIGHT_CENTER[last]);
      this.scores[i] = -(
        penalty(tempo, TEMPO_CENTER[i], TEMPO_SPREAD) * tempoWeight +
        penalty(this.busyness, BUSY_CENTER[i], BUSY_SPREAD) * BUSY_WEIGHT * toneWeight +
        penalty(bright, BRIGHT_CENTER[i], BRIGHT_SPREAD) * toneWeight
      );
      if (this.scores[i] > this.scores[best]) best = i;
    }

    const now = GENRES.indexOf(current);
    if (best === now || this.scores[best] - this.scores[now] < SWITCH_LEAD) {
      this.aheadMs = 0;
      return current;
    }
    this.aheadMs = best === this.candidate ? this.aheadMs + dtMs : 0;
    this.candidate = best;
    if (this.aheadMs < SWITCH_HOLD_MS) return current;
    this.aheadMs = 0;
    return GENRES[best];
  }
}
